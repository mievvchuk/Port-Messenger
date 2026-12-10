import { useEffect, useState } from "react";
import type { MeResponse } from "@port/shared";
import { api, ApiError } from "./api.ts";
import { PhoneScreen } from "./auth/PhoneScreen.tsx";
import { CodeScreen } from "./auth/CodeScreen.tsx";
import { NameScreen } from "./auth/NameScreen.tsx";

type View =
  | { name: "loading" }
  | { name: "phone" }
  | { name: "code"; phone: string }
  | { name: "password" }
  | { name: "profile" }
  | { name: "main"; me: MeResponse };

export function App() {
  const [view, setView] = useState<View>({ name: "loading" });

  async function refresh() {
    try {
      const me = await api<MeResponse>("GET", "/api/me");
      setView(me.displayName ? { name: "main", me } : { name: "profile" });
    } catch (e) {
      setView(e instanceof ApiError && e.code === "2fa_required" ? { name: "password" } : { name: "phone" });
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function logout() {
    await api("POST", "/api/auth/logout");
    setView({ name: "phone" });
  }

  switch (view.name) {
    case "loading":
      return <main className="center"><p className="muted">Завантаження…</p></main>;
    case "phone":
      return <main className="center"><PhoneScreen onSent={(phone) => setView({ name: "code", phone })} /></main>;
    case "code":
      return (
        <main className="center">
          <CodeScreen
            phone={view.phone}
            onBack={() => setView({ name: "phone" })}
            onVerified={(r) => (r.status === "2fa_required" ? setView({ name: "password" }) : void refresh())}
          />
        </main>
      );
    case "password":
      return <main className="center"><p className="muted">Потрібен пароль 2FA.</p></main>;
    case "profile":
      return <main className="center"><NameScreen onDone={(me) => setView({ name: "main", me })} /></main>;
    case "main":
      return (
        <main className="center">
          <h1>Вітаємо, {view.me.displayName}!</h1>
          <p className="muted">Чати з'являться в наступній версії.</p>
          <button onClick={logout}>Вийти</button>
        </main>
      );
  }
}
