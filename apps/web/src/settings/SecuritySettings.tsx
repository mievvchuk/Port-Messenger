import { useState, type FormEvent } from "react";
import type { MeResponse } from "@port/shared";
import { api, errorText } from "../api.ts";
import { DevicesSection } from "../devices/DevicesSection.tsx";

type Mode = "idle" | "enable" | "change-email" | "disable";

export function SecuritySettings(props: { me: MeResponse; onChanged: (me: MeResponse) => void; onClose: () => void }) {
  const { me } = props;
  const [mode, setMode] = useState<Mode>("idle");
  const [email, setEmail] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  function reset(next: Mode) {
    setMode(next);
    setEmail(""); setCode(""); setPassword(""); setRepeat(""); setError(""); setCodeSent(false);
  }

  async function sendCode() {
    setError("");
    try {
      await api("POST", "/api/2fa/email", { email });
      setCodeSent(true);
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      if (mode === "enable") {
        if (password !== repeat) return setError("Паролі не збігаються.");
        props.onChanged(await api<MeResponse>("POST", "/api/2fa/enable", { password, email, emailCode: code }));
        setInfo("Двоетапну перевірку увімкнено.");
      } else if (mode === "change-email") {
        props.onChanged(await api<MeResponse>("POST", "/api/2fa/change-email", { password, email, emailCode: code }));
        setInfo("Email для відновлення змінено.");
      } else if (mode === "disable") {
        await api("POST", "/api/2fa/disable", { password });
        props.onChanged(await api<MeResponse>("GET", "/api/me"));
        setInfo("Двоетапну перевірку вимкнено.");
      }
      reset("idle");
    } catch (err) {
      setError(errorText(err));
    }
  }

  const emailStep = (
    <>
      <div className="row-input">
        <input type="email" placeholder="Email для відновлення" value={email} disabled={codeSent}
          onChange={(e) => setEmail(e.target.value)} aria-label="Email для відновлення" />
        <button type="button" onClick={sendCode} disabled={!email || codeSent}>Надіслати код</button>
      </div>
      {codeSent && (
        <input inputMode="numeric" maxLength={6} placeholder="Код з email" value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} aria-label="Код з email" />
      )}
    </>
  );

  return (
    <main className="center">
      <section className="card">
        <h1>Безпека</h1>
        <p className="muted">
          Двоетапна перевірка: <strong>{me.twoFactorEnabled ? "увімкнена" : "вимкнена"}</strong>
          {me.recoveryEmail && <><br />Email для відновлення: {me.recoveryEmail}</>}
        </p>
        <p className="muted small">
          Після коду з SMS буде потрібен ще й пароль. Якщо ви забудете пароль, його можна скинути через email.
          Повідомлення зашифровані на пристроях: ні email, ні сервер не дають доступу до вашої переписки.
        </p>
        {info && <p className="ok">{info}</p>}

        {mode === "idle" && (
          me.twoFactorEnabled ? (
            <div className="stack">
              <button onClick={() => reset("change-email")}>Змінити email</button>
              <button className="secondary" onClick={() => reset("disable")}>Вимкнути двоетапну перевірку</button>
            </div>
          ) : (
            <button onClick={() => reset("enable")}>Увімкнути двоетапну перевірку</button>
          )
        )}

        {mode !== "idle" && (
          <form className="stack" onSubmit={submit}>
            {mode === "enable" && (
              <>
                <input type="password" autoComplete="new-password" placeholder="Пароль (від 8 символів)" value={password}
                  onChange={(e) => setPassword(e.target.value)} aria-label="Новий пароль" />
                <input type="password" autoComplete="new-password" placeholder="Повторіть пароль" value={repeat}
                  onChange={(e) => setRepeat(e.target.value)} aria-label="Повторіть пароль" />
                {emailStep}
              </>
            )}
            {mode === "change-email" && (
              <>
                <input type="password" autoComplete="current-password" placeholder="Поточний пароль" value={password}
                  onChange={(e) => setPassword(e.target.value)} aria-label="Поточний пароль" />
                {emailStep}
              </>
            )}
            {mode === "disable" && (
              <input type="password" autoComplete="current-password" placeholder="Поточний пароль" value={password}
                onChange={(e) => setPassword(e.target.value)} aria-label="Поточний пароль" />
            )}
            {error && <p className="error">{error}</p>}
            <button disabled={!password || (mode !== "disable" && code.length !== 6)}>Підтвердити</button>
            <button type="button" className="link" onClick={() => reset("idle")}>Скасувати</button>
          </form>
        )}
        <DevicesSection myId={me.id} />
        <button type="button" className="link" onClick={props.onClose}>Повернутися до чатів</button>
      </section>
    </main>
  );
}
