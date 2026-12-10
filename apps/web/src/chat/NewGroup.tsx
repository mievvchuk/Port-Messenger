import { useState } from "react";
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
    <section className="chat panel">
      <header className="chat-head">
        <button className="link back" onClick={props.onCancel} aria-label="Назад">←</button>
        <strong>Нова група</strong>
      </header>
      <div className="panel-body">
        <input placeholder="Назва групи" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} aria-label="Назва групи" autoFocus />
        <p className="muted small">Склад групи знають лише її учасники — сервер не бачить ні назви, ні списку людей.</p>
        <MemberPicker meId={props.meId} existing={members} onAdd={(m) => setMembers([...members, m])} />
        <ul className="member-list">
          {members.map((m) => (
            <li key={m.id}>
              <span className="avatar small-avatar">{m.name.slice(0, 1).toUpperCase()}</span>
              <span className="grow">{m.name} <span className="muted small">{m.phone}</span></span>
              <button className="link" onClick={() => setMembers(members.filter((x) => x.id !== m.id))}>Прибрати</button>
            </li>
          ))}
        </ul>
        <div className="row">
          <button className="link" onClick={props.onCancel}>Скасувати</button>
          <button disabled={busy || !name.trim() || members.length === 0} onClick={create}>Створити групу</button>
        </div>
      </div>
    </section>
  );
}
