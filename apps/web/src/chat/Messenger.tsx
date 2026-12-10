import { useCallback, useEffect, useRef, useState } from "react";
import type { MeResponse, ServerFrame } from "@port/shared";
import { SignalStore } from "../crypto/store.ts";
import { SignalClient } from "../crypto/signal.ts";
import { createInbox } from "./inbox.ts";
import { LocalVault, type ChatMeta, type StoredMessage } from "../crypto/localVault.ts";
import { errorText } from "../api.ts";
import { ChatSocket } from "./socket.ts";
import { getUser, httpKeysApi } from "./keysApi.ts";
import { ChatList } from "./ChatList.tsx";
import { ChatView } from "./ChatView.tsx";

interface Engine { signal: SignalClient; vault: LocalVault; socket: ChatSocket; pending: Map<string, StoredMessage> }

export function Messenger(props: { me: MeResponse; onLogout: () => void; onSettings: () => void; onSessionLost: () => void }) {
  const { me } = props;
  const [engine, setEngine] = useState<Engine>();
  const [setupError, setSetupError] = useState("");
  const [online, setOnline] = useState(false);
  const [chats, setChats] = useState<ChatMeta[]>([]);
  const [active, setActive] = useState<string>();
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
        const chat = await ensureChat(userId);
        await vault.upsertChat({ ...chat, keyChanged: true });
        await vault.save({
          id: crypto.randomUUID(), chatId: userId, from: "system", at: Date.now(),
          text: "Ключ безпеки співрозмовника змінився (новий пристрій або перевстановлення). Якщо ви цього не очікували — переконайтеся, що це справді він.",
        });
      });

      const inbox = createInbox({
        lockName: `inbox-${me.id}`,
        signal, vault,
        send: (f) => socket?.send(f),
        ensureChat,
        activeChat: () => activeRef.current,
        onChanged: (chatId) => {
          void refreshChats(vault);
          void refreshMessages(vault, chatId);
        },
      });

      const pendingSends = new Map<string, StoredMessage>();
      const onFrame = (f: ServerFrame) => {
        if (f.t === "msg") void inbox.handle(f);
        else if (f.t === "ready") void signal.ensureKeys().catch(() => {}); // top up one-time prekeys
        else if (f.t === "sent" || f.t === "error") {
          const m = f.clientId ? pendingSends.get(f.clientId) : undefined;
          if (!m) return;
          pendingSends.delete(m.id);
          void vault.save({ ...m, status: f.t === "sent" ? "sent" : "failed" }).then(() => refreshMessages(vault, m.chatId));
        }
      };
      socket = new ChatSocket(onFrame, setOnline, props.onSessionLost);
      setEngine({ signal, vault, socket, pending: pendingSends });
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

  async function send(text: string) {
    if (!engine || !active) return;
    const msg: StoredMessage = { id: crypto.randomUUID(), chatId: active, from: "me", text, at: Date.now(), status: "sending" };
    await engine.vault.save(msg);
    setMessages(await engine.vault.load(active));
    try {
      const enc = await engine.signal.encryptFor(active, text);
      engine.pending.set(msg.id, msg);
      engine.socket.send({ t: "send", to: active, type: enc.type, body: enc.body, clientId: msg.id });
    } catch {
      await engine.vault.save({ ...msg, status: "failed" });
    }
    const chat = await engine.vault.getChat(active);
    if (chat) await engine.vault.upsertChat({ ...chat, lastAt: Date.now() });
    await refreshChats(engine.vault);
    setMessages(await engine.vault.load(active));
  }

  async function openChat(chat: ChatMeta) {
    if (!engine) return;
    if (!(await engine.vault.getChat(chat.id))) await engine.vault.upsertChat(chat);
    await refreshChats(engine.vault);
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
    <div className={`messenger ${active ? "has-active" : ""}`}>
      <ChatList
        me={me} chats={chats} activeId={active} online={online}
        onOpen={openChat} onLogout={props.onLogout} onSettings={props.onSettings}
      />
      {activeChat ? (
        <ChatView
          chat={activeChat} messages={messages} onSend={send}
          onBack={() => setActive(undefined)} onAcknowledgeKeyChange={acknowledgeKeyChange}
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
