import type { FastifyInstance } from "fastify";
import type { Db } from "../db.ts";

/** Takes devices out of service: their sessions, prekeys and pending envelopes go, the row stays (ids are never reused). */
export async function removeDevices(app: FastifyInstance, db: Db, userId: string, deviceIds: number[]) {
  if (deviceIds.length === 0) return;
  const where = { userId, deviceId: { in: deviceIds } };
  const sessions = await db.session.findMany({ where, select: { id: true } });
  await db.$transaction([
    db.device.updateMany({ where, data: { active: false, removedAt: new Date() } }),
    db.session.deleteMany({ where }),
    db.oneTimePreKey.deleteMany({ where }),
    db.envelope.deleteMany({ where: { recipientId: userId, recipientDeviceId: { in: deviceIds } } }),
  ]);
  app.hub.closeSessions(sessions.map((s) => s.id));
}
