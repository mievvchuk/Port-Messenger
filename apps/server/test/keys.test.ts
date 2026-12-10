import { afterAll, describe, expect, test } from "vitest";
import { login, makeApp } from "./helpers.ts";

const { app, sms } = await makeApp();
afterAll(() => app.close());

const b64 = (n: number) => Buffer.alloc(33, n).toString("base64");
const keysPayload = (preKeyIds: number[]) => ({
  registrationId: 1234,
  identityKey: b64(1),
  signedPreKey: { keyId: 1, publicKey: b64(2), signature: Buffer.alloc(64, 3).toString("base64") },
  preKeys: preKeyIds.map((keyId) => ({ keyId, publicKey: b64(10 + keyId) })),
});

async function userWithKeys(preKeyIds: number[]) {
  const u = await login(app, sms);
  const put = await app.inject({ method: "PUT", url: "/api/keys", headers: { cookie: u.cookie }, payload: keysPayload(preKeyIds) });
  expect(put.statusCode).toBe(204);
  const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie: u.cookie } });
  return { ...u, id: me.json().id as string };
}

const count = (cookie: string) =>
  app.inject({ method: "GET", url: "/api/keys/count", headers: { cookie } }).then((r) => r.json().count as number);

describe("prekey bundles", () => {
  test("bundle hands out a one-time prekey and consumes it", async () => {
    const bob = await userWithKeys([1, 2]);
    const alice = await login(app, sms);
    const res = await app.inject({ method: "GET", url: `/api/keys/bundle/${bob.id}`, headers: { cookie: alice.cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ registrationId: 1234, identityKey: b64(1), signedPreKey: { keyId: 1 } });
    expect([1, 2]).toContain(body.preKey.keyId);
    expect(await count(bob.cookie)).toBe(1);
  });

  test("when prekeys run out the bundle has no preKey", async () => {
    const bob = await userWithKeys([]);
    const alice = await login(app, sms);
    const body = (await app.inject({ method: "GET", url: `/api/keys/bundle/${bob.id}`, headers: { cookie: alice.cookie } })).json();
    expect(body.preKey).toBeUndefined();
    expect(body.signedPreKey.keyId).toBe(1);
  });

  test("uploading more prekeys increases the count", async () => {
    const bob = await userWithKeys([1]);
    const r = await app.inject({
      method: "POST", url: "/api/keys/prekeys", headers: { cookie: bob.cookie },
      payload: { preKeys: [{ keyId: 5, publicKey: b64(5) }, { keyId: 6, publicKey: b64(6) }] },
    });
    expect(r.statusCode).toBe(204);
    expect(await count(bob.cookie)).toBe(3);
  });

  test("re-uploading keys replaces identity and old prekeys", async () => {
    const bob = await userWithKeys([1, 2, 3]);
    await app.inject({ method: "PUT", url: "/api/keys", headers: { cookie: bob.cookie }, payload: { ...keysPayload([9]), identityKey: b64(7) } });
    expect(await count(bob.cookie)).toBe(1);
    const alice = await login(app, sms);
    const body = (await app.inject({ method: "GET", url: `/api/keys/bundle/${bob.id}`, headers: { cookie: alice.cookie } })).json();
    expect(body.identityKey).toBe(b64(7));
    expect(body.preKey.keyId).toBe(9);
  });

  test("keys endpoints require a session", async () => {
    expect((await app.inject({ method: "PUT", url: "/api/keys", payload: keysPayload([1]) })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/keys/bundle/x" })).statusCode).toBe(401);
  });

  test("bundle for a user without keys is 404", async () => {
    const a = await login(app, sms);
    const b = await login(app, sms);
    const bid = (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: b.cookie } })).json().id;
    expect((await app.inject({ method: "GET", url: `/api/keys/bundle/${bid}`, headers: { cookie: a.cookie } })).statusCode).toBe(404);
  });
});

describe("user lookup", () => {
  test("finds a registered user by phone, 404 for unknown", async () => {
    const bob = await userWithKeys([1]);
    const alice = await login(app, sms);
    const found = await app.inject({ method: "GET", url: `/api/users/lookup?phone=${encodeURIComponent(bob.phone)}`, headers: { cookie: alice.cookie } });
    expect(found.statusCode).toBe(200);
    expect(found.json()).toMatchObject({ id: bob.id, phone: bob.phone });
    const missing = await app.inject({ method: "GET", url: `/api/users/lookup?phone=${encodeURIComponent("+380671000000")}`, headers: { cookie: alice.cookie } });
    expect(missing.statusCode).toBe(404);
  });
});
