import type { FastifyInstance } from "fastify";
import { ClientFrame, type BatchResult, type ServerFrame } from "@port/shared";
import type { AppDeps } from "../app.ts";
import { loadSession, type SessionInfo } from "../auth/sessions.ts";
import type { Envelope } from "../generated/prisma/client.ts";

const SEND_WINDOW_MS = 10_000;
/** Frames (single sends or batches) per sender per window. */
const SEND_MAX_PER_WINDOW = 30;
/** Envelopes per sending device per window (a group of 49 people with 5 devices each is 245 envelopes). */
const ENVELOPES_MAX_PER_WINDOW = 1000;
const MAX_PENDING_PER_RECIPIENT = 1000;
const ENVELOPE_TTL_MS = 30 * 24 * 3_600_000;

const toFrame = (e: Envelope): ServerFrame => ({
  t: "msg", id: e.id, from: e.senderId, fromDevice: e.senderDeviceId, type: e.type, body: e.body, createdAt: e.createdAt.toISOString(),
});

/**
 * Relays opaque encrypted envelopes. The server never sees plaintext:
 * it stores ciphertext until the recipient acknowledges it, then deletes it.
 */
export async function relayRoutes(app: FastifyInstance, { db, allowedOrigins }: AppDeps) {
  const hub = app.hub;
  /** Per sender: timestamps of frames and of envelopes within the window. */
  const sendLog = new Map<string, { frames: number[]; envelopes: number[] }>();

  function allowSend(userId: string, envelopes: number): boolean {
    const now = Date.now();
    const prev = sendLog.get(userId) ?? { frames: [], envelopes: [] };
    const log = {
      frames: prev.frames.filter((t) => now - t < SEND_WINDOW_MS),
      envelopes: prev.envelopes.filter((t) => now - t < SEND_WINDOW_MS),
    };
    sendLog.set(userId, log);
    if (log.frames.length >= SEND_MAX_PER_WINDOW || log.envelopes.length + envelopes > ENVELOPES_MAX_PER_WINDOW) return false;
    log.frames.push(now);
    for (let i = 0; i < envelopes; i++) log.envelopes.push(now);
    return true;
  }

  type Sender = { userId: string; deviceId: number };

  /** Active device ids of an account. */
  async function activeDevices(userId: string): Promise<number[]> {
    const rows = await db.device.findMany({ where: { userId, active: true, removedAt: null }, select: { deviceId: true } });
    return rows.map((r) => r.deviceId);
  }

  /** Stores one envelope for one device and pushes it there; returns its id or an error code. */
  async function deliver(from: Sender, to: string, device: number, type: number, body: string): Promise<{ id?: string; error?: string }> {
    if ((await db.envelope.count({ where: { recipientId: to, recipientDeviceId: device } })) >= MAX_PENDING_PER_RECIPIENT) return { error: "recipient_full" };
    const env = await db.envelope.create({
      data: { senderId: from.userId, senderDeviceId: from.deviceId, recipientId: to, recipientDeviceId: device, type, body },
    });
    hub.pushDevice(to, device, toFrame(env));
    return { id: env.id };
  }

  /**
   * Delivers a batch. For every recipient account the batch must name exactly its active devices
   * (minus the sending device for my own account); otherwise that account's items are refused with
   * `stale_devices` so the sender refetches the signed device list and encrypts for the real set.
   */
  async function deliverBatch(from: Sender, items: { to: string; device: number; type: number; body: string }[]): Promise<BatchResult[]> {
    const verdict = new Map<string, string | null>();
    for (const to of new Set(items.map((i) => i.to))) {
      const devices = (await activeDevices(to)).filter((d) => !(to === from.userId && d === from.deviceId));
      const named = new Set(items.filter((i) => i.to === to).map((i) => i.device));
      if (devices.length === 0) verdict.set(to, "unknown_recipient");
      else verdict.set(to, devices.length === named.size && devices.every((d) => named.has(d)) ? null : "stale_devices");
    }
    const results: BatchResult[] = [];
    for (const item of items) {
      const error = verdict.get(item.to);
      if (error) results.push({ to: item.to, device: item.device, error });
      else results.push({ to: item.to, device: item.device, ...(await deliver(from, item.to, item.device, item.type, item.body)) });
    }
    return results;
  }

  async function stillValid(s: SessionInfo): Promise<boolean> {
    const row = await db.session.findUnique({ where: { id: s.sessionId } });
    if (!row || row.twoFactorPending || row.expiresAt.getTime() < Date.now() || row.deviceId === null) return false;
    return (await db.device.count({ where: { userId: row.userId, deviceId: row.deviceId, active: true, removedAt: null } })) === 1;
  }

  app.get("/ws", { websocket: true }, (socket, req) => {
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.includes(origin)) {
      socket.close(4403, "forbidden_origin");
      return;
    }
    const reply = (f: ServerFrame) => socket.send(JSON.stringify(f));

    // Authenticate asynchronously, but attach the message handler synchronously
    // so frames sent right after "open" are queued behind auth instead of dropped.
    const ready: Promise<SessionInfo | null> = (async () => {
      const s = await loadSession(db, req);
      if (!s || s.twoFactorPending) {
        socket.close(4401, "unauthorized");
        return null;
      }
      if (!(await stillValid(s))) {
        socket.close(4409, "device_not_linked");
        return null;
      }
      const deviceId = s.deviceId!;
      hub.add(s.user.id, deviceId, s.sessionId, socket);
      await db.device.updateMany({ where: { userId: s.user.id, deviceId }, data: { lastSeenAt: new Date() } });
      await db.envelope.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - ENVELOPE_TTL_MS) } } });
      const pending = await db.envelope.findMany({ where: { recipientId: s.user.id, recipientDeviceId: deviceId }, orderBy: { createdAt: "asc" } });
      for (const e of pending) reply(toFrame(e));
      reply({ t: "ready" });
      return s;
    })().catch((err) => {
      app.log.error(err);
      socket.close(1011, "internal");
      return null;
    });

    socket.on("message", async (raw) => {
      const session = await ready;
      if (!session) return;
      let frame: ClientFrame;
      try {
        frame = ClientFrame.parse(JSON.parse(String(raw)));
      } catch {
        return reply({ t: "error", error: "bad_frame" });
      }
      try {
        if (!(await stillValid(session))) return socket.close(4401, "session_ended");
        const me: Sender = { userId: session.user.id, deviceId: session.deviceId! };
        const limitKey = `${me.userId}.${me.deviceId}`;
        if (frame.t === "ack") {
          await db.envelope.deleteMany({ where: { id: frame.id, recipientId: me.userId, recipientDeviceId: me.deviceId } });
          return;
        }
        if (frame.t === "send_batch") {
          if (!allowSend(limitKey, frame.items.length)) return reply({ t: "error", clientId: frame.clientId, error: "rate_limited" });
          return reply({ t: "sent_batch", clientId: frame.clientId, results: await deliverBatch(me, frame.items) });
        }
        // Single send to one specific device: session resets and history for a device I just linked.
        if (!allowSend(limitKey, 1)) return reply({ t: "error", clientId: frame.clientId, error: "rate_limited" });
        if (!(await activeDevices(frame.to)).includes(frame.device)) return reply({ t: "error", clientId: frame.clientId, error: "unknown_recipient" });
        const r = await deliver(me, frame.to, frame.device, frame.type, frame.body);
        if (r.error) return reply({ t: "error", clientId: frame.clientId, error: r.error });
        reply({ t: "sent", clientId: frame.clientId, id: r.id! });
      } catch (err) {
        app.log.error(err);
        reply({ t: "error", clientId: frame.t === "ack" ? undefined : frame.clientId, error: "internal" });
      }
    });
  });
}
