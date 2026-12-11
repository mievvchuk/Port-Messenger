import type { FastifyInstance } from "fastify";
import { KeysUpload, PreKeysUpload, type DeviceBundle, type KeysUploadResponse } from "@port/shared";
import type { AppDeps } from "../app.ts";
import { HttpError, bySession, parse } from "../http.ts";
import { requireAuth, requireDevice } from "../auth/sessions.ts";
import { removeDevices } from "../devices/remove.ts";
import { randomBytes } from "node:crypto";
import { sha256 } from "../auth/codes.ts";

export async function keyRoutes(app: FastifyInstance, { db }: AppDeps) {
  const auth = requireAuth(db);
  const linked = requireDevice(db);

  /**
   * Registers this browser as a device of the account (first upload) or refreshes its keys.
   * A device is active straight away only if the account has no other active device;
   * otherwise it waits until an existing device vouches for it in a signed device list.
   */
  app.put("/api/keys", { preHandler: auth }, async (req): Promise<KeysUploadResponse> => {
    const k = parse(KeysUpload, req.body);
    const { user: { id: userId }, sessionId } = req.session!;
    let deviceId = req.session!.deviceId;
    const keys = {
      name: k.name,
      registrationId: k.registrationId,
      identityKey: k.identityKey,
      signedPreKeyId: k.signedPreKey.keyId,
      signedPreKey: k.signedPreKey.publicKey,
      signedPreKeySig: k.signedPreKey.signature,
    };

    if (deviceId === null && k.device) {
      // Re-login in a browser that already is a device: rebind only with that device's secret.
      const d = await db.device.findUnique({ where: { userId_deviceId: { userId, deviceId: k.device.deviceId } } });
      if (!d || d.removedAt || !d.secretHash || d.secretHash !== sha256(k.device.secret) || d.identityKey !== k.identityKey) {
        throw new HttpError(400, "bad_device_secret");
      }
      deviceId = d.deviceId;
      await db.session.update({ where: { id: sessionId }, data: { deviceId } });
    }

    let secret: string | undefined;
    const current = deviceId === null ? null : await db.device.findUnique({ where: { userId_deviceId: { userId, deviceId } } });
    if (current && !current.removedAt && current.identityKey !== k.identityKey) {
      // Same browser session, fresh identity (local storage was wiped): that is a new device.
      await db.session.update({ where: { id: sessionId }, data: { deviceId: null } });
      await removeDevices(app, db, userId, [current.deviceId]);
    }
    if (!current || current.removedAt || current.identityKey !== k.identityKey) {
      const otherActive = await db.device.count({ where: { userId, active: true, removedAt: null } });
      const top = await db.device.aggregate({ where: { userId }, _max: { deviceId: true } });
      deviceId = (top._max.deviceId ?? 0) + 1;
      secret = randomBytes(32).toString("base64");
      await db.device.create({ data: { userId, deviceId, ...keys, secretHash: sha256(secret), active: otherActive === 0 } });
      await db.session.update({ where: { id: sessionId }, data: { deviceId } });
    } else {
      await db.device.update({ where: { id: current.id }, data: keys });
    }

    await db.$transaction([
      db.oneTimePreKey.deleteMany({ where: { userId, deviceId: deviceId! } }),
      db.oneTimePreKey.createMany({ data: k.preKeys.map((p) => ({ userId, deviceId: deviceId!, keyId: p.keyId, publicKey: p.publicKey })) }),
    ]);
    const device = await db.device.findUniqueOrThrow({ where: { userId_deviceId: { userId, deviceId: deviceId! } } });
    return { deviceId: device.deviceId, active: device.active, ...(secret ? { secret } : {}) };
  });

  const myDevice = (req: { session?: { user: { id: string }; deviceId: number | null } }) => {
    const deviceId = req.session!.deviceId;
    if (deviceId === null) throw new HttpError(400, "no_device");
    return { userId: req.session!.user.id, deviceId };
  };

  app.post("/api/keys/prekeys", { preHandler: auth }, async (req, reply) => {
    const { preKeys } = parse(PreKeysUpload, req.body);
    const { userId, deviceId } = myDevice(req);
    if ((await db.oneTimePreKey.count({ where: { userId, deviceId } })) + preKeys.length > 500) throw new HttpError(400, "too_many_prekeys");
    for (const p of preKeys) {
      await db.oneTimePreKey.upsert({
        where: { userId_deviceId_keyId: { userId, deviceId, keyId: p.keyId } },
        update: { publicKey: p.publicKey },
        create: { userId, deviceId, keyId: p.keyId, publicKey: p.publicKey },
      });
    }
    return reply.code(204).send();
  });

  app.get("/api/keys/count", { preHandler: auth }, async (req) => {
    const { userId, deviceId } = myDevice(req);
    return { count: await db.oneTimePreKey.count({ where: { userId, deviceId } }) };
  });

  /** Returns one active device's public bundle and atomically consumes one of its one-time prekeys. */
  app.get<{ Params: { userId: string; deviceId: string } }>("/api/keys/bundle/:userId/:deviceId", {
    preHandler: linked,
    config: { rateLimit: { max: 120, timeWindow: "1 minute", keyGenerator: bySession } },
  }, async (req): Promise<DeviceBundle> => {
    const userId = req.params.userId;
    const deviceId = Number(req.params.deviceId);
    if (!Number.isInteger(deviceId)) throw new HttpError(404, "not_found");
    const d = await db.device.findUnique({ where: { userId_deviceId: { userId, deviceId } } });
    if (!d || !d.active || d.removedAt) throw new HttpError(404, "not_found");

    const preKey = await db.$transaction(async (tx) => {
      const pk = await tx.oneTimePreKey.findFirst({ where: { userId, deviceId }, orderBy: { keyId: "asc" } });
      if (pk) await tx.oneTimePreKey.delete({ where: { id: pk.id } });
      return pk;
    });
    return {
      deviceId,
      registrationId: d.registrationId,
      identityKey: d.identityKey,
      signedPreKey: { keyId: d.signedPreKeyId, publicKey: d.signedPreKey, signature: d.signedPreKeySig },
      ...(preKey ? { preKey: { keyId: preKey.keyId, publicKey: preKey.publicKey } } : {}),
    };
  });
}
