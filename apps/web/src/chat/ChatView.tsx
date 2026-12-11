import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { ChatMeta, StoredMessage } from "../crypto/localVault.ts";
import { Icon, initial, tone } from "../ui/icons.tsx";
import { membersLabel, type GroupMember } from "./groups.ts";
import { ChatDetails } from "./ChatDetails.tsx";

const time = (at: number) => new Date(at).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
const STATUS: Record<string, string> = { sending: "надсилається", sent: "надіслано", partial: "не всім доставлено", failed: "не надіслано" };
const WIDE = "(min-width: 75.0625rem)";

export function ChatView(props: {
  chat: ChatMeta; meId: string; messages: StoredMessage[]; onSend: (text: string) => Promise<void>;
  onBack: () => void; onAcknowledgeKeyChange: () => void;
  onAddMembers: (m: GroupMember[]) => void; onRemoveMember: (id: string) => void;
  onRename: (name: string) => void; onLeave: () => void;
  /** How many devices the contact has (direct chats). */
  deviceCount?: number;
}) {
  const [text, setText] = useState("");
  const [details, setDetails] = useState(() => window.matchMedia(WIDE).matches);
  const group = props.chat.group;
  const senderName = (id: string) => group?.members.find((m) => m.id === id)?.name ?? "Колишній учасник";
  const endRef = useRef<HTMLLIElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [props.messages.length, props.chat.id]);

  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const onChange = () => setDetails(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (!window.matchMedia(WIDE).matches) setDetails(false);
    inputRef.current?.focus();
  }, [props.chat.id]);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText("");
    await props.onSend(t);
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  }

  const sub = group ? (props.chat.left ? "Ви вийшли з групи" : membersLabel(group.members.length)) : props.chat.phone;

  return (
    <>
      <section className="chat" aria-label={`Розмова: ${props.chat.name}`}>
        <header className="chat-head">
          <button className="icon-btn back" type="button" onClick={props.onBack} aria-label="До списку чатів">
            <Icon name="back" size={22} />
          </button>
          <span className={`avatar ${tone(props.chat.id)} ${group ? "avatar-group" : ""}`} aria-hidden="true">{initial(props.chat.name)}</span>
          <div className="chat-id">
            <h1>{props.chat.name}</h1>
            <p className="chat-sub">{sub}</p>
          </div>
          <button className="btn btn-quiet" type="button" aria-expanded={details} aria-controls="details" onClick={() => setDetails(!details)}>
            Про чат
          </button>
        </header>

        {props.chat.keyChanged && (
          <div className="notice" role="status">
            <p>Ключ безпеки {props.chat.name} змінився. Це буває після входу з нового пристрою.</p>
            <button className="btn btn-quiet" type="button" onClick={props.onAcknowledgeKeyChange}>Зрозуміло</button>
          </div>
        )}

        <ol className="thread">
          <li className="sealed"><Icon name="lock" size={14} />Повідомлення шифруються на ваших пристроях. Port їх не бачить.</li>
          {props.messages.map((m) =>
            m.from === "system" ? (
              <li key={m.id} className="note">{m.text}</li>
            ) : (
              <li key={m.id} className={`msg ${m.from === "me" ? "out" : "in"}`}>
                {group && m.from !== "me" && <span className="sender">{senderName(m.from)}</span>}
                <p>{m.text}</p>
                <span className={`msg-meta ${m.status === "failed" || m.status === "partial" ? "warn" : ""}`}>
                  <time>{time(m.at)}</time>
                  {m.from === "me" && m.status && <span>{STATUS[m.status]}</span>}
                </span>
              </li>
            ),
          )}
          <li ref={endRef} className="end" aria-hidden="true" />
        </ol>

        {props.chat.left ? (
          <p className="composer composer-off">Ви більше не учасник цієї групи.</p>
        ) : (
          <form className="composer" onSubmit={submit}>
            <label className="visually-hidden" htmlFor="message">Повідомлення</label>
            <textarea id="message" ref={inputRef} rows={1} placeholder="Напишіть повідомлення" maxLength={10000}
              value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} />
            <button className="send" type="submit" aria-label="Надіслати" disabled={!text.trim()}>
              <Icon name="send" size={22} />
            </button>
          </form>
        )}
      </section>

      {details && (
        <ChatDetails
          chat={props.chat} meId={props.meId} onClose={() => setDetails(false)}
          onAdd={props.onAddMembers} onRemove={props.onRemoveMember} onRename={props.onRename} onLeave={props.onLeave}
          deviceCount={props.deviceCount}
          messageCount={props.messages.filter((m) => m.from !== "system").length}
          onWrite={() => { setDetails(false); inputRef.current?.focus(); }}
        />
      )}
    </>
  );
}
