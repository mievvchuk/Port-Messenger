import { useState, type FormEvent } from "react";
import { api, errorText } from "../api.ts";

export function PhoneScreen({ onSent }: { onSent: (phone: string) => void }) {
  const [phone, setPhone] = useState("+380");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("POST", "/api/auth/request-code", { phone });
      onSent(phone);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h1>Port Messenger</h1>
      <p className="muted">Введіть номер телефону, і ми надішлемо код підтвердження.</p>
      <input
        type="tel" autoFocus autoComplete="tel" value={phone}
        onChange={(e) => setPhone(e.target.value)} aria-label="Номер телефону"
      />
      {error && <p className="error">{error}</p>}
      <button disabled={busy}>{busy ? "Надсилаємо…" : "Отримати код"}</button>
    </form>
  );
}
