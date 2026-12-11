import { useEffect, useState } from "react";
import type { DeviceInfo } from "@port/shared";
import { errorText } from "../api.ts";
import { listMyDevices } from "../chat/keysApi.ts";
import { openDevice, type DeviceSession } from "./deviceSession.ts";

const date = (iso: string) => new Date(iso).toLocaleDateString("uk-UA", { day: "numeric", month: "long", year: "numeric" });

/** «Безпека» → «Пристрої»: every linked device, with a way to disconnect the others. */
export function DevicesSection(props: { myId: string }) {
  const [session, setSession] = useState<DeviceSession>();
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [confirm, setConfirm] = useState<DeviceInfo>();
  const [error, setError] = useState("");

  async function load() {
    setDevices((await listMyDevices()).filter((d) => d.active));
  }

  useEffect(() => {
    openDevice(props.myId).then(setSession).then(load).catch((e) => setError(errorText(e)));
  }, [props.myId]);

  async function remove(d: DeviceInfo) {
    if (!session) return;
    setError("");
    try {
      await session.directory.publishOwn({ remove: d.deviceId });
      setConfirm(undefined);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <section className="stack" aria-labelledby="devices-title">
      <h2 id="devices-title">Пристрої</h2>
      <ul className="devices">
        {devices.map((d) => (
          <li key={d.deviceId}>
            <div>
              <p className="device-name">{d.name}</p>
              <p className="muted small">
                {d.deviceId === session?.deviceId ? "Цей пристрій, додано " : "Додано "}{date(d.createdAt)}
                {d.deviceId !== session?.deviceId && d.lastSeenAt && <><br />Був активний {date(d.lastSeenAt)}</>}
              </p>
            </div>
            {session && d.deviceId !== session.deviceId && (
              <button type="button" className="link" onClick={() => setConfirm(d)}>Відключити</button>
            )}
          </li>
        ))}
      </ul>
      {confirm && (
        <div className="stack">
          <p>Відключити {confirm.name}? На ньому зникне доступ до переписки.</p>
          <button type="button" className="secondary" onClick={() => remove(confirm)}>Відключити</button>
          <button type="button" className="link" onClick={() => setConfirm(undefined)}>Скасувати</button>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
