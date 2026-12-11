import { useEffect, useState } from "react";
import { errorText } from "../api.ts";
import { runNewDevice } from "./linkFlow.ts";
import { httpLinkApi } from "./deviceSession.ts";

type State = "waiting" | "rejected" | "expired" | "confirm-reset" | "error";

/** New device: shows the code to compare on a device that is already signed in, until it links this one. */
export function LinkScreen(props: { identityKey: string; onLinked: () => void; onReset: () => Promise<void>; onLogout: () => void }) {
  const [state, setState] = useState<State>("waiting");
  const [code, setCode] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    setCode("");
    setState("waiting");
    runNewDevice(httpLinkApi, props.identityKey, setCode, { signal: abort.signal })
      .then((r) => {
        if (r === "done") props.onLinked();
        else if (r === "rejected" || r === "expired") setState(r);
      })
      .catch((e) => { if (!abort.signal.aborted) { setError(errorText(e)); setState("error"); } });
    return () => abort.abort();
  }, [attempt]);

  async function reset() {
    setError("");
    try {
      await props.onReset();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <main className="center">
      <section className="card" aria-live="polite">
        {state === "confirm-reset" ? (
          <>
            <h1>Відключити інші пристрої?</h1>
            <p>Інші пристрої буде відключено, а історія на цьому пристрої почнеться з нуля. Співрозмовники побачать, що ваш ключ змінився.</p>
            {error && <p className="error">{error}</p>}
            <button type="button" className="secondary" onClick={reset}>Відключити інші пристрої</button>
            <button type="button" className="link" onClick={() => setState("waiting")}>Скасувати</button>
          </>
        ) : (
          <>
            <h1>Підтвердіть вхід на іншому пристрої</h1>
            {state === "waiting" && (
              <>
                {code ? <p className="sas" aria-label={`Код ${code}`}>{code}</p> : <p className="muted">Чекаємо на інший пристрій</p>}
                <p>Відкрийте Port на пристрої, де ви вже ввійшли, і перевірте, що цифри збігаються.</p>
              </>
            )}
            {state === "rejected" && <p className="error">Відхилено на іншому пристрої.</p>}
            {state === "expired" && <p className="error">Час вийшов.</p>}
            {state === "error" && <p className="error">{error}</p>}
            {state !== "waiting" && <button type="button" onClick={() => setAttempt((n) => n + 1)}>Спробувати ще раз</button>}
            <button type="button" className="link" onClick={() => setState("confirm-reset")}>Немає доступу до інших пристроїв</button>
            <button type="button" className="link" onClick={props.onLogout}>Вийти</button>
          </>
        )}
      </section>
    </main>
  );
}
