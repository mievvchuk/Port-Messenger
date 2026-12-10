import { useState } from "react";
import type { GroupMember, GroupState } from "./groups.ts";
import { MemberPicker } from "./MemberPicker.tsx";

export function GroupPanel(props: {
  group: GroupState; meId: string;
  onAdd: (m: GroupMember[]) => void; onRemove: (id: string) => void; onRename: (name: string) => void; onLeave: () => void;
}) {
  const { group, meId } = props;
  const [name, setName] = useState(group.name);
  const isCreator = group.createdBy === meId;

  return (
    <div className="panel-body group-panel">
      <div className="row-input">
        <input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} aria-label="Назва групи" />
        <button disabled={!name.trim() || name.trim() === group.name} onClick={() => props.onRename(name.trim())}>Перейменувати</button>
      </div>
      <strong>Учасники ({group.members.length})</strong>
      <ul className="member-list">
        {group.members.map((m) => (
          <li key={m.id}>
            <span className="avatar small-avatar">{m.name.slice(0, 1).toUpperCase()}</span>
            <span className="grow">
              {m.id === meId ? "Ви" : m.name} <span className="muted small">{m.phone}{m.id === group.createdBy ? " · творець" : ""}</span>
            </span>
            {isCreator && m.id !== meId && <button className="link" onClick={() => props.onRemove(m.id)}>Видалити</button>}
          </li>
        ))}
      </ul>
      <MemberPicker meId={meId} existing={group.members} onAdd={(m) => props.onAdd([m])} />
      <button className="secondary" onClick={props.onLeave}>Вийти з групи</button>
    </div>
  );
}
