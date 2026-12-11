import { useState, type FormEvent } from "react";
import { api, errorText } from "../api.ts";
import { LogoMark } from "../ui/Logo.tsx";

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
    <form className="card welcome" onSubmit={submit}>
      <div className="welcome-head">
        <LogoMark size={88} />
        <h1>Вітаємо у Port</h1>
        <p className="muted">Повідомлення шифруються на ваших пристроях. Введіть номер телефону, і ми надішлемо код.</p>
      </div>
      <input
        type="tel" autoFocus autoComplete="tel" value={phone}
        onChange={(e) => setPhone(e.target.value)} aria-label="Номер телефону"
      />
      {error && <p className="error">{error}</p>}
      <button disabled={busy}>{busy ? "Надсилаємо…" : "Отримати код"}</button>
    </form>
  );
}
