import { useState } from "react";
import type { ChatMeta } from "../crypto/localVault.ts";
import { Icon, initial, tone } from "../ui/icons.tsx";
import type { GroupMember } from "./groups.ts";
import { MemberPicker } from "./MemberPicker.tsx";

/** The "Про чат" panel: what protects this chat and, for a group, who is in it. */
export function ChatDetails(props: {
  chat: ChatMeta; meId: string; onClose: () => void;
  onAdd: (m: GroupMember[]) => void; onRemove: (id: string) => void; onRename: (name: string) => void; onLeave: () => void;
  deviceCount?: number;
}) {
  const group = props.chat.left ? undefined : props.chat.group;
  const [name, setName] = useState(group?.name ?? "");
  const isCreator = group?.createdBy === props.meId;

  return (
    <aside className="details" id="details" aria-label="Про чат">
      <header className="details-head">
        <h2>Про чат</h2>
        <button className="icon-btn" type="button" onClick={props.onClose} aria-label="Закрити панель">
          <Icon name="close" />
        </button>
      </header>

      <section className="seal">
        <Icon name="lock" />
        <h3>Наскрізне шифрування</h3>
        <p>Ключі зберігаються лише на пристроях учасників. Сервер Port пересилає тільки зашифровані дані й не знає, хто в групах.</p>
      </section>

      {!props.chat.group && (
        <section className="details-block">
          <h3>Телефон</h3>
          <p>{props.chat.phone}</p>
          {props.deviceCount !== undefined && <p className="muted small">Пристроїв: {props.deviceCount}</p>}
        </section>
      )}

      {group && (
        <>
          <form className="details-block" onSubmit={(e) => { e.preventDefault(); props.onRename(name.trim()); }}>
            <label htmlFor="group-name"><h3>Назва групи</h3></label>
            <div className="compose-row">
              <input id="group-name" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
              <button className="btn btn-quiet" disabled={!name.trim() || name.trim() === group.name}>Зберегти</button>
            </div>
          </form>

          <section className="details-block">
            <h3>Учасники</h3>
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
            <MemberPicker meId={props.meId} existing={group.members} label="Додати учасника" onAdd={(m) => props.onAdd([m])} />
          </section>

          <button className="btn btn-danger leave" type="button" onClick={() => { props.onClose(); props.onLeave(); }}>Вийти з групи</button>
        </>
      )}
    </aside>
  );
}
