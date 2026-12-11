import type { FastifyInstance } from "fastify";
import { ClientFrame, type ServerFrame } from "@port/shared";
import type { AppDeps } from "../app.ts";
import { loadSession, type SessionInfo } from "../auth/sessions.ts";
import type { Envelope } from "../generated/prisma/client.ts";

const SEND_WINDOW_MS = 10_000;
/** Frames (single sends or batches) per sender per window. */
const SEND_MAX_PER_WINDOW = 30;
/** Envelopes per sender per window (a group message to 49 people = 49 envelopes). */
const ENVELOPES_MAX_PER_WINDOW = 300;
const MAX_PENDING_PER_RECIPIENT = 1000;
const ENVELOPE_TTL_MS = 30 * 24 * 3_600_000;

const toFrame = (e: Envelope): ServerFrame => ({
  t: "msg", id: e.id, from: e.senderId, type: e.type, body: e.body, createdAt: e.createdAt.toISOString(),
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

  /** Stores one envelope and pushes it to the recipient; returns its id or an error code. */
  async function deliver(from: string, to: string, type: number, body: string): Promise<{ id?: string; error?: string }> {
    const recipient = await db.user.findUnique({ where: { id: to }, select: { id: true } });
    if (!recipient) return { error: "unknown_recipient" };
    if ((await db.envelope.count({ where: { recipientId: to } })) >= MAX_PENDING_PER_RECIPIENT) return { error: "recipient_full" };
    const env = await db.envelope.create({ data: { senderId: from, recipientId: to, type, body } });
    hub.pushUser(to, toFrame(env));
    return { id: env.id };
  }

  async function stillValid(s: SessionInfo): Promise<boolean> {
    const row = await db.session.findUnique({ where: { id: s.sessionId } });
    return !!row && !row.twoFactorPending && row.expiresAt.getTime() > Date.now();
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
      hub.add(s.user.id, s.deviceId ?? 1, s.sessionId, socket);
      await db.envelope.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - ENVELOPE_TTL_MS) } } });
      const pending = await db.envelope.findMany({ where: { recipientId: s.user.id }, orderBy: { createdAt: "asc" } });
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
        const me = session.user.id;
        if (frame.t === "ack") {
          await db.envelope.deleteMany({ where: { id: frame.id, recipientId: me } });
          return;
        }
        if (frame.t === "send_batch") {
          if (!allowSend(me, frame.items.length)) return reply({ t: "error", clientId: frame.clientId, error: "rate_limited" });
          const results = [];
          for (const item of frame.items) results.push({ to: item.to, ...(await deliver(me, item.to, item.type, item.body)) });
          return reply({ t: "sent_batch", clientId: frame.clientId, results });
        }
        if (!allowSend(me, 1)) return reply({ t: "error", clientId: frame.clientId, error: "rate_limited" });
        const r = await deliver(me, frame.to, frame.type, frame.body);
        if (r.error) return reply({ t: "error", clientId: frame.clientId, error: r.error });
        reply({ t: "sent", clientId: frame.clientId, id: r.id! });
      } catch (err) {
        app.log.error(err);
        reply({ t: "error", clientId: frame.t === "ack" ? undefined : frame.clientId, error: "internal" });
      }
    });
  });
}
