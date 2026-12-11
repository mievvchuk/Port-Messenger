import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_DEVICES, type MeResponse, type ServerFrame } from "@port/shared";
import type { SignalClient } from "../crypto/signal.ts";
import type { DeviceDirectory } from "../crypto/directory.ts";
import { LocalVault, type ChatMeta, type StoredMessage } from "../crypto/localVault.ts";
import { errorText } from "../api.ts";
import { openDevice, publishFirstList, resetToThisDevice, httpLinkApi, type DeviceSession } from "../devices/deviceSession.ts";
import { answerLink } from "../devices/linkFlow.ts";
import { LinkScreen } from "../devices/LinkScreen.tsx";
import { LinkPrompt } from "../devices/LinkPrompt.tsx";
import { ChatSocket } from "./socket.ts";
import { LogoMark } from "../ui/Logo.tsx";
import { getUser, listMyDevices } from "./keysApi.ts";
import { describeDevices } from "./devicesText.ts";
import { createHistoryImporter, sendHistory } from "./history.ts";
import { ChatList } from "./ChatList.tsx";
import { ChatView } from "./ChatView.tsx";
import { NewGroup } from "./NewGroup.tsx";
import { createInbox } from "./inbox.ts";
import { createOutbox, type SendStatus } from "./outbox.ts";
import { describeChange, groupChatId, isMember, type GroupMember, type GroupState } from "./groups.ts";

type LinkRequest = Extract<ServerFrame, { t: "link_request" }>;

interface Engine {
  signal: SignalClient;
  directory: DeviceDirectory;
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
  const [linking, setLinking] = useState<DeviceSession>();
  const [linkRequest, setLinkRequest] = useState<{ req: LinkRequest; full: boolean }>();
  const [history, setHistory] = useState<[number, number]>();
  const [deviceCount, setDeviceCount] = useState<{ chat: string; n: number }>();
  const reveals = useRef(new Map<string, { identityKey: string; nonceN: string }>());
  const revealWaiters = useRef(new Map<string, (r: { identityKey: string; nonceN: string }) => void>());
  const startRef = useRef<(s: DeviceSession) => Promise<void>>(undefined);
  const activeRef = useRef<string>(undefined);
  activeRef.current = active;

  const refreshChats = useCallback(async (vault: LocalVault) => setChats(await vault.listChats()), []);
  const refreshMessages = useCallback(async (vault: LocalVault, chatId: string | undefined) => {
    if (chatId && chatId === activeRef.current) setMessages(await vault.load(chatId));
  }, []);

  useEffect(() => {
    let socket: ChatSocket | undefined;
    let cancelled = false;

    /** Opens the chat side once this device is linked: vault, inbox, outbox and the socket. */
    async function start(dev: DeviceSession) {
      const { signal, directory } = dev;
      const vault = await LocalVault.open(`vault-${me.id}`);
      if (cancelled) return;

      const ensureChat = async (userId: string) => {
        const existing = await vault.getChat(userId);
        if (existing) return existing;
        const u = await getUser(userId);
        const chat: ChatMeta = { id: u.id, name: u.displayName ?? u.phone, phone: u.phone, lastAt: Date.now() };
        await vault.upsertChat(chat);
        return chat;
      };
      const note = (chatId: string, text: string) => vault.save({ id: crypto.randomUUID(), chatId, from: "system", at: Date.now(), text });

      signal.onIdentityChanged(async (userId) => {
        if (userId === me.id) return;
        const chat = await vault.getChat(userId);
        if (chat) await vault.upsertChat({ ...chat, keyChanged: true });
        await note(userId, "Ключ безпеки співрозмовника змінився (новий пристрій або перевстановлення). Якщо ви цього не очікували, переконайтеся, що це справді він.");
        await refreshChats(vault);
      });

      dev.onVerdict = async (userId, v) => {
        if (userId === me.id) return;
        const chat = await vault.getChat(userId);
        if (!chat) return;
        if (v.kind === "reset") {
          await vault.upsertChat({ ...chat, keyChanged: true });
          await note(userId, `${chat.name}: усі попередні пристрої відключено, ключ безпеки змінився. Якщо ви цього не очікували, перевірте, що це справді ця людина.`);
        } else if (v.kind === "rejected") {
          await note(userId, `Список пристроїв ${chat.name} не пройшов перевірку підпису. Повідомлення з нових пристроїв не прийматимуться.`);
        } else {
          const text = describeDevices(chat.name, v);
          if (!text) return;
          await note(userId, text);
        }
        await refreshChats(vault);
        await refreshMessages(vault, userId);
      };

      const pending = new Map<string, StoredMessage>();
      const onStatus = async (msgId: string, status: SendStatus) => {
        const m = pending.get(msgId);
        if (!m) return;
        pending.delete(msgId);
        await vault.save({ ...m, status });
        await refreshMessages(vault, m.chatId);
      };
      const send = (f: Parameters<ChatSocket["send"]>[0]) => socket?.send(f);
      const outbox = createOutbox({ signal, directory, myId: me.id, send, onStatus: (id, s) => void onStatus(id, s) });
      const importer = createHistoryImporter(vault, (done, total) => setHistory(done < total ? [done, total] : undefined));
      const inbox = createInbox({
        lockName: `inbox-${me.id}`, myId: me.id, signal, directory, vault, send, ensureChat,
        activeChat: () => activeRef.current,
        onChanged: (chatId) => {
          void refreshChats(vault);
          void refreshMessages(vault, chatId);
        },
        onHistory: async (part, total, data, fromDevice) => {
          if (await importer.add(part, total, data, fromDevice)) {
            setHistory(undefined);
            await refreshChats(vault);
          }
        },
      });

      const onFrame = (f: ServerFrame) => {
        if (f.t === "msg") void inbox.handle(f);
        else if (f.t === "ready") void signal.ensureKeys(dev.name).catch(() => {}); // top up one-time prekeys
        else if (f.t === "link_request") {
          void directory.devicesOf(me.id).then((list) => setLinkRequest({ req: f, full: list.length >= MAX_DEVICES }));
        } else if (f.t === "link_reveal") {
          const r = { identityKey: f.identityKey, nonceN: f.nonceN };
          const waiter = revealWaiters.current.get(f.id);
          if (waiter) waiter(r);
          else reveals.current.set(f.id, r);
        } else if (f.t === "devices_changed") {
          void directory.devicesOf(me.id, { refresh: true }).then((list) => {
            if (!list.some((d) => d.deviceId === signal.deviceId)) props.onSessionLost();
          });
        } else outbox.handleFrame(f);
      };
      socket = new ChatSocket(onFrame, setOnline, props.onSessionLost);
      setLinking(undefined);
      setEngine({ signal, directory, vault, socket, outbox, pending });
      await refreshChats(vault);
    }
    startRef.current = (dev) => start(dev).catch((e) => setSetupError(errorText(e)));

    (async () => {
      const dev = await openDevice(me.id);
      if (cancelled) return;
      if (!dev.active) return setLinking(dev);
      await publishFirstList(dev, me.id);
      await start(dev);
    })().catch((e) => setSetupError(errorText(e)));

    return () => {
      cancelled = true;
      socket?.close();
    };
  }, [me.id]);

  useEffect(() => {
    if (!engine || !active || active.startsWith("g:")) return;
    void engine.directory.devicesOf(active).then((l) => setDeviceCount({ chat: active, n: l.length })).catch(() => {});
  }, [engine, active, messages.length]); // a device note arrives as a message, so recount then

  const waitReveal = (id: string) => new Promise<{ identityKey: string; nonceN: string }>((resolve) => {
    const ready = reveals.current.get(id);
    if (ready) return resolve(ready);
    revealWaiters.current.set(id, resolve);
  });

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
    if (chat.group) await engine.outbox.sendGroup(chat.group, { k: "gtext", g: chat.group.id, text }, msg.id);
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
    await engine.outbox.sendGroup(audience, { k: "gupdate", group: next }, crypto.randomUUID());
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
  if (linking) {
    return (
      <LinkScreen
        identityKey={linking.identityKey} onLogout={props.onLogout}
        onLinked={() => { setHistory([0, 1]); void startRef.current?.(linking); }}
        onReset={async () => { await resetToThisDevice(linking); await startRef.current?.(linking); }}
      />
    );
  }
  if (!engine) return <main className="center splash"><LogoMark size={72} /><p className="muted">Готуємо ключі шифрування</p></main>;

  const activeChat = chats.find((c) => c.id === active);
  return (
    <div className="app" data-view={active || creatingGroup ? "chat" : "list"}>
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
          deviceCount={deviceCount && deviceCount.chat === active ? deviceCount.n : undefined}
        />
      ) : (
        <section className="chat chat-empty">
          <h2>Оберіть розмову</h2>
          <p>Або натисніть «Написати» і введіть номер. Усе, що ви напишете, шифрується ще на вашому пристрої.</p>
        </section>
      )}
      {history && <p className="sync" role="status">Переносимо історію: {history[0]} з {history[1]}</p>}
      {linkRequest && (
        <LinkPrompt
          key={linkRequest.req.id} name={linkRequest.req.name} full={linkRequest.full}
          answer={() => answerLink(httpLinkApi, linkRequest.req, waitReveal,
            async (id) => (await listMyDevices()).find((d) => d.deviceId === id)?.identityKey)}
          onLink={async (identityKey, onProgress) => {
            const { req } = linkRequest;
            await engine.directory.publishOwn({ add: { deviceId: req.deviceId, identityKey, name: req.name, addedAt: Date.now() } });
            if (!(await sendHistory(engine.vault, engine.outbox, me.id, req.deviceId, onProgress, 400, identityKey))) {
              throw new Error("Пристрій підключено, але історію перенести не вдалося.");
            }
          }}
          onReject={() => httpLinkApi.reject(linkRequest.req.id)}
          onClose={() => setLinkRequest(undefined)}
        />
      )}
    </div>
  );
}
