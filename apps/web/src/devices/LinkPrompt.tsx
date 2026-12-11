import { useEffect, useState } from "react";
import { errorText } from "../api.ts";
import type { LinkAnswer } from "./linkFlow.ts";

type State =
  | { k: "checking" }
  | { k: "code"; code: string; identityKey: string }
  | { k: "bad" }
  | { k: "linking"; done: number; total: number }
  | { k: "error"; text: string };

/** Existing device: asks whether to link a new device after comparing the 6 digits. */
export function LinkPrompt(props: {
  name: string;
  full: boolean;
  answer: () => Promise<LinkAnswer>;
  onLink: (identityKey: string, onProgress: (done: number, total: number) => void) => Promise<void>;
  onReject: () => Promise<void>;
  onClose: () => void;
}) {
  const [state, setState] = useState<State>({ k: "checking" });

  useEffect(() => {
    props.answer()
      .then((a) => setState(a.ok ? { k: "code", code: a.code, identityKey: a.identityKey } : { k: "bad" }))
      .catch((e) => setState({ k: "error", text: errorText(e) }));
  }, []);

  async function link(identityKey: string) {
    setState({ k: "linking", done: 0, total: 0 });
    try {
      await props.onLink(identityKey, (done, total) => setState({ k: "linking", done, total }));
      props.onClose();
    } catch (e) {
      setState({ k: "error", text: errorText(e) });
    }
  }

  async function reject() {
    try { await props.onReject(); } catch { /* the request may have expired already */ }
    props.onClose();
  }

  return (
    <div className="overlay">
      <section className="card" role="dialog" aria-modal="true" aria-labelledby="link-title" aria-live="polite">
        <h2 id="link-title">Підключити {props.name}?</h2>
        {state.k === "checking" && <p className="muted">Перевіряємо новий пристрій</p>}
        {state.k === "bad" && <p className="error">Не вдалося перевірити новий пристрій. Не підключайте його.</p>}
        {state.k === "error" && <p className="error">{state.text}</p>}
        {state.k === "code" && (
          <>
            <p className="sas" aria-label={`Код ${state.code}`}>{state.code}</p>
            <p>Підключіть, лише якщо ці цифри збігаються з цифрами на новому пристрої.</p>
            {props.full
              ? <p className="error">Спершу відключіть один із пристроїв.</p>
              : <button type="button" className="btn-ink" onClick={() => link(state.identityKey)}>Підключити</button>}
          </>
        )}
        {state.k === "linking" && (
          <p className="muted">{state.total ? `Переносимо історію: ${state.done} з ${state.total}` : "Підключаємо"}</p>
        )}
        {state.k !== "linking" && (
          <button type="button" className="link" onClick={state.k === "error" ? props.onClose : reject}>
            {state.k === "error" ? "Закрити" : "Відхилити"}
          </button>
        )}
      </section>
    </div>
  );
}
