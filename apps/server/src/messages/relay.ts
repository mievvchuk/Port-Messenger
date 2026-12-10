import type { FastifyInstance } from "fastify";
import { ClientFrame, type ServerFrame } from "@port/shared";
import type { AppDeps } from "../app.ts";
import { loadSession, type SessionInfo } from "../auth/sessions.ts";
import type { Envelope } from "../generated/prisma/client.ts";

const SEND_WINDOW_MS = 10_000;
const SEND_MAX_PER_WINDOW = 30;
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
  const sendLog = new Map<string, number[]>();

  function allowSend(userId: string): boolean {
    const now = Date.now();
    const recent = (sendLog.get(userId) ?? []).filter((t) => now - t < SEND_WINDOW_MS);
    if (recent.length >= SEND_MAX_PER_WINDOW) {
      sendLog.set(userId, recent);
      return false;
    }
    recent.push(now);
    sendLog.set(userId, recent);
    return true;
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
      hub.add(s.user.id, s.sessionId, socket);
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
        if (!allowSend(me)) return reply({ t: "error", clientId: frame.clientId, error: "rate_limited" });
        const recipient = await db.user.findUnique({ where: { id: frame.to }, select: { id: true } });
        if (!recipient) return reply({ t: "error", clientId: frame.clientId, error: "unknown_recipient" });
        if ((await db.envelope.count({ where: { recipientId: frame.to } })) >= MAX_PENDING_PER_RECIPIENT) {
          return reply({ t: "error", clientId: frame.clientId, error: "recipient_full" });
        }
        const env = await db.envelope.create({
          data: { senderId: me, recipientId: frame.to, type: frame.type, body: frame.body },
        });
        reply({ t: "sent", clientId: frame.clientId, id: env.id });
        hub.push(frame.to, toFrame(env));
      } catch (err) {
        app.log.error(err);
        reply({ t: "error", clientId: frame.t === "send" ? frame.clientId : undefined, error: "internal" });
      }
    });
  });
}
