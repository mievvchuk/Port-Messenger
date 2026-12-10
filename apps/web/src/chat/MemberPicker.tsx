import { useId, useState, type FormEvent } from "react";
import { MAX_GROUP_MEMBERS } from "@port/shared";
import { ApiError, errorText } from "../api.ts";
import { lookupUser } from "./keysApi.ts";
import type { GroupMember } from "./groups.ts";

/** Phone-number input that resolves registered users and adds them to a list. */
export function MemberPicker(props: { meId: string; existing: GroupMember[]; label: string; onAdd: (m: GroupMember) => void }) {
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const id = useId();

  async function add(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (props.existing.length >= MAX_GROUP_MEMBERS) return setError(`У групі може бути до ${MAX_GROUP_MEMBERS} учасників.`);
    try {
      const u = await lookupUser(phone);
      if (u.id === props.meId) return setError("Ви вже в групі.");
      if (props.existing.some((m) => m.id === u.id)) return setError("Ця людина вже в списку.");
      props.onAdd({ id: u.id, name: u.displayName ?? u.phone, phone: u.phone });
      setPhone("");
    } catch (err) {
      setError(err instanceof ApiError && err.code === "not_found" ? "Цей номер ще не зареєстрований у Port." : errorText(err));
    }
  }

  return (
    <form className="picker" onSubmit={add}>
      <label htmlFor={id}>{props.label}</label>
      <div className="compose-row">
        <input id={id} type="tel" inputMode="tel" placeholder="+380…" value={phone} onChange={(e) => setPhone(e.target.value)} />
        <button className="btn btn-quiet" disabled={!phone.trim()}>Додати</button>
      </div>
      {error && <p className="error">{error}</p>}
    </form>
  );
}
