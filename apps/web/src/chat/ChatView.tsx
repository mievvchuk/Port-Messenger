import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ChatMeta, StoredMessage } from "../crypto/localVault.ts";
import { membersLabel, type GroupMember } from "./groups.ts";
import { GroupPanel } from "./GroupPanel.tsx";

const time = (at: number) => new Date(at).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
const STATUS: Record<string, string> = { sending: "…", sent: "✓", partial: "✓ не всім доставлено", failed: "не надіслано" };

export function ChatView(props: {
  chat: ChatMeta; meId: string; messages: StoredMessage[]; onSend: (text: string) => Promise<void>;
  onBack: () => void; onAcknowledgeKeyChange: () => void;
  onAddMembers: (m: GroupMember[]) => void; onRemoveMember: (id: string) => void;
  onRename: (name: string) => void; onLeave: () => void;
}) {
  const [text, setText] = useState("");
  const [showMembers, setShowMembers] = useState(false);
  const group = props.chat.group;
  const senderName = (id: string) => group?.members.find((m) => m.id === id)?.name ?? "Колишній учасник";
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [props.messages.length, props.chat.id]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText("");
    await props.onSend(t);
  }

  return (
    <section className="chat">
      <header className="chat-head">
        <button className="link back" onClick={props.onBack} aria-label="Назад">←</button>
        <div className="grow">
          <strong>{props.chat.name}</strong>
          <div className="small muted">
            🔒 Наскрізне шифрування{group ? ` · ${membersLabel(group.members.length)}` : ""}
          </div>
        </div>
        {group && !props.chat.left && (
          <button className="link" onClick={() => setShowMembers(!showMembers)}>{showMembers ? "До чату" : "Учасники"}</button>
        )}
      </header>
      {group && showMembers && !props.chat.left && (
        <GroupPanel
          group={group} meId={props.meId} onAdd={props.onAddMembers} onRemove={props.onRemoveMember}
          onRename={props.onRename} onLeave={() => { setShowMembers(false); props.onLeave(); }}
        />
      )}
      {props.chat.keyChanged && (
        <div className="warning">
          Ключ безпеки {props.chat.name} змінився. Це буває після входу з нового пристрою.
          <button className="link" onClick={props.onAcknowledgeKeyChange}>Зрозуміло</button>
        </div>
      )}
      <div className="messages" hidden={showMembers && !!group && !props.chat.left}>
        {props.messages.map((m) =>
          m.from === "system" ? (
            <p key={m.id} className="system small muted">{m.text}</p>
          ) : (
            <div key={m.id} className={`bubble ${m.from === "me" ? "out" : "in"}`}>
              {group && m.from !== "me" && <span className="sender">{senderName(m.from)}</span>}
              <span className="bubble-text">{m.text}</span>
              <span className="meta">{time(m.at)} {m.from === "me" && m.status ? STATUS[m.status] : ""}</span>
            </div>
          ),
        )}
        <div ref={endRef} />
      </div>
      {props.chat.left ? (
        <p className="composer muted small">Ви більше не учасник цієї групи.</p>
      ) : (
      <form className="composer" onSubmit={submit}>
        <input autoFocus placeholder="Повідомлення" value={text} onChange={(e) => setText(e.target.value)} aria-label="Повідомлення" maxLength={10000} />
        <button disabled={!text.trim()}>Надіслати</button>
      </form>
      )}
    </section>
  );
}
