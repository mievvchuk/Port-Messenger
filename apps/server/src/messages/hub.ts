import type { WebSocket } from "ws";
import type { ServerFrame } from "@port/shared";

/** Tracks open sockets by device and by session so they can be pushed to or revoked. */
export class SocketHub {
  private byDevice = new Map<string, Set<WebSocket>>();
  private bySession = new Map<string, Set<WebSocket>>();
  private byUser = new Map<string, Set<WebSocket>>();

  add(userId: string, deviceId: number, sessionId: string, ws: WebSocket) {
    const keys = [[this.byDevice, `${userId}.${deviceId}`], [this.bySession, sessionId], [this.byUser, userId]] as const;
    for (const [map, key] of keys) {
      const set = map.get(key) ?? new Set();
      set.add(ws);
      map.set(key, set);
    }
    ws.on("close", () => {
      for (const [map, key] of keys) {
        const set = map.get(key);
        set?.delete(ws);
        if (set?.size === 0) map.delete(key);
      }
    });
  }

  pushDevice(userId: string, deviceId: number, frame: ServerFrame) {
    this.sendAll(this.byDevice.get(`${userId}.${deviceId}`), frame);
  }

  /** Every open socket of the account (all its linked devices). */
  pushUser(userId: string, frame: ServerFrame) {
    this.sendAll(this.byUser.get(userId), frame);
  }

  /** Closes every socket opened with one of these sessions (logout, revocation). */
  closeSessions(sessionIds: string[]) {
    for (const id of sessionIds) for (const ws of this.bySession.get(id) ?? []) ws.close(4401, "session_ended");
  }

  private sendAll(set: Set<WebSocket> | undefined, frame: ServerFrame) {
    const data = JSON.stringify(frame);
    for (const ws of set ?? []) ws.send(data);
  }
}

declare module "fastify" {
  interface FastifyInstance {
    hub: SocketHub;
  }
}
