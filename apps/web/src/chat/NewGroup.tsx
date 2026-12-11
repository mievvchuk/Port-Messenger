import { useState } from "react";
import { Icon, initial, tone } from "../ui/icons.tsx";
import type { GroupMember } from "./groups.ts";
import { MemberPicker } from "./MemberPicker.tsx";

export function NewGroup(props: { meId: string; onCreate: (name: string, members: GroupMember[]) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [busy, setBusy] = useState(false);

  async function create() {
    setBusy(true);
    await props.onCreate(name.trim(), members);
    setBusy(false);
  }

  return (
    <section className="chat" aria-label="Нова група">
      <header className="chat-head">
        <button className="icon-btn back" type="button" onClick={props.onCancel} aria-label="Назад"><Icon name="back" size={22} /></button>
        <div className="chat-id"><h1>Нова група</h1><p className="chat-sub">До 50 учасників</p></div>
      </header>
      <div className="form-pane">
        <div className="field">
          <label htmlFor="new-group-name">Назва групи</label>
          <input id="new-group-name" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </div>
        <p className="hint">Склад групи знають лише її учасники. Сервер не бачить ні назви, ні списку людей.</p>
        <MemberPicker meId={props.meId} existing={members} label="Номер учасника" onAdd={(m) => setMembers([...members, m])} />
        {members.length > 0 && (
          <ul className="members">
            {members.map((m) => (
              <li key={m.id}>
                <span className={`avatar avatar-s ${tone(m.id)}`} aria-hidden="true">{initial(m.name)}</span>
                <span className="member-name">{m.name}<span className="member-role">{m.phone}</span></span>
                <button className="link" type="button" onClick={() => setMembers(members.filter((x) => x.id !== m.id))}>Прибрати</button>
              </li>
            ))}
          </ul>
        )}
        <div className="actions">
          <button className="btn btn-quiet" type="button" onClick={props.onCancel}>Скасувати</button>
          <button className="btn btn-ink" type="button" disabled={busy || !name.trim() || members.length === 0} onClick={create}>Створити групу</button>
        </div>
      </div>
    </section>
  );
}
