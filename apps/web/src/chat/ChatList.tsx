import { useState, type FormEvent } from "react";
import type { MeResponse } from "@port/shared";
import type { ChatMeta } from "../crypto/localVault.ts";
import { ApiError, errorText } from "../api.ts";
import { lookupUser } from "./keysApi.ts";
import { membersLabel } from "./groups.ts";

export function ChatList(props: {
  me: MeResponse; chats: ChatMeta[]; activeId?: string; online: boolean;
  onOpen: (c: ChatMeta) => void; onLogout: () => void; onSettings: () => void; onNewGroup: () => void;
}) {
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");

  async function startChat(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const u = await lookupUser(phone);
      if (u.id === props.me.id) return setError("Це ваш власний номер.");
      props.onOpen({ id: u.id, name: u.displayName ?? u.phone, phone: u.phone, lastAt: Date.now() });
      setPhone("");
    } catch (err) {
      setError(err instanceof ApiError && err.code === "not_found" ? "Цей номер ще не зареєстрований у Port." : errorText(err));
    }
  }

  return (
    <aside className="sidebar">
      <header className="sidebar-head">
        <div>
          <strong>{props.me.displayName}</strong>
          <div className="small muted">{props.online ? "у мережі" : "з'єднання…"}</div>
        </div>
        <div className="row">
          <button className="link" onClick={props.onSettings}>Безпека</button>
          <button className="link" onClick={props.onLogout}>Вийти</button>
        </div>
      </header>
      <form className="new-chat" onSubmit={startChat}>
        <input type="tel" placeholder="Новий чат: +380…" value={phone} onChange={(e) => setPhone(e.target.value)} aria-label="Номер для нового чату" />
        <button disabled={!phone.trim()}>Почати</button>
      </form>
      {error && <p className="error pad">{error}</p>}
      <button className="link new-group" onClick={props.onNewGroup}>＋ Нова група</button>
      <ul className="chat-list">
        {props.chats.map((c) => (
          <li key={c.id}>
            <button className={`chat-item ${c.id === props.activeId ? "active" : ""}`} onClick={() => props.onOpen(c)}>
              <span className={`avatar ${c.group ? "group-avatar" : ""}`}>{c.name.slice(0, 1).toUpperCase()}</span>
              <span className="chat-item-text">
                <span>{c.name}</span>
                <span className="small muted">
                  {c.group ? (c.left ? "Ви вийшли з групи" : `Група · ${membersLabel(c.group.members.length)}`) : c.phone}
                </span>
              </span>
              {!!c.unread && <span className="badge">{c.unread}</span>}
            </button>
          </li>
        ))}
        {props.chats.length === 0 && <li className="muted pad small">Чатів поки немає.</li>}
      </ul>
    </aside>
  );
}
