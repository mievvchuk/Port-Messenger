import { useState, type FormEvent } from "react";
import type { VerifyCodeResponse } from "@port/shared";
import { api, errorText } from "../api.ts";

export function CodeScreen(props: { phone: string; onBack: () => void; onVerified: (r: VerifyCodeResponse) => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      props.onVerified(await api<VerifyCodeResponse>("POST", "/api/auth/verify-code", { phone: props.phone, code }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setError("");
    try {
      await api("POST", "/api/auth/request-code", { phone: props.phone });
      setInfo("Новий код надіслано.");
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h1>Код підтвердження</h1>
      <p className="muted">Надіслали код на {props.phone}</p>
      <input
        inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} aria-label="Код" placeholder="000000"
        className="code-input"
      />
      {error && <p className="error">{error}</p>}
      {info && <p className="muted">{info}</p>}
      <button disabled={busy || code.length !== 6}>Увійти</button>
      <div className="row">
        <button type="button" className="link" onClick={props.onBack}>Змінити номер</button>
        <button type="button" className="link" onClick={resend}>Надіслати ще раз</button>
      </div>
    </form>
  );
}
