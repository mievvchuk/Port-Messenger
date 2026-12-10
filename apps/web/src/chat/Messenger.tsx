import { useCallback, useEffect, useRef, useState } from "react";
import type { MeResponse, ServerFrame } from "@port/shared";
import { SignalStore } from "../crypto/store.ts";
import { SignalClient } from "../crypto/signal.ts";
import { LocalVault, type ChatMeta, type StoredMessage } from "../crypto/localVault.ts";
import { errorText } from "../api.ts";
import { ChatSocket } from "./socket.ts";
import { getUser, httpKeysApi } from "./keysApi.ts";
import { ChatList } from "./ChatList.tsx";
import { ChatView } from "./ChatView.tsx";
import { NewGroup } from "./NewGroup.tsx";
import { createInbox } from "./inbox.ts";
import { createOutbox, type SendStatus } from "./outbox.ts";
import { describeChange, groupChatId, isMember, type GroupMember, type GroupState } from "./groups.ts";

interface Engine {
  signal: SignalClient;
  vault: LocalVault;
  socket: ChatSocket;
  outbox: ReturnType<typeof createOutbox>;
  /** Outgoing messages waiting for the server's confirmation, by message id. */
  pending: Map<string, StoredMessage>;
}

export function Messenger(props: { me: MeResponse; onLogout: () => void; onSettings: () => void; onSessionLost: () => void }) {
  const { me } = props;
  const meMember: GroupMember = { id: me.id, name: me.displayName ?? me.phone, phone: me.phone };
  const [engine, setEngine] = useState<Engine>();
  const [setupError, setSetupError] = useState("");
  const [online, setOnline] = useState(false);
  const [chats, setChats] = useState<ChatMeta[]>([]);
  const [active, setActive] = useState<string>();
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const activeRef = useRef<string>(undefined);
  activeRef.current = active;

  const refreshChats = useCallback(async (vault: LocalVault) => setChats(await vault.listChats()), []);
  const refreshMessages = useCallback(async (vault: LocalVault, chatId: string | undefined) => {
    if (chatId && chatId === activeRef.current) setMessages(await vault.load(chatId));
  }, []);

  useEffect(() => {
    let socket: ChatSocket | undefined;
    let cancelled = false;
    (async () => {
      const store = await SignalStore.open(`signal-${me.id}`);
      const vault = await LocalVault.open(`vault-${me.id}`);
      const signal = new SignalClient(store, httpKeysApi);
      await signal.ensureKeys();
      if (cancelled) return;

      const ensureChat = async (userId: string) => {
        const existing = await vault.getChat(userId);
        if (existing) return existing;
        const u = await getUser(userId);
        const chat: ChatMeta = { id: u.id, name: u.displayName ?? u.phone, phone: u.phone, lastAt: Date.now() };
        await vault.upsertChat(chat);
        return chat;
      };

      signal.onIdentityChanged(async (userId) => {
        const chat = await vault.getChat(userId);
        if (chat) await vault.upsertChat({ ...chat, keyChanged: true });
        await vault.save({
          id: crypto.randomUUID(), chatId: userId, from: "system", at: Date.now(),
          text: "Ключ безпеки співрозмовника змінився (новий пристрій або перевстановлення). Якщо ви цього не очікували — переконайтеся, що це справді він.",
        });
        await refreshChats(vault);
      });

      const pending = new Map<string, StoredMessage>();
      const onStatus = async (msgId: string, status: SendStatus) => {
        const m = pending.get(msgId);
        if (!m) return;
        pending.delete(msgId);
        await vault.save({ ...m, status });
        await refreshMessages(vault, m.chatId);
      };
      const send = (f: Parameters<ChatSocket["send"]>[0]) => socket?.send(f);
      const outbox = createOutbox({ signal, send, onStatus: (id, s) => void onStatus(id, s) });
      const inbox = createInbox({
        lockName: `inbox-${me.id}`, myId: me.id, signal, vault, send, ensureChat,
        activeChat: () => activeRef.current,
        onChanged: (chatId) => {
          void refreshChats(vault);
          void refreshMessages(vault, chatId);
        },
      });

      const onFrame = (f: ServerFrame) => {
        if (f.t === "msg") void inbox.handle(f);
        else if (f.t === "ready") void signal.ensureKeys().catch(() => {}); // top up one-time prekeys
        else outbox.handleFrame(f);
      };
      socket = new ChatSocket(onFrame, setOnline, props.onSessionLost);
      setEngine({ signal, vault, socket, outbox, pending });
      await refreshChats(vault);
    })().catch((e) => setSetupError(errorText(e)));

    return () => {
      cancelled = true;
      socket?.close();
    };
  }, [me.id]);

  useEffect(() => {
    if (!engine || !active) {
      setMessages([]);
      return;
    }
    void (async () => {
      const chat = await engine.vault.getChat(active);
      if (chat?.unread) await engine.vault.upsertChat({ ...chat, unread: 0 });
      await refreshChats(engine.vault);
      setMessages(await engine.vault.load(active));
    })();
  }, [engine, active]);

  async function touch(chatId: string) {
    if (!engine) return;
    const chat = await engine.vault.getChat(chatId);
    if (chat) await engine.vault.upsertChat({ ...chat, lastAt: Date.now() });
    await refreshChats(engine.vault);
    await refreshMessages(engine.vault, chatId);
  }

  async function send(text: string) {
    if (!engine || !active) return;
    const chat = await engine.vault.getChat(active);
    if (!chat || chat.left) return;
    const msg: StoredMessage = { id: crypto.randomUUID(), chatId: active, from: "me", text, at: Date.now(), status: "sending" };
    await engine.vault.save(msg);
    engine.pending.set(msg.id, msg);
    setMessages(await engine.vault.load(active));
    if (chat.group) await engine.outbox.sendGroup(chat.group, me.id, { k: "gtext", g: chat.group.id, text }, msg.id);
    else await engine.outbox.sendDirect(active, { k: "text", text }, msg.id);
    await touch(active);
  }

  /** Applies a group change locally and announces it to everyone in the old and new member lists. */
  async function publishGroup(before: GroupState | undefined, next: GroupState) {
    if (!engine) return;
    const chatId = groupChatId(next.id);
    const existing = await engine.vault.getChat(chatId);
    await engine.vault.upsertChat({
      ...(existing ?? {}), id: chatId, name: next.name, phone: "", lastAt: Date.now(),
      group: next, left: !isMember(next, me.id),
    });
    await engine.vault.save({ id: crypto.randomUUID(), chatId, from: "system", at: Date.now(), text: describeChange(before, next, me.id, "Ви", me.id) });
    const audience: GroupState = {
      ...next,
      members: [...next.members, ...(before?.members ?? []).filter((m) => !isMember(next, m.id))],
    };
    await engine.outbox.sendGroup(audience, me.id, { k: "gupdate", group: next }, crypto.randomUUID());
    await touch(chatId);
  }

  async function createGroup(name: string, members: GroupMember[]) {
    const group: GroupState = {
      id: crypto.randomUUID(), name, createdBy: me.id, members: [meMember, ...members],
      version: 1, updatedAt: Date.now(),
    };
    await publishGroup(undefined, group);
    setCreatingGroup(false);
    setActive(groupChatId(group.id));
  }

  async function changeGroup(change: (g: GroupState) => Partial<GroupState>) {
    if (!engine || !active) return;
    const chat = await engine.vault.getChat(active);
    if (!chat?.group || chat.left) return;
    const before = chat.group;
    await publishGroup(before, { ...before, ...change(before), version: before.version + 1, updatedAt: Date.now() });
  }

  async function openChat(chat: ChatMeta) {
    if (!engine) return;
    if (!(await engine.vault.getChat(chat.id))) await engine.vault.upsertChat(chat);
    await refreshChats(engine.vault);
    setCreatingGroup(false);
    setActive(chat.id);
  }

  async function acknowledgeKeyChange() {
    if (!engine || !active) return;
    const chat = await engine.vault.getChat(active);
    if (chat) await engine.vault.upsertChat({ ...chat, keyChanged: false });
    await refreshChats(engine.vault);
  }

  if (setupError) return <main className="center"><p className="error">{setupError}</p></main>;
  if (!engine) return <main className="center"><p className="muted">Готуємо ключі шифрування…</p></main>;

  const activeChat = chats.find((c) => c.id === active);
  return (
    <div className={`messenger ${active || creatingGroup ? "has-active" : ""}`}>
      <ChatList
        me={me} chats={chats} activeId={active} online={online}
        onOpen={openChat} onLogout={props.onLogout} onSettings={props.onSettings}
        onNewGroup={() => { setActive(undefined); setCreatingGroup(true); }}
      />
      {creatingGroup ? (
        <NewGroup meId={me.id} onCreate={createGroup} onCancel={() => setCreatingGroup(false)} />
      ) : activeChat ? (
        <ChatView
          chat={activeChat} meId={me.id} messages={messages} onSend={send}
          onBack={() => setActive(undefined)} onAcknowledgeKeyChange={acknowledgeKeyChange}
          onAddMembers={(add) => changeGroup((g) => ({ members: [...g.members, ...add.filter((a) => !isMember(g, a.id))] }))}
          onRemoveMember={(id) => changeGroup((g) => ({ members: g.members.filter((m) => m.id !== id) }))}
          onRename={(name) => changeGroup(() => ({ name }))}
          onLeave={() => changeGroup((g) => ({ members: g.members.filter((m) => m.id !== me.id) }))}
        />
      ) : (
        <section className="chat-empty muted">
          <p>Оберіть чат або почніть новий за номером телефону.</p>
          <p className="small">Повідомлення шифруються на вашому пристрої. Сервер їх не бачить.</p>
        </section>
      )}
    </div>
  );
}
