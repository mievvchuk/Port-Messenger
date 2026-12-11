import type { FastifyInstance } from "fastify";
import { SignedDeviceList, type DeviceInfo, type DeviceMe } from "@port/shared";
import type { AppDeps } from "../app.ts";
import { HttpError, badRequest, parse } from "../http.ts";
import { requireAuth, requireDevice } from "../auth/sessions.ts";
import { removeDevices } from "./remove.ts";
import { linkRoutes } from "./link.ts";
import { randomBytes } from "node:crypto";
import { sha256 } from "../auth/codes.ts";

export async function deviceRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db } = deps;
  await linkRoutes(app, deps);
  const auth = requireAuth(db);
  const linked = requireDevice(db);

  app.get("/api/devices/me", { preHandler: auth }, async (req): Promise<DeviceMe> => {
    const { user, deviceId } = req.session!;
    const mine = deviceId === null ? null : await db.device.findUnique({ where: { userId_deviceId: { userId: user.id, deviceId } } });
    const active = !!mine && mine.active && !mine.removedAt;
    const otherActive = await db.device.count({ where: { userId: user.id, active: true, removedAt: null, ...(deviceId === null ? {} : { deviceId: { not: deviceId } }) } });
    return { deviceId: mine && !mine.removedAt ? mine.deviceId : null, active, otherActive };
  });

  /** Gives a device migrated from v0.2.0 (which never got a secret) its secret, exactly once. */
  app.post("/api/devices/secret", { preHandler: linked }, async (req) => {
    const { user, deviceId } = req.session!;
    const secret = randomBytes(32).toString("base64");
    const { count } = await db.device.updateMany({ where: { userId: user.id, deviceId: deviceId!, secretHash: "" }, data: { secretHash: sha256(secret) } });
    if (count !== 1) throw new HttpError(409, "has_secret");
    return { secret };
  });

  app.get("/api/devices", { preHandler: linked }, async (req): Promise<DeviceInfo[]> => {
    const rows = await db.device.findMany({ where: { userId: req.session!.user.id, removedAt: null }, orderBy: { deviceId: "asc" } });
    return rows.map((d) => ({
      deviceId: d.deviceId, name: d.name, identityKey: d.identityKey, active: d.active,
      createdAt: d.createdAt.toISOString(), lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
    }));
  });

  app.get<{ Params: { userId: string } }>("/api/devices/list/:userId", { preHandler: linked }, async (req) => {
    const row = await db.deviceList.findUnique({ where: { userId: req.params.userId } });
    return row ? (JSON.parse(row.signed) as SignedDeviceList) : null;
  });

  /**
   * Publishes a new signed device list. The server cannot check the signature (it never holds keys);
   * it only enforces that the list describes real devices of the caller and that versions move one step at a time.
   */
  app.put("/api/devices/list", { preHandler: linked }, async (req, reply) => {
    const signed = parse(SignedDeviceList, req.body);
    const { user: { id: userId }, deviceId } = req.session!;
    const { list } = signed;
    if (list.userId !== userId || signed.signerDeviceId !== deviceId || !list.devices.some((d) => d.deviceId === deviceId)) {
      throw badRequest("bad_list");
    }
    const known = await db.device.findMany({ where: { userId, removedAt: null } });
    for (const d of list.devices) {
      if (!known.some((k) => k.deviceId === d.deviceId && k.identityKey === d.identityKey)) throw badRequest("unknown_device");
    }

    const current = await db.deviceList.findUnique({ where: { userId } });
    if (list.version !== (current?.version ?? 0) + 1) throw new HttpError(409, "version_conflict");
    const data = { version: list.version, signed: JSON.stringify(signed) };
    try {
      if (current) {
        const { count } = await db.deviceList.updateMany({ where: { userId, version: current.version }, data });
        if (count !== 1) throw new HttpError(409, "version_conflict");
      } else {
        await db.deviceList.create({ data: { userId, ...data } });
      }
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(409, "version_conflict"); // a concurrent first list won the unique key
    }

    const listed = list.devices.map((d) => d.deviceId);
    await db.device.updateMany({ where: { userId, deviceId: { in: listed }, removedAt: null }, data: { active: true } });
    const dropped = known.filter((k) => k.active && !listed.includes(k.deviceId)).map((k) => k.deviceId);
    await removeDevices(app, db, userId, dropped);
    app.hub.pushUser(userId, { t: "devices_changed" });
    return reply.code(204).send();
  });
}
