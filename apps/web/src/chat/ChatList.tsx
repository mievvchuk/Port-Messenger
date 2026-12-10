import { useState, type FormEvent } from "react";
import type { MeResponse } from "@port/shared";
import type { ChatMeta } from "../crypto/localVault.ts";
import { ApiError, errorText } from "../api.ts";
import { Icon, initial } from "../ui/icons.tsx";
import { lookupUser } from "./keysApi.ts";
import { membersLabel } from "./groups.ts";

const when = (at: number) => {
  const d = new Date(at);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString("uk-UA", { day: "numeric", month: "short" });
};

function subtitle(c: ChatMeta) {
  if (!c.group) return c.phone;
  return c.left ? "Ви вийшли з групи" : `Група, ${membersLabel(c.group.members.length)}`;
}

export function ChatList(props: {
  me: MeResponse; chats: ChatMeta[]; activeId?: string; online: boolean;
  onOpen: (c: ChatMeta) => void; onLogout: () => void; onSettings: () => void; onNewGroup: () => void;
}) {
  const [composing, setComposing] = useState(false);
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");

  async function startChat(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const u = await lookupUser(phone);
      if (u.id === props.me.id) return setError("Це ваш власний номер.");
      props.onOpen({ id: u.id, name: u.displayName ?? u.phone, phone: u.phone, lastAt: Date.now() });
      setPhone("");
      setComposing(false);
    } catch (err) {
      setError(err instanceof ApiError && err.code === "not_found" ? "Цей номер ще не зареєстрований у Port." : errorText(err));
    }
  }

  const q = query.trim().toLowerCase();
  const shown = q ? props.chats.filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q)) : props.chats;

  return (
    <aside className="list" aria-label="Чати">
      <header className="list-head">
        <span className="wordmark">Port</span>
        <button className="icon-btn" type="button" onClick={props.onSettings} aria-label="Безпека і налаштування" title="Безпека">
          <Icon name="gear" />
        </button>
        <button className="icon-btn" type="button" onClick={props.onLogout} aria-label="Вийти з акаунта" title="Вийти">
          <Icon name="logout" />
        </button>
      </header>

      <div className="start">
        <button className="btn btn-ink btn-big" type="button" aria-expanded={composing} aria-controls="compose"
          onClick={() => { setComposing(!composing); setError(""); }}>
          Написати
        </button>
        <button className="btn btn-quiet btn-big" type="button" onClick={props.onNewGroup}>
          <Icon name="people" size={18} />Нова група
        </button>
      </div>

      {composing && (
        <form className="compose" id="compose" onSubmit={startChat}>
          <label htmlFor="compose-phone">Номер телефону людини</label>
          <div className="compose-row">
            <input id="compose-phone" type="tel" inputMode="tel" autoComplete="off" autoFocus placeholder="+380 67 123 45 67"
              value={phone} onChange={(e) => setPhone(e.target.value)} />
            <button className="btn btn-ink" disabled={!phone.trim()}>Почати</button>
          </div>
          {error && <p className="error">{error}</p>}
        </form>
      )}

      {props.chats.length > 0 && (
        <label className="find">
          <Icon name="search" size={18} />
          <span className="visually-hidden">Пошук у чатах</span>
          <input type="search" placeholder="Пошук у чатах" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      )}

      {!props.online && (
        <p className="offline" role="status">Під'єднуємося до сервера. Нові повідомлення підуть, щойно з'явиться зв'язок.</p>
      )}

      {props.chats.length === 0 ? (
        <div className="empty">
          <h2>Тут з'являться ваші розмови</h2>
          <p>Натисніть «Написати» вгорі і введіть номер.</p>
        </div>
      ) : (
        <ul className="rows">
          {shown.map((c) => (
            <li key={c.id}>
              <button type="button" className="row" aria-current={c.id === props.activeId ? "true" : undefined} onClick={() => props.onOpen(c)}>
                <span className={`avatar ${c.group ? "avatar-group" : ""}`} aria-hidden="true">{initial(c.name)}</span>
                <span className="row-main">
                  <span className="row-name">{c.name}</span>
                  <span className="row-preview">{subtitle(c)}</span>
                </span>
                <span className="row-side">
                  <time>{when(c.lastAt)}</time>
                  {!!c.unread && <span className="unread" aria-label={`Непрочитаних: ${c.unread}`}>{c.unread}</span>}
                </span>
              </button>
            </li>
          ))}
          {shown.length === 0 && <li className="none">Нічого не знайдено.</li>}
        </ul>
      )}
    </aside>
  );
}
