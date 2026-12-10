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
/** Unique valid Ukrainian mobile number per call. */
export function newPhone(): string {
  counter += 1;
  return `+38067${String(Date.now() % 100000).padStart(5, "0")}${String(counter).padStart(2, "0")}`;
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
