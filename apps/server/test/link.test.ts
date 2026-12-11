import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { loginDevice, makeApp, newPhone, publishList, signedList } from "./helpers.ts";
import { connect } from "./ws.ts";

const { app, db, sms } = await makeApp({ authRateLimit: 1000 });
let base = "";
beforeAll(async () => {
  base = (await app.listen({ port: 0, host: "127.0.0.1" })).replace("http", "ws");
});
afterAll(() => app.close());

const b64 = (n: number) => Buffer.alloc(32, n).toString("base64");
const post = (url: string, cookie: string, payload?: object) => app.inject({ method: "POST", url, headers: { cookie }, payload });
const status = (id: string, cookie: string) => app.inject({ method: "GET", url: `/api/devices/link/${id}`, headers: { cookie } });

async function pair() {
  const phone = newPhone();
  const old = await loginDevice(app, sms, phone);
  await publishList(app, old.cookie, signedList(old.id, 1, [old]));
  await db.verificationCode.deleteMany({ where: { target: phone } });
  const fresh = await loginDevice(app, sms, phone);
  return { old, fresh };
}

describe("device linking", () => {
  test("full link handshake", async () => {
    const { old, fresh } = await pair();
    const ws = connect(base, old.cookie);
    await ws.open;
    expect((await ws.next()).t).toBe("ready");

    const req = await post("/api/devices/link", fresh.cookie, { commitment: b64(1) });
    expect(req.statusCode).toBe(200);
    const { id } = req.json();
    expect(await ws.next()).toMatchObject({ t: "link_request", id, deviceId: fresh.deviceId, name: "Тестовий браузер", commitment: b64(1) });
    expect((await status(id, fresh.cookie)).json()).toEqual({ id, state: "waiting" });

    expect((await post(`/api/devices/link/${id}/nonce`, old.cookie, { nonceO: b64(2) })).statusCode).toBe(204);
    expect((await status(id, fresh.cookie)).json()).toEqual({ id, state: "nonce", nonceO: b64(2) });

    expect((await post(`/api/devices/link/${id}/reveal`, fresh.cookie, { identityKey: fresh.identityKey, nonceN: b64(3) })).statusCode).toBe(204);
    expect(await ws.next()).toMatchObject({ t: "link_reveal", id, identityKey: fresh.identityKey, nonceN: b64(3) });

    expect((await publishList(app, old.cookie, signedList(old.id, 2, [old, fresh]))).statusCode).toBe(204);
    expect((await status(id, fresh.cookie)).json()).toMatchObject({ id, state: "done" });
    ws.ws.close();
  });

  test("reveal before nonce is rejected", async () => {
    const { fresh } = await pair();
    const { id } = (await post("/api/devices/link", fresh.cookie, { commitment: b64(1) })).json();
    const r = await post(`/api/devices/link/${id}/reveal`, fresh.cookie, { identityKey: fresh.identityKey, nonceN: b64(3) });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("bad_state");
  });

  test("an active device cannot open a link request", async () => {
    const { old } = await pair();
    expect((await post("/api/devices/link", old.cookie, { commitment: b64(1) })).statusCode).toBe(400);
  });

  test("another account cannot answer or read the request", async () => {
    const { fresh } = await pair();
    const { id } = (await post("/api/devices/link", fresh.cookie, { commitment: b64(1) })).json();
    const eve = await loginDevice(app, sms);
    expect((await post(`/api/devices/link/${id}/nonce`, eve.cookie, { nonceO: b64(2) })).statusCode).toBe(404);
    expect((await status(id, eve.cookie)).statusCode).toBe(404);
  });

  test("a rejected request reports rejected", async () => {
    const { old, fresh } = await pair();
    const { id } = (await post("/api/devices/link", fresh.cookie, { commitment: b64(1) })).json();
    expect((await post(`/api/devices/link/${id}/reject`, old.cookie)).statusCode).toBe(204);
    expect((await status(id, fresh.cookie)).json().state).toBe("rejected");
  });

  test("an expired request reports expired", async () => {
    const { fresh } = await pair();
    const { id } = (await post("/api/devices/link", fresh.cookie, { commitment: b64(1) })).json();
    await db.linkRequest.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await status(id, fresh.cookie)).json().state).toBe("expired");
  });

  test("reset removes the other devices and activates this one", async () => {
    const { old, fresh } = await pair();
    const r = await post("/api/devices/reset", fresh.cookie);
    expect(r.statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/api/me", headers: { cookie: old.cookie } })).statusCode).toBe(401);
    const me = (await app.inject({ method: "GET", url: "/api/devices/me", headers: { cookie: fresh.cookie } })).json();
    expect(me).toEqual({ deviceId: fresh.deviceId, active: true, otherActive: 0 });
    expect(await db.deviceList.findUnique({ where: { userId: fresh.id } })).toBeNull();
    // the new device starts a fresh list at version 1
    expect((await publishList(app, fresh.cookie, signedList(fresh.id, 1, [fresh]))).statusCode).toBe(204);
  });
});
