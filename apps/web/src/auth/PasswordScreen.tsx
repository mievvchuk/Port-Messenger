import { useState, type FormEvent } from "react";
import { api, errorText } from "../api.ts";

export function PasswordScreen(props: { onDone: () => void; onForgot: () => void; onCancel: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("POST", "/api/2fa/verify", { password });
      props.onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h1>Пароль</h1>
      <p className="muted">Для акаунта увімкнено двоетапну перевірку. Введіть ваш додатковий пароль.</p>
      <input type="password" autoFocus autoComplete="current-password" value={password}
        onChange={(e) => setPassword(e.target.value)} aria-label="Пароль" />
      {error && <p className="error">{error}</p>}
      <button disabled={busy || !password}>Увійти</button>
      <div className="row">
        <button type="button" className="link" onClick={props.onCancel}>Інший номер</button>
        <button type="button" className="link" onClick={props.onForgot}>Забули пароль?</button>
      </div>
    </form>
  );
}
