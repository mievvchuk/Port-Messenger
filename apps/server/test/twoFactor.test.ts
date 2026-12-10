import { afterAll, describe, expect, test } from "vitest";
import { codeFrom, login, makeApp, sidCookie } from "./helpers.ts";

const { app, db, sms, email } = await makeApp();
afterAll(() => app.close());

const post = (url: string, cookie: string, payload?: object) =>
  app.inject({ method: "POST", url, headers: { cookie }, payload });
const me = (cookie: string) => app.inject({ method: "GET", url: "/api/me", headers: { cookie } });

let mailN = 0;
const newEmail = () => `user${Date.now()}${++mailN}@example.com`;

async function enable(cookie: string, password = "correct horse") {
  const addr = newEmail();
  expect((await post("/api/2fa/email", cookie, { email: addr })).statusCode).toBe(204);
  const res = await post("/api/2fa/enable", cookie, { password, email: addr, emailCode: codeFrom(email.last(addr)) });
  expect(res.statusCode).toBe(200);
  return addr;
}

/** Logs in again by phone; returns the pending-2FA session cookie. */
async function relogin(phone: string) {
  await db.verificationCode.deleteMany({ where: { target: phone } });
  await app.inject({ method: "POST", url: "/api/auth/request-code", payload: { phone } });
  const res = await app.inject({ method: "POST", url: "/api/auth/verify-code", payload: { phone, code: codeFrom(sms.last(phone)) } });
  return { cookie: sidCookie(res), body: res.json() };
}

describe("enabling 2FA", () => {
  test("wrong email code is rejected", async () => {
    const { cookie } = await login(app, sms);
    const addr = newEmail();
    await post("/api/2fa/email", cookie, { email: addr });
    const code = codeFrom(email.last(addr));
    const res = await post("/api/2fa/enable", cookie, { password: "long enough", email: addr, emailCode: code === "000000" ? "111111" : "000000" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_code" });
  });

  test("password shorter than 8 characters is rejected", async () => {
    const { cookie } = await login(app, sms);
    const addr = newEmail();
    await post("/api/2fa/email", cookie, { email: addr });
    const res = await post("/api/2fa/enable", cookie, { password: "1234567", email: addr, emailCode: codeFrom(email.last(addr)) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "weak_password" });
  });

  test("invalid email address is rejected", async () => {
    const { cookie } = await login(app, sms);
    expect((await post("/api/2fa/email", cookie, { email: "not-an-email" })).statusCode).toBe(400);
  });

  test("password is stored as an Argon2id hash and /me reports 2FA on", async () => {
    const { cookie, phone } = await login(app, sms);
    const addr = await enable(cookie);
    const user = await db.user.findUniqueOrThrow({ where: { phone } });
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(user.recoveryEmail).toBe(addr);
    expect((await me(cookie)).json()).toMatchObject({ twoFactorEnabled: true, recoveryEmail: addr });
  });
});

describe("login with 2FA", () => {
  test("after the SMS code the session is pending: protected endpoints return 2fa_required", async () => {
    const { cookie, phone } = await login(app, sms);
    await enable(cookie);
    const pending = await relogin(phone);
    expect(pending.body).toMatchObject({ status: "2fa_required" });
    const r = await me(pending.cookie);
    expect(r.statusCode).toBe(401);
    expect(r.json()).toEqual({ error: "2fa_required" });
    expect((await app.inject({ method: "GET", url: "/api/keys/count", headers: { cookie: pending.cookie } })).statusCode).toBe(401);
  });

  test("correct password completes login", async () => {
    const { cookie, phone } = await login(app, sms);
    await enable(cookie, "my secret pass");
    const pending = await relogin(phone);
    expect((await post("/api/2fa/verify", pending.cookie, { password: "my secret pass" })).statusCode).toBe(204);
    expect((await me(pending.cookie)).statusCode).toBe(200);
  });

  test("5 wrong passwords lock further attempts with 429, even the right one", async () => {
    const { cookie, phone } = await login(app, sms);
    await enable(cookie, "my secret pass");
    const pending = await relogin(phone);
    for (let i = 0; i < 5; i++) {
      const r = await post("/api/2fa/verify", pending.cookie, { password: "wrong password" });
      expect(r.statusCode).toBe(400);
      expect(r.json()).toEqual({ error: "invalid_password" });
    }
    expect((await post("/api/2fa/verify", pending.cookie, { password: "my secret pass" })).statusCode).toBe(429);
  });

  test("a fully logged-in session cannot call the pending-only verify endpoint", async () => {
    const { cookie } = await login(app, sms);
    expect((await post("/api/2fa/verify", cookie, { password: "whatever1" })).statusCode).toBe(401);
  });
});

describe("password recovery by email", () => {
  test("reset code from the recovery email sets a new password; the old one stops working", async () => {
    const { cookie, phone } = await login(app, sms);
    const addr = await enable(cookie, "old password");
    const pending = await relogin(phone);

    const req = await post("/api/2fa/reset/request", pending.cookie);
    expect(req.statusCode).toBe(200);
    expect(req.json().emailHint).toMatch(/^u\*\*\*@example\.com$/);

    const confirm = await post("/api/2fa/reset/confirm", pending.cookie, { code: codeFrom(email.last(addr)), newPassword: "new password" });
    expect(confirm.statusCode).toBe(204);
    expect((await me(pending.cookie)).statusCode).toBe(200);

    const again = await relogin(phone);
    expect((await post("/api/2fa/verify", again.cookie, { password: "old password" })).statusCode).toBe(400);
    expect((await post("/api/2fa/verify", again.cookie, { password: "new password" })).statusCode).toBe(204);
  });

  test("reset with a wrong code fails", async () => {
    const { cookie, phone } = await login(app, sms);
    await enable(cookie);
    const pending = await relogin(phone);
    await post("/api/2fa/reset/request", pending.cookie);
    const r = await post("/api/2fa/reset/confirm", pending.cookie, { code: "000000", newPassword: "new password" });
    // 1-in-a-million chance the real code is 000000; acceptable for a test
    expect(r.statusCode).toBe(400);
  });

  test("reset logs out the user's other sessions", async () => {
    const { cookie, phone } = await login(app, sms);
    const addr = await enable(cookie);
    const pending = await relogin(phone);
    await post("/api/2fa/reset/request", pending.cookie);
    await post("/api/2fa/reset/confirm", pending.cookie, { code: codeFrom(email.last(addr)), newPassword: "brand new pass" });
    expect((await me(cookie)).statusCode).toBe(401);
  });
});

describe("managing 2FA", () => {
  test("disable requires the current password", async () => {
    const { cookie, phone } = await login(app, sms);
    await enable(cookie, "keep me safe");
    const bad = await post("/api/2fa/disable", cookie, { password: "nope nope" });
    expect(bad.statusCode).toBe(403);
    expect(bad.json()).toEqual({ error: "invalid_password" });
    expect((await post("/api/2fa/disable", cookie, { password: "keep me safe" })).statusCode).toBe(204);
    const user = await db.user.findUniqueOrThrow({ where: { phone } });
    expect(user.passwordHash).toBeNull();
    expect(user.recoveryEmail).toBeNull();
  });

  test("change email requires the password and a code sent to the new address", async () => {
    const { cookie } = await login(app, sms);
    await enable(cookie, "keep me safe");
    const next = newEmail();
    await post("/api/2fa/email", cookie, { email: next });
    const code = codeFrom(email.last(next));
    expect((await post("/api/2fa/change-email", cookie, { password: "wrong pass", email: next, emailCode: code })).statusCode).toBe(403);
    const ok = await post("/api/2fa/change-email", cookie, { password: "keep me safe", email: next, emailCode: code });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ recoveryEmail: next });
  });
});
