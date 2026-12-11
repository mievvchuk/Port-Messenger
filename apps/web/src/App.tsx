import { useEffect, useState } from "react";
import type { MeResponse } from "@port/shared";
import { api, ApiError } from "./api.ts";
import { PhoneScreen } from "./auth/PhoneScreen.tsx";
import { CodeScreen } from "./auth/CodeScreen.tsx";
import { NameScreen } from "./auth/NameScreen.tsx";
import { Messenger } from "./chat/Messenger.tsx";
import { PasswordScreen } from "./auth/PasswordScreen.tsx";
import { ResetPasswordScreen } from "./auth/ResetPasswordScreen.tsx";
import { SecuritySettings } from "./settings/SecuritySettings.tsx";
import { LogoMark } from "./ui/Logo.tsx";

type View =
  | { name: "loading" }
  | { name: "phone" }
  | { name: "code"; phone: string }
  | { name: "password" }
  | { name: "reset" }
  | { name: "settings"; me: MeResponse }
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
      return <main className="center splash"><LogoMark size={72} /><p className="muted">Завантаження…</p></main>;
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
      return (
        <main className="center">
          <PasswordScreen onDone={refresh} onForgot={() => setView({ name: "reset" })} onCancel={logout} />
        </main>
      );
    case "reset":
      return (
        <main className="center">
          <ResetPasswordScreen onDone={refresh} onBack={() => setView({ name: "password" })} />
        </main>
      );
    case "settings":
      return (
        <SecuritySettings
          me={view.me}
          onChanged={(me) => setView({ name: "settings", me })}
          onClose={() => setView({ name: "main", me: view.me })}
        />
      );
    case "profile":
      return <main className="center"><NameScreen onDone={(me) => setView({ name: "main", me })} /></main>;
    case "main":
      return (
        <Messenger
          me={view.me} onLogout={logout} onSettings={() => setView({ name: "settings", me: view.me })}
          onSessionLost={() => setView({ name: "phone" })}
        />
      );
  }
}
