import { afterAll, describe, expect, test } from "vitest";
import { codeFrom, login, makeApp, newPhone, sidCookie } from "./helpers.ts";

const { app, db, sms } = await makeApp();
afterAll(() => app.close());

const requestCode = (phone: string) =>
  app.inject({ method: "POST", url: "/api/auth/request-code", payload: { phone } });
const verify = (phone: string, code: string) =>
  app.inject({ method: "POST", url: "/api/auth/verify-code", payload: { phone, code } });

describe("phone auth", () => {
  test("new number gets a code and creates a user", async () => {
    const phone = newPhone();
    expect((await requestCode(phone)).statusCode).toBe(204);
    const res = await verify(phone, codeFrom(sms.last(phone)));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok", isNew: true });
    expect(await db.user.count({ where: { phone } })).toBe(1);
  });

  test("number is normalized to E.164", async () => {
    const phone = newPhone();
    const spaced = phone.replace(/^(\+380)(\d{2})(\d{3})/, "$1 $2 $3-");
    expect((await requestCode(spaced)).statusCode).toBe(204);
    expect(sms.last(phone)).toBeDefined();
  });

  test("invalid number is rejected", async () => {
    const res = await requestCode("123");
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_phone" });
  });

  test("wrong code is rejected; after 5 wrong attempts the right code fails too", async () => {
    const phone = newPhone();
    await requestCode(phone);
    const code = codeFrom(sms.last(phone));
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      const r = await verify(phone, wrong);
      expect(r.statusCode).toBe(400);
      expect(r.json()).toEqual({ error: "invalid_code" });
    }
    expect((await verify(phone, code)).statusCode).toBe(400);
  });

  test("expired code is rejected", async () => {
    const phone = newPhone();
    await requestCode(phone);
    await db.verificationCode.updateMany({
      where: { target: phone },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await verify(phone, codeFrom(sms.last(phone)))).statusCode).toBe(400);
  });

  test("code is stored hashed, never in plain text", async () => {
    const phone = newPhone();
    await requestCode(phone);
    const row = await db.verificationCode.findFirstOrThrow({ where: { target: phone } });
    expect(row.codeHash).not.toContain(codeFrom(sms.last(phone)));
    expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("second request within 60s is rate limited", async () => {
    const phone = newPhone();
    expect((await requestCode(phone)).statusCode).toBe(204);
    const res = await requestCode(phone);
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: "too_many_requests" });
  });

  test("GET /api/me requires a session", async () => {
    expect((await app.inject({ method: "GET", url: "/api/me" })).statusCode).toBe(401);
    const { cookie, phone } = await login(app, sms);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ phone, displayName: null, twoFactorEnabled: false });
  });

  test("session cookie is httpOnly and SameSite=Strict; db holds only its hash", async () => {
    const phone = newPhone();
    await requestCode(phone);
    const res = await verify(phone, codeFrom(sms.last(phone)));
    const c = res.cookies.find((x) => x.name === "sid")!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe("Strict");
    expect(await db.session.count({ where: { tokenHash: c.value } })).toBe(0);
  });

  test("profile sets display name; existing user logs in with isNew=false", async () => {
    const { cookie, phone } = await login(app, sms);
    const p = await app.inject({
      method: "POST", url: "/api/auth/profile", headers: { cookie }, payload: { displayName: "  Олена " },
    });
    expect(p.statusCode).toBe(200);
    expect(p.json()).toMatchObject({ displayName: "Олена" });
    await db.verificationCode.deleteMany({ where: { target: phone } }); // bypass 60s limit
    const again = await login(app, sms, phone);
    expect(again.body).toEqual({ status: "ok", isNew: false });
  });

  test("logout invalidates the session", async () => {
    const { cookie } = await login(app, sms);
    expect((await app.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie } })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/api/me", headers: { cookie } })).statusCode).toBe(401);
  });

  test("sidCookie helper sanity", () => {
    expect(() => sidCookie({ cookies: [] })).toThrow();
  });
});
