import type { Db } from "../db.ts";

/**
 * Accounts from v0.2.0 had one identity per user (IdentityKey). Each becomes device 1,
 * and its existing sessions are bound to that device. Safe to run on every start.
 */
export async function migrateLegacyDevices(db: Db): Promise<number> {
  const legacy = await db.identityKey.findMany();
  let migrated = 0;
  for (const ik of legacy) {
    const exists = await db.device.findFirst({ where: { userId: ik.userId }, select: { id: true } });
    if (exists) continue;
    await db.$transaction([
      db.device.create({
        data: {
          userId: ik.userId, deviceId: 1, name: "Перший пристрій", active: true,
          registrationId: ik.registrationId, identityKey: ik.identityKey,
          signedPreKeyId: ik.signedPreKeyId, signedPreKey: ik.signedPreKey, signedPreKeySig: ik.signedPreKeySig,
        },
      }),
      db.session.updateMany({ where: { userId: ik.userId, deviceId: null }, data: { deviceId: 1 } }),
    ]);
    migrated += 1;
  }
  return migrated;
}
