import { useState, type FormEvent } from "react";
import type { MeResponse } from "@port/shared";
import { api, errorText } from "../api.ts";

export function NameScreen({ onDone }: { onDone: (me: MeResponse) => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      onDone(await api<MeResponse>("POST", "/api/auth/profile", { displayName: name }));
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h1>Як вас звати?</h1>
      <p className="muted">Це ім'я бачитимуть ваші співрозмовники.</p>
      <input autoFocus maxLength={64} value={name} onChange={(e) => setName(e.target.value)} aria-label="Ім'я" />
      {error && <p className="error">{error}</p>}
      <button disabled={!name.trim()}>Продовжити</button>
    </form>
  );
}
