import { afterAll, describe, expect, test } from "vitest";
import { deviceKeys, loginDevice, makeApp, newPhone, publishList, signedList } from "./helpers.ts";
import { migrateLegacyDevices } from "../src/devices/migrate.ts";

const { app, db, sms } = await makeApp();
afterAll(() => app.close());

const get = (url: string, cookie: string) => app.inject({ method: "GET", url, headers: { cookie } });

/** Alice with two devices: device 1 active with list v1, device 2 waiting. */
async function twoDevices() {
  const phone = newPhone();
  const d1 = await loginDevice(app, sms, phone);
  expect((await publishList(app, d1.cookie, signedList(d1.id, 1, [d1]))).statusCode).toBe(204);
  const d2 = await loginDevice(app, sms, phone);
  return { d1, d2 };
}

describe("migration", () => {
  test("legacy accounts become device 1", async () => {
    const user = await db.user.create({ data: { phone: newPhone() } });
    await db.identityKey.create({
      data: { userId: user.id, registrationId: 7, identityKey: "aWs=", signedPreKeyId: 1, signedPreKey: "c3A=", signedPreKeySig: "c2ln" },
    });
    const session = await db.session.create({ data: { tokenHash: `legacy-${user.id}`, userId: user.id, expiresAt: new Date(Date.now() + 60_000) } });

    expect(await migrateLegacyDevices(db)).toBeGreaterThanOrEqual(1);
    expect(await migrateLegacyDevices(db)).toBe(0);

    const device = await db.device.findUnique({ where: { userId_deviceId: { userId: user.id, deviceId: 1 } } });
    expect(device).toMatchObject({ active: true, identityKey: "aWs=", registrationId: 7, signedPreKey: "c3A=" });
    expect((await db.session.findUnique({ where: { id: session.id } }))!.deviceId).toBe(1);
  });
});

describe("devices", () => {
  test("first device is active, second waits", async () => {
    const { d1, d2 } = await twoDevices();
    expect(d1).toMatchObject({ deviceId: 1, active: true });
    expect(d2).toMatchObject({ deviceId: 2, active: false });
    expect((await get("/api/devices/me", d2.cookie)).json()).toEqual({ deviceId: 2, active: false, otherActive: 1 });
    expect((await get("/api/devices/me", d1.cookie)).json()).toEqual({ deviceId: 1, active: true, otherActive: 0 });
  });

  test("re-uploading keys updates this device only", async () => {
    const { d1 } = await twoDevices();
    const again = await app.inject({ method: "PUT", url: "/api/keys", headers: { cookie: d1.cookie }, payload: { ...deviceKeys([7]), identityKey: d1.identityKey } });
    expect(again.json()).toEqual({ deviceId: 1, active: true });
    expect((await get("/api/keys/count", d1.cookie)).json().count).toBe(1);
  });

  test("a wiped browser that uploads a new identity becomes a new device", async () => {
    const d1 = await loginDevice(app, sms);
    const again = await app.inject({ method: "PUT", url: "/api/keys", headers: { cookie: d1.cookie }, payload: deviceKeys([7]) });
    expect(again.json()).toEqual({ deviceId: 2, active: true });
    expect((await get("/api/me", d1.cookie)).statusCode).toBe(200);
  });

  test("inactive device cannot fetch bundles or lists", async () => {
    const { d1, d2 } = await twoDevices();
    const r = await get(`/api/keys/bundle/${d1.id}/1`, d2.cookie);
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe("device_not_linked");
    expect((await get(`/api/devices/list/${d1.id}`, d2.cookie)).statusCode).toBe(403);
  });

  test("publishing a list activates listed devices", async () => {
    const { d1, d2 } = await twoDevices();
    expect((await publishList(app, d1.cookie, signedList(d1.id, 2, [d1, d2]))).statusCode).toBe(204);
    expect((await get("/api/devices/me", d2.cookie)).json()).toMatchObject({ active: true });
    const list = (await get(`/api/devices/list/${d1.id}`, d2.cookie)).json();
    expect(list.list.version).toBe(2);
    expect(list.list.devices.map((d: { deviceId: number }) => d.deviceId)).toEqual([1, 2]);
    const mine = (await get("/api/devices", d1.cookie)).json();
    expect(mine.map((d: { deviceId: number; active: boolean }) => [d.deviceId, d.active])).toEqual([[1, true], [2, true]]);
    expect(mine[1].identityKey).toBe(d2.identityKey);
  });

  test("a stale version is rejected", async () => {
    const { d1, d2 } = await twoDevices();
    expect((await publishList(app, d1.cookie, signedList(d1.id, 2, [d1, d2]))).statusCode).toBe(204);
    const r = await publishList(app, d1.cookie, signedList(d1.id, 2, [d1]));
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe("version_conflict");
  });

  test("a list with a wrong identity key is rejected", async () => {
    const { d1, d2 } = await twoDevices();
    const r = await publishList(app, d1.cookie, signedList(d1.id, 2, [d1, { ...d2, identityKey: d1.identityKey }]));
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("unknown_device");
  });

  test("only the session's own device may sign, for its own account", async () => {
    const { d1, d2 } = await twoDevices();
    expect((await publishList(app, d1.cookie, signedList(d1.id, 2, [d1, d2], 2))).statusCode).toBe(400);
    const eve = await loginDevice(app, sms);
    expect((await publishList(app, eve.cookie, signedList(d1.id, 2, [d1]))).statusCode).toBe(400);
  });

  test("removing a device deletes its prekeys, envelopes and sessions", async () => {
    const { d1, d2 } = await twoDevices();
    await publishList(app, d1.cookie, signedList(d1.id, 2, [d1, d2]));
    await db.envelope.create({ data: { senderId: d1.id, recipientId: d1.id, recipientDeviceId: 2, type: 1, body: "eA==" } });
    expect((await publishList(app, d1.cookie, signedList(d1.id, 3, [d1]))).statusCode).toBe(204);
    expect((await get("/api/me", d2.cookie)).statusCode).toBe(401);
    expect(await db.oneTimePreKey.count({ where: { userId: d1.id, deviceId: 2 } })).toBe(0);
    expect(await db.envelope.count({ where: { recipientId: d1.id, recipientDeviceId: 2 } })).toBe(0);
    expect((await get("/api/devices", d1.cookie)).json().map((d: { deviceId: number }) => d.deviceId)).toEqual([1]);
    // the id is never reused
    expect((await loginDevice(app, sms, d1.phone)).deviceId).toBe(3);
  });

  test("a sixth device is rejected", async () => {
    const phone = newPhone();
    const devs = [await loginDevice(app, sms, phone)];
    for (let i = 0; i < 5; i++) devs.push(await loginDevice(app, sms, phone));
    const r = await publishList(app, devs[0].cookie, signedList(devs[0].id, 1, devs));
    expect(r.statusCode).toBe(400);
  });

  test("a bundle per device consumes that device's prekey only", async () => {
    const { d1, d2 } = await twoDevices();
    await publishList(app, d1.cookie, signedList(d1.id, 2, [d1, d2]));
    const bob = await loginDevice(app, sms);
    const b = await get(`/api/keys/bundle/${d1.id}/2`, bob.cookie);
    expect(b.statusCode).toBe(200);
    expect(b.json()).toMatchObject({ deviceId: 2, identityKey: d2.identityKey, preKey: { keyId: 1 } });
    expect((await get("/api/keys/count", d1.cookie)).json().count).toBe(2);
    expect((await get("/api/keys/count", d2.cookie)).json().count).toBe(1);
    expect((await get(`/api/keys/bundle/${d1.id}/9`, bob.cookie)).statusCode).toBe(404);
  });
});
