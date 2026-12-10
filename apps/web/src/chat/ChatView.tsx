import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ChatMeta, StoredMessage } from "../crypto/localVault.ts";

const time = (at: number) => new Date(at).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
const STATUS: Record<string, string> = { sending: "…", sent: "✓", failed: "не надіслано" };

export function ChatView(props: {
  chat: ChatMeta; messages: StoredMessage[]; onSend: (text: string) => Promise<void>;
  onBack: () => void; onAcknowledgeKeyChange: () => void;
}) {
  const [text, setText] = useState("");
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
        <div>
          <strong>{props.chat.name}</strong>
          <div className="small muted">🔒 Наскрізне шифрування</div>
        </div>
      </header>
      {props.chat.keyChanged && (
        <div className="warning">
          Ключ безпеки {props.chat.name} змінився. Це буває після входу з нового пристрою.
          <button className="link" onClick={props.onAcknowledgeKeyChange}>Зрозуміло</button>
        </div>
      )}
      <div className="messages">
        {props.messages.map((m) =>
          m.from === "system" ? (
            <p key={m.id} className="system small muted">{m.text}</p>
          ) : (
            <div key={m.id} className={`bubble ${m.from === "me" ? "out" : "in"}`}>
              <span className="bubble-text">{m.text}</span>
              <span className="meta">{time(m.at)} {m.from === "me" && m.status ? STATUS[m.status] : ""}</span>
            </div>
          ),
        )}
        <div ref={endRef} />
      </div>
      <form className="composer" onSubmit={submit}>
        <input autoFocus placeholder="Повідомлення" value={text} onChange={(e) => setText(e.target.value)} aria-label="Повідомлення" maxLength={10000} />
        <button disabled={!text.trim()}>Надіслати</button>
      </form>
    </section>
  );
}
