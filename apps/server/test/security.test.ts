import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { codeFrom, login, makeApp, newPhone, sidCookie } from "./helpers.ts";
import { connect } from "./ws.ts";

const { app, db, sms, email } = await makeApp({ authRateLimit: 1000 });
const limited = await makeApp();
let base = "";
beforeAll(async () => {
  base = (await app.listen({ port: 0, host: "127.0.0.1" })).replace("http", "ws");
});
afterAll(async () => {
  await app.close();
  await limited.app.close();
});

const post = (url: string, cookie: string, payload?: object, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url, headers: { cookie, ...headers }, payload });
const me = (cookie: string) => app.inject({ method: "GET", url: "/api/me", headers: { cookie } });

async function withTwoFactor(password = "right password") {
  const u = await login(app, sms);
  const addr = `sec${Date.now()}${Math.random().toString(36).slice(2)}@example.com`;
  await post("/api/2fa/email", u.cookie, { email: addr });
  await post("/api/2fa/enable", u.cookie, { password, email: addr, emailCode: codeFrom(email.last(addr)) });
  return { ...u, addr, password };
}

async function relogin(phone: string) {
  await db.verificationCode.deleteMany({ where: { target: phone } });
  await app.inject({ method: "POST", url: "/api/auth/request-code", payload: { phone } });
  const res = await app.inject({ method: "POST", url: "/api/auth/verify-code", payload: { phone, code: codeFrom(sms.last(phone)) } });
  return sidCookie(res);
}

const keys = (identityByte: number) => ({
  registrationId: 7,
  identityKey: Buffer.alloc(33, identityByte).toString("base64"),
  signedPreKey: { keyId: 1, publicKey: Buffer.alloc(33, 2).toString("base64"), signature: Buffer.alloc(64, 3).toString("base64") },
  preKeys: [],
});

describe("brute-force protections", () => {
  test("parallel wrong 2FA passwords still lock the account after 5", async () => {
    const u = await withTwoFactor();
    const pending = await relogin(u.phone);
    await Promise.all(Array.from({ length: 10 }, () => post("/api/2fa/verify", pending, { password: "wrong guess" })));
    expect((await post("/api/2fa/verify", pending, { password: u.password })).statusCode).toBe(429);
  });

  test("parallel wrong SMS codes still burn the code after 5", async () => {
    const phone = newPhone();
    await app.inject({ method: "POST", url: "/api/auth/request-code", payload: { phone } });
    const code = codeFrom(sms.last(phone));
    const wrong = code === "000000" ? "111111" : "000000";
    await Promise.all(Array.from({ length: 10 }, () =>
      app.inject({ method: "POST", url: "/api/auth/verify-code", payload: { phone, code: wrong } })));
    const r = await app.inject({ method: "POST", url: "/api/auth/verify-code", payload: { phone, code } });
    expect(r.statusCode).toBe(400);
  });

  test("a spoofed X-Forwarded-For does not reset the per-IP limit", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 32; i++) {
      const r = await limited.app.inject({
        method: "POST", url: "/api/auth/request-code", payload: { phone: newPhone() },
        headers: { "x-forwarded-for": `10.0.${i}.1` },
      });
      statuses.push(r.statusCode);
    }
    expect(statuses).toContain(429);
  });

  test("a 2FA-pending session expires within 10 minutes; completing 2FA extends it", async () => {
    const u = await withTwoFactor();
    const pending = await relogin(u.phone);
    const token = pending.slice("sid=".length);
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update(token).digest("hex");
    const s1 = await db.session.findUniqueOrThrow({ where: { tokenHash: hash } });
    expect(s1.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(10 * 60_000 + 1000);
    await post("/api/2fa/verify", pending, { password: u.password });
    const s2 = await db.session.findUniqueOrThrow({ where: { tokenHash: hash } });
    expect(s2.expiresAt.getTime() - Date.now()).toBeGreaterThan(24 * 3_600_000);
  });
});

describe("rate limits on discovery and keys", () => {
  test("phone lookup is rate limited", async () => {
    const u = await login(app, sms);
    const statuses: number[] = [];
    for (let i = 0; i < 32; i++) {
      statuses.push((await app.inject({ method: "GET", url: `/api/users/lookup?phone=${encodeURIComponent(newPhone())}`, headers: { cookie: u.cookie } })).statusCode);
    }
    expect(statuses).toContain(429);
  });

  test("prekey bundle fetching is rate limited", async () => {
    const u = await login(app, sms);
    const statuses: number[] = [];
    for (let i = 0; i < 62; i++) {
      statuses.push((await app.inject({ method: "GET", url: `/api/keys/bundle/nobody`, headers: { cookie: u.cookie } })).statusCode);
    }
    expect(statuses).toContain(429);
  });
});

describe("websocket hardening", () => {
  async function user() {
    const u = await login(app, sms);
    return { ...u, id: (await me(u.cookie)).json().id as string };
  }

  test("a frame sent immediately on open is not dropped", async () => {
    const a = await user();
    const b = await user();
    const c = connect(base, a.cookie);
    await c.open;
    c.send({ t: "send", to: b.id, type: 1, body: "eA==", clientId: "early" });
    const frames = [await c.next(), await c.next()];
    expect(frames).toContainEqual(expect.objectContaining({ t: "sent", clientId: "early" }));
    c.ws.close();
  });

  test("foreign Origin is rejected with 4403", async () => {
    const a = await user();
    const c = connect(base, a.cookie, "http://evil.example");
    expect(await c.closed).toBe(4403);
  });

  test("allowed Origin is accepted", async () => {
    const a = await user();
    const c = connect(base, a.cookie, "http://localhost:5173");
    await c.open;
    expect(await c.next()).toEqual({ t: "ready" });
    c.ws.close();
  });

  test("logout closes the session's open socket", async () => {
    const a = await user();
    const c = connect(base, a.cookie);
    await c.open; await c.next();
    await post("/api/auth/logout", a.cookie);
    expect(await c.closed).toBe(4401);
  });

  test("password reset closes sockets of the other sessions", async () => {
    const u = await withTwoFactor();
    const c = connect(base, u.cookie);
    await c.open; await c.next();
    const pending = await relogin(u.phone);
    await post("/api/2fa/reset/request", pending);
    await post("/api/2fa/reset/confirm", pending, { code: codeFrom(email.last(u.addr)), newPassword: "another password" });
    expect(await c.closed).toBe(4401);
  });

  test("uploading a new identity key signs out the user's other sessions", async () => {
    const a = await user();
    await app.inject({ method: "PUT", url: "/api/keys", headers: { cookie: a.cookie }, payload: keys(1) });
    const old = connect(base, a.cookie);
    await old.open; await old.next();

    await db.verificationCode.deleteMany({ where: { target: a.phone } });
    const second = await login(app, sms, a.phone);
    await app.inject({ method: "PUT", url: "/api/keys", headers: { cookie: second.cookie }, payload: keys(1) });
    expect((await me(a.cookie)).statusCode).toBe(200); // same identity: nothing revoked

    await app.inject({ method: "PUT", url: "/api/keys", headers: { cookie: second.cookie }, payload: keys(9) });
    expect((await me(a.cookie)).statusCode).toBe(401);
    expect((await me(second.cookie)).statusCode).toBe(200);
    expect(await old.closed).toBe(4401);
  });

  test("message flooding is rate limited per sender", async () => {
    const a = await user();
    const b = await user();
    const c = connect(base, a.cookie);
    await c.open; await c.next();
    for (let i = 0; i < 35; i++) c.send({ t: "send", to: b.id, type: 1, body: "eA==", clientId: `f${i}` });
    const frames = [];
    for (let i = 0; i < 35; i++) frames.push(await c.next());
    expect(frames).toContainEqual(expect.objectContaining({ t: "error", error: "rate_limited" }));
    c.ws.close();
  });

  test("a recipient's pending queue is capped", async () => {
    const a = await user();
    const b = await user();
    await db.envelope.createMany({ data: Array.from({ length: 1000 }, () => ({ senderId: a.id, recipientId: b.id, type: 1, body: "eA==" })) });
    const c = connect(base, a.cookie);
    await c.open; await c.next();
    c.send({ t: "send", to: b.id, type: 1, body: "eA==", clientId: "over" });
    expect(await c.next()).toEqual({ t: "error", clientId: "over", error: "recipient_full" });
    c.ws.close();
  });
});
