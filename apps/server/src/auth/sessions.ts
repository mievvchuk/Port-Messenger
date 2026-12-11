import { randomBytes } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "../db.ts";
import type { User } from "../generated/prisma/client.ts";
import { forbidden, unauthorized } from "../http.ts";
import { sha256 } from "./codes.ts";

export const SESSION_COOKIE = "sid";
const SESSION_TTL_MS = 30 * 24 * 3_600_000;
/** A session waiting for the 2FA password is short-lived. */
const PENDING_TTL_MS = 10 * 60_000;

export async function createSession(db: Db, userId: string, twoFactorPending: boolean): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await db.session.create({
    data: {
      tokenHash: sha256(token), userId, twoFactorPending,
      expiresAt: new Date(Date.now() + (twoFactorPending ? PENDING_TTL_MS : SESSION_TTL_MS)),
    },
  });
  return token;
}

/** Turns a 2FA-pending session into a full one with the normal lifetime. */
export async function completeTwoFactor(db: Db, sessionId: string) {
  await db.session.update({
    where: { id: sessionId },
    data: { twoFactorPending: false, expiresAt: new Date(Date.now() + SESSION_TTL_MS) },
  });
}

export function setSessionCookie(reply: FastifyReply, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    maxAge: SESSION_TTL_MS / 1000,
  });
}

export type SessionInfo = { sessionId: string; user: User; twoFactorPending: boolean; deviceId: number | null };

declare module "fastify" {
  interface FastifyRequest {
    session?: SessionInfo;
  }
}

/** Resolves the session from the cookie, or null. Does not enforce 2FA. */
export async function loadSession(db: Db, req: FastifyRequest): Promise<SessionInfo | null> {
  const token = req.cookies[SESSION_COOKIE];
  if (!token) return null;
  const s = await db.session.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  if (!s || s.expiresAt.getTime() < Date.now()) return null;
  return { sessionId: s.id, user: s.user, twoFactorPending: s.twoFactorPending, deviceId: s.deviceId };
}

/** preHandler: requires a fully authenticated session (2FA passed if enabled). */
export const requireAuth = (db: Db) => async (req: FastifyRequest) => {
  const s = await loadSession(db, req);
  if (!s) throw unauthorized();
  if (s.twoFactorPending) throw unauthorized("2fa_required");
  req.session = s;
};

/** preHandler: requires a session that is still waiting for the 2FA password. */
export const requirePending = (db: Db) => async (req: FastifyRequest) => {
  const s = await loadSession(db, req);
  if (!s || !s.twoFactorPending) throw unauthorized();
  req.session = s;
};

/** preHandler: requires a full session bound to an active (linked) device of the account. */
export const requireDevice = (db: Db) => async (req: FastifyRequest) => {
  await requireAuth(db)(req);
  const { user, deviceId } = req.session!;
  const ok = deviceId !== null && (await db.device.count({ where: { userId: user.id, deviceId, active: true, removedAt: null } })) === 1;
  if (!ok) throw forbidden("device_not_linked");
};
