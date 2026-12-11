import type { FastifyInstance, FastifyRequest } from "fastify";
import { LinkNonceBody, LinkRequestBody, LinkRevealBody, type LinkStatus } from "@port/shared";
import type { AppDeps } from "../app.ts";
import { HttpError, badRequest, parse, tooMany } from "../http.ts";
import { requireAuth, requireDevice } from "../auth/sessions.ts";
import { removeDevices } from "./remove.ts";

const LINK_TTL_MS = 10 * 60_000;
const RESETS_PER_HOUR = 3;

/**
 * Relays the linking handshake between a waiting device and the account's active devices.
 * The server only carries the commitment, the nonces and the revealed key; the 6-digit code
 * is computed and compared on the devices, and only an active device's signed list links the new one.
 */
export async function linkRoutes(app: FastifyInstance, { db }: AppDeps) {
  const auth = requireAuth(db);
  const linked = requireDevice(db);
  const resets = new Map<string, number[]>();

  /** The caller's own device, which must exist and still be waiting. */
  async function waitingDevice(req: FastifyRequest) {
    const { user, deviceId } = req.session!;
    const d = deviceId === null ? null : await db.device.findUnique({ where: { userId_deviceId: { userId: user.id, deviceId } } });
    if (!d || d.removedAt || d.active) throw badRequest("not_waiting");
    return d;
  }

  async function requestOf(id: string, userId: string) {
    const r = await db.linkRequest.findUnique({ where: { id } });
    if (!r || r.userId !== userId) throw new HttpError(404, "not_found");
    return r;
  }

  const live = (r: { expiresAt: Date }) => r.expiresAt.getTime() > Date.now();

  app.post("/api/devices/link", { preHandler: auth }, async (req) => {
    const { commitment } = parse(LinkRequestBody, req.body);
    const d = await waitingDevice(req);
    await db.linkRequest.deleteMany({ where: { userId: d.userId, deviceId: d.deviceId } });
    const r = await db.linkRequest.create({
      data: { userId: d.userId, deviceId: d.deviceId, commitment, expiresAt: new Date(Date.now() + LINK_TTL_MS) },
    });
    app.hub.pushUser(d.userId, { t: "link_request", id: r.id, deviceId: d.deviceId, name: d.name, commitment });
    return { id: r.id };
  });

  app.get<{ Params: { id: string } }>("/api/devices/link/:id", { preHandler: auth }, async (req): Promise<LinkStatus> => {
    const { user, deviceId } = req.session!;
    const r = await requestOf(req.params.id, user.id);
    if (r.deviceId !== deviceId) throw new HttpError(404, "not_found");
    const device = await db.device.findUnique({ where: { userId_deviceId: { userId: user.id, deviceId: r.deviceId } } });
    if (device?.active && !device.removedAt) return { id: r.id, state: "done" };
    if (r.state === "rejected") return { id: r.id, state: "rejected" };
    if (!live(r)) return { id: r.id, state: "expired" };
    return { id: r.id, state: r.state as LinkStatus["state"], ...(r.nonceO ? { nonceO: r.nonceO } : {}) };
  });

  app.post<{ Params: { id: string } }>("/api/devices/link/:id/nonce", { preHandler: linked }, async (req, reply) => {
    const { nonceO } = parse(LinkNonceBody, req.body);
    const r = await requestOf(req.params.id, req.session!.user.id);
    if (!live(r) || r.state !== "waiting") throw badRequest("bad_state");
    await db.linkRequest.update({ where: { id: r.id }, data: { nonceO, state: "nonce" } });
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>("/api/devices/link/:id/reveal", { preHandler: auth }, async (req, reply) => {
    const body = parse(LinkRevealBody, req.body);
    const d = await waitingDevice(req);
    const r = await requestOf(req.params.id, d.userId);
    if (r.deviceId !== d.deviceId) throw new HttpError(404, "not_found");
    if (!live(r) || r.state !== "nonce") throw badRequest("bad_state");
    await db.linkRequest.update({ where: { id: r.id }, data: { identityKey: body.identityKey, nonceN: body.nonceN, state: "revealed" } });
    app.hub.pushUser(d.userId, { t: "link_reveal", id: r.id, identityKey: body.identityKey, nonceN: body.nonceN });
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>("/api/devices/link/:id/reject", { preHandler: linked }, async (req, reply) => {
    const r = await requestOf(req.params.id, req.session!.user.id);
    await db.linkRequest.update({ where: { id: r.id }, data: { state: "rejected" } });
    return reply.code(204).send();
  });

  /**
   * "No access to my other devices": signs out and removes every other device and makes this one
   * the only device. The signed list is dropped; this device publishes a fresh version 1, and
   * contacts see that its keys changed. Requires a full session, i.e. SMS code plus 2FA password if enabled.
   */
  app.post("/api/devices/reset", { preHandler: auth }, async (req, reply) => {
    const d = await waitingDevice(req);
    const now = Date.now();
    const recent = (resets.get(d.userId) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= RESETS_PER_HOUR) throw tooMany();
    resets.set(d.userId, [...recent, now]);

    const others = await db.device.findMany({ where: { userId: d.userId, removedAt: null, deviceId: { not: d.deviceId } }, select: { deviceId: true } });
    await removeDevices(app, db, d.userId, others.map((o) => o.deviceId));
    await db.$transaction([
      db.device.update({ where: { id: d.id }, data: { active: true } }),
      db.deviceList.deleteMany({ where: { userId: d.userId } }),
      db.linkRequest.deleteMany({ where: { userId: d.userId } }),
    ]);
    return reply.code(204).send();
  });
}
