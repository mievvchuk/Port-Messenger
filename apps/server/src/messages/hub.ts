import type { WebSocket } from "ws";
import type { ServerFrame } from "@port/shared";

/** Tracks open sockets by user and by session so they can be pushed to or revoked. */
export class SocketHub {
  private byUser = new Map<string, Set<WebSocket>>();
  private bySession = new Map<string, Set<WebSocket>>();

  add(userId: string, sessionId: string, ws: WebSocket) {
    for (const [map, key] of [[this.byUser, userId], [this.bySession, sessionId]] as const) {
      const set = map.get(key) ?? new Set();
      set.add(ws);
      map.set(key, set);
    }
    ws.on("close", () => {
      for (const [map, key] of [[this.byUser, userId], [this.bySession, sessionId]] as const) {
        const set = map.get(key);
        set?.delete(ws);
        if (set?.size === 0) map.delete(key);
      }
    });
  }

  push(userId: string, frame: ServerFrame) {
    const data = JSON.stringify(frame);
    for (const ws of this.byUser.get(userId) ?? []) ws.send(data);
  }

  /** Closes every socket opened with one of these sessions (logout, revocation). */
  closeSessions(sessionIds: string[]) {
    for (const id of sessionIds) for (const ws of this.bySession.get(id) ?? []) ws.close(4401, "session_ended");
  }
}

declare module "fastify" {
  interface FastifyInstance {
    hub: SocketHub;
  }
}
