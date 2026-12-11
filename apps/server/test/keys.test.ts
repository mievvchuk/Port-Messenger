import { afterAll, describe, expect, test } from "vitest";
import { deviceKeys, login, loginDevice, makeApp } from "./helpers.ts";

const { app, sms } = await makeApp();
afterAll(() => app.close());

const b64 = (n: number) => Buffer.alloc(33, n).toString("base64");
const count = (cookie: string) =>
  app.inject({ method: "GET", url: "/api/keys/count", headers: { cookie } }).then((r) => r.json().count as number);
const bundle = (cookie: string, userId: string, deviceId = 1) =>
  app.inject({ method: "GET", url: `/api/keys/bundle/${userId}/${deviceId}`, headers: { cookie } });

describe("prekey bundles", () => {
  test("bundle hands out a one-time prekey and consumes it", async () => {
    const bob = await loginDevice(app, sms, undefined, [1, 2]);
    const alice = await loginDevice(app, sms);
    const res = await bundle(alice.cookie, bob.id);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ deviceId: 1, identityKey: bob.identityKey, signedPreKey: { keyId: 1 } });
    expect([1, 2]).toContain(body.preKey.keyId);
    expect(await count(bob.cookie)).toBe(1);
  });

  test("when prekeys run out the bundle has no preKey", async () => {
    const bob = await loginDevice(app, sms, undefined, []);
    const alice = await loginDevice(app, sms);
    const body = (await bundle(alice.cookie, bob.id)).json();
    expect(body.preKey).toBeUndefined();
    expect(body.signedPreKey.keyId).toBe(1);
  });

  test("uploading more prekeys increases the count", async () => {
    const bob = await loginDevice(app, sms, undefined, [1]);
    const r = await app.inject({
      method: "POST", url: "/api/keys/prekeys", headers: { cookie: bob.cookie },
      payload: { preKeys: [{ keyId: 5, publicKey: b64(5) }, { keyId: 6, publicKey: b64(6) }] },
    });
    expect(r.statusCode).toBe(204);
    expect(await count(bob.cookie)).toBe(3);
  });

  test("keys endpoints require a session", async () => {
    expect((await app.inject({ method: "PUT", url: "/api/keys", payload: deviceKeys([1]) })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/keys/bundle/x/1" })).statusCode).toBe(401);
  });

  test("bundle for a user without keys is 404", async () => {
    const a = await loginDevice(app, sms);
    const b = await login(app, sms);
    const bid = (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: b.cookie } })).json().id;
    expect((await bundle(a.cookie, bid)).statusCode).toBe(404);
  });
});

describe("user lookup", () => {
  test("finds a registered user by phone, 404 for unknown", async () => {
    const bob = await loginDevice(app, sms);
    const alice = await login(app, sms);
    const found = await app.inject({ method: "GET", url: `/api/users/lookup?phone=${encodeURIComponent(bob.phone)}`, headers: { cookie: alice.cookie } });
    expect(found.statusCode).toBe(200);
    expect(found.json()).toMatchObject({ id: bob.id, phone: bob.phone });
    const missing = await app.inject({ method: "GET", url: `/api/users/lookup?phone=${encodeURIComponent("+380671000000")}`, headers: { cookie: alice.cookie } });
    expect(missing.statusCode).toBe(404);
  });
});
