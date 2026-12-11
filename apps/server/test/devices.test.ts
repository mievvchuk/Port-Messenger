import { afterAll, describe, expect, test } from "vitest";
import { makeApp, newPhone } from "./helpers.ts";
import { migrateLegacyDevices } from "../src/devices/migrate.ts";

const { app, db } = await makeApp();
afterAll(() => app.close());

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
