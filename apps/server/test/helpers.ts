import { buildApp } from "../src/app.ts";
import { createDb } from "../src/db.ts";
import { FakeProvider } from "../src/providers.ts";

export async function makeApp(opts: { authRateLimit?: number } = {}) {
  const db = createDb("file:./test.db");
  const sms = new FakeProvider();
  const email = new FakeProvider();
  const app = await buildApp({ db, sms, email, ...opts });
  return { app, db, sms, email };
}

type App = Awaited<ReturnType<typeof makeApp>>["app"];

let counter = 0;
/** Differs between test files running in parallel against the same database. */
const RUN = process.pid + Date.now();
/** Unique valid Ukrainian mobile number per call. */
export function newPhone(): string {
  counter += 1;
  return `+38067${String(RUN % 1000).padStart(3, "0")}${String(counter).padStart(4, "0")}`;
}

export function sidCookie(res: { cookies: { name: string; value: string }[] }): string {
  const c = res.cookies.find((x) => x.name === "sid");
  if (!c) throw new Error("no sid cookie");
  return `sid=${c.value}`;
}

export function codeFrom(text: string | undefined): string {
  const m = text?.match(/\b(\d{6})\b/);
  if (!m) throw new Error(`no code in: ${text}`);
  return m[1];
}

/** Full phone login; returns the session cookie header. */
export async function login(app: App, sms: FakeProvider, phone = newPhone()) {
  await app.inject({ method: "POST", url: "/api/auth/request-code", payload: { phone } });
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/verify-code",
    payload: { phone, code: codeFrom(sms.last(phone)) },
  });
  return { cookie: sidCookie(res), phone, body: res.json() };
}

let keySeed = 0;
const b64 = (len: number, n: number) => Buffer.alloc(len, n % 256).toString("base64");

/** Keys for one fake device; every call gets a distinct identity key. */
export function deviceKeys(preKeyIds: number[] = [1, 2], name = "Тестовий браузер") {
  keySeed += 1;
  const id = Buffer.alloc(33, 0);
  id.writeUInt32BE(keySeed, 1);
  return {
    registrationId: 1000 + (keySeed % 9000),
    identityKey: id.toString("base64"),
    signedPreKey: { keyId: 1, publicKey: b64(33, 2), signature: b64(64, 3) },
    preKeys: preKeyIds.map((keyId) => ({ keyId, publicKey: b64(33, 10 + keyId) })),
    name,
  };
}

/** Logs in (a new or existing phone) and uploads keys, i.e. registers one device. */
export async function loginDevice(app: App, sms: FakeProvider, phone = newPhone(), preKeyIds: number[] = [1, 2]) {
  const s = await login(app, sms, phone);
  const keys = deviceKeys(preKeyIds);
  const put = await app.inject({ method: "PUT", url: "/api/keys", headers: { cookie: s.cookie }, payload: keys });
  if (put.statusCode !== 200) throw new Error(`PUT /api/keys ${put.statusCode} ${put.body}`);
  const { deviceId, active } = put.json() as { deviceId: number; active: boolean };
  const id = (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: s.cookie } })).json().id as string;
  return { ...s, id, deviceId, active, identityKey: keys.identityKey };
}

type Dev = { deviceId: number; identityKey: string };
/** A device list as the server sees it (the server never checks the signature). */
export const signedList = (userId: string, version: number, devices: Dev[], signerDeviceId = devices[0].deviceId) => ({
  list: { userId, version, devices: devices.map((d) => ({ deviceId: d.deviceId, identityKey: d.identityKey, name: `Пристрій ${d.deviceId}`, addedAt: 1 })) },
  signerDeviceId,
  signature: b64(64, 9),
});

export async function publishList(app: App, cookie: string, body: ReturnType<typeof signedList>) {
  return app.inject({ method: "PUT", url: "/api/devices/list", headers: { cookie }, payload: body });
}
