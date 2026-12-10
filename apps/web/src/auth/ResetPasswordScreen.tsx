import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ResetRequestResponse } from "@port/shared";
import { api, errorText } from "../api.ts";

export function ResetPasswordScreen(props: { onDone: () => void; onBack: () => void }) {
  const [hint, setHint] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState("");

  const requested = useRef(false);

  useEffect(() => {
    // Send the email once per screen, even when React re-runs effects (StrictMode).
    if (requested.current) return;
    requested.current = true;
    api<ResetRequestResponse>("POST", "/api/2fa/reset/request")
      .then((r) => setHint(r.emailHint))
      .catch((e) => setError(errorText(e)));
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password !== repeat) return setError("Паролі не збігаються.");
    setError("");
    try {
      await api("POST", "/api/2fa/reset/confirm", { code, newPassword: password });
      props.onDone();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h1>Відновлення пароля</h1>
      <p className="muted">{hint ? `Ми надіслали код на ${hint}.` : "Надсилаємо код на ваш email для відновлення…"}</p>
      <input inputMode="numeric" maxLength={6} placeholder="Код з email" value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} aria-label="Код з email" className="code-input" />
      <input type="password" autoComplete="new-password" placeholder="Новий пароль (від 8 символів)" value={password}
        onChange={(e) => setPassword(e.target.value)} aria-label="Новий пароль" />
      <input type="password" autoComplete="new-password" placeholder="Повторіть пароль" value={repeat}
        onChange={(e) => setRepeat(e.target.value)} aria-label="Повторіть пароль" />
      {error && <p className="error">{error}</p>}
      <button disabled={code.length !== 6 || password.length < 8}>Зберегти новий пароль</button>
      <p className="muted small">Після скидання пароля інші ваші пристрої буде відключено.</p>
      <button type="button" className="link" onClick={props.onBack}>Назад</button>
    </form>
  );
}
