import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { ClientFrame, type ServerFrame } from "@port/shared";
import type { AppDeps } from "../app.ts";
import { loadSession } from "../auth/sessions.ts";
import type { Envelope } from "../generated/prisma/client.ts";

const toFrame = (e: Envelope): ServerFrame => ({
  t: "msg", id: e.id, from: e.senderId, type: e.type, body: e.body, createdAt: e.createdAt.toISOString(),
});

/**
 * Relays opaque encrypted envelopes. The server never sees plaintext:
 * it stores ciphertext until the recipient acknowledges it, then deletes it.
 */
export async function relayRoutes(app: FastifyInstance, { db }: AppDeps) {
  const online = new Map<string, Set<WebSocket>>();
  const push = (userId: string, frame: ServerFrame) => {
    for (const s of online.get(userId) ?? []) s.send(JSON.stringify(frame));
  };

  app.get("/ws", { websocket: true }, async (socket, req) => {
    const session = await loadSession(db, req);
    if (!session || session.twoFactorPending) {
      socket.close(4401, "unauthorized");
      return;
    }
    const me = session.user.id;
    const reply = (f: ServerFrame) => socket.send(JSON.stringify(f));

    // Register message handler before any await so no frame is lost.
    socket.on("message", async (raw) => {
      let frame: ClientFrame;
      try {
        frame = ClientFrame.parse(JSON.parse(String(raw)));
      } catch {
        return reply({ t: "error", error: "bad_frame" });
      }
      if (frame.t === "send") {
        const recipient = await db.user.findUnique({ where: { id: frame.to }, select: { id: true } });
        if (!recipient) return reply({ t: "error", clientId: frame.clientId, error: "unknown_recipient" });
        const env = await db.envelope.create({
          data: { senderId: me, recipientId: frame.to, type: frame.type, body: frame.body },
        });
        reply({ t: "sent", clientId: frame.clientId, id: env.id });
        push(frame.to, toFrame(env));
      } else {
        await db.envelope.deleteMany({ where: { id: frame.id, recipientId: me } });
      }
    });

    const set = online.get(me) ?? new Set();
    set.add(socket);
    online.set(me, set);
    socket.on("close", () => {
      set.delete(socket);
      if (set.size === 0) online.delete(me);
    });

    const pending = await db.envelope.findMany({ where: { recipientId: me }, orderBy: { createdAt: "asc" } });
    for (const e of pending) reply(toFrame(e));
    reply({ t: "ready" });
  });
}
