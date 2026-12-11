import { useRef, useState } from "react";
import type { ChatMeta } from "../crypto/localVault.ts";
import { Icon, initial, tone } from "../ui/icons.tsx";
import type { GroupMember } from "./groups.ts";
import { MemberPicker } from "./MemberPicker.tsx";

/** Ukrainian plural: one, few (2-4), many. */
function plural(n: number, one: string, few: string, many: string): string {
  const d = n % 10, h = n % 100;
  if (d === 1 && h !== 11) return one;
  if (d >= 2 && d <= 4 && (h < 12 || h > 14)) return few;
  return many;
}

/** The "Про чат" panel: a profile of the chat, what protects it and, for a group, who is in it. */
export function ChatDetails(props: {
  chat: ChatMeta; meId: string; onClose: () => void; onWrite: () => void;
  onAdd: (m: GroupMember[]) => void; onRemove: (id: string) => void; onRename: (name: string) => void; onLeave: () => void;
  deviceCount?: number; messageCount: number;
}) {
  const group = props.chat.left ? undefined : props.chat.group;
  const [name, setName] = useState(group?.name ?? "");
  const [copied, setCopied] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const isCreator = group?.createdBy === props.meId;
  const n = props.messageCount;
  const sub = group
    ? `${group.members.length} ${plural(group.members.length, "учасник", "учасники", "учасників")}`
    : props.chat.phone;

  async function copyPhone() {
    try { await navigator.clipboard.writeText(props.chat.phone); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard refused */ }
  }

  return (
    <aside className="details" id="details" aria-label="Про чат">
      <button className="icon-btn details-close" type="button" onClick={props.onClose} aria-label="Закрити панель">
        <Icon name="close" />
      </button>

      <header className="profile">
        <span className={`avatar avatar-xl ${tone(props.chat.id)}`} aria-hidden="true">{initial(props.chat.name)}</span>
        <h2>{props.chat.name}</h2>
        <p>{sub}</p>
      </header>

      <div className="actions">
        <button className="action" type="button" onClick={props.onWrite} disabled={!!props.chat.left}>
          <Icon name="chats" />Написати
        </button>
        {!props.chat.group && (
          <button className="action" type="button" onClick={copyPhone} aria-live="polite">
            <Icon name="copy" />{copied ? "Скопійовано" : "Копіювати"}
          </button>
        )}
        {group && (
          <button className="action" type="button" onClick={() => pickerRef.current?.querySelector("input")?.focus()}>
            <Icon name="plus" />Додати
          </button>
        )}
        {group && (
          <button className="action action-danger" type="button" onClick={() => { props.onClose(); props.onLeave(); }}>
            <Icon name="exit" />Вийти
          </button>
        )}
      </div>

      {!props.chat.group && (
        <section className="panel">
          <div className="panel-item">
            <p>{props.chat.phone}</p>
            <p className="panel-cap">Телефон</p>
          </div>
        </section>
      )}

      {group && (
        <form className="panel panel-item" onSubmit={(e) => { e.preventDefault(); props.onRename(name.trim()); }}>
          <div className="compose-row">
            <input id="group-name" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} aria-label="Назва групи" />
            <button className="btn" disabled={!name.trim() || name.trim() === group.name}>Зберегти</button>
          </div>
          <label className="panel-cap" htmlFor="group-name">Назва групи</label>
        </form>
      )}

      <ul className="panel facts">
        <li><Icon name="lock" /><span>Наскрізне шифрування<small>Ключі лише на пристроях учасників</small></span></li>
        <li><Icon name="chats" /><span>{n} {plural(n, "повідомлення", "повідомлення", "повідомлень")}<small>Зберігаються на цьому пристрої</small></span></li>
        {props.deviceCount !== undefined && (
          <li><Icon name="device" /><span>{props.deviceCount} {plural(props.deviceCount, "пристрій", "пристрої", "пристроїв")}<small>Куди доходять ваші повідомлення</small></span></li>
        )}
      </ul>

      {group && (
        <section className="panel">
          <h3 className="panel-title">Учасники</h3>
          <ul className="members">
            {group.members.map((m) => (
              <li key={m.id}>
                <span className={`avatar avatar-s ${tone(m.id)}`} aria-hidden="true">{initial(m.name)}</span>
                <span className="member-name">
                  {m.id === props.meId ? "Ви" : m.name}
                  {m.id === group.createdBy && <span className="member-role">творець</span>}
                </span>
                {isCreator && m.id !== props.meId && (
                  <button className="link" type="button" onClick={() => props.onRemove(m.id)}>Видалити</button>
                )}
              </li>
            ))}
          </ul>
          <div ref={pickerRef}>
            <MemberPicker meId={props.meId} existing={group.members} label="Додати учасника" onAdd={(m) => props.onAdd([m])} />
          </div>
        </section>
      )}
    </aside>
  );
}
