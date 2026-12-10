import type { FastifyInstance } from "fastify";
import { hash, verify } from "@node-rs/argon2";
import {
  ChangeEmailBody, EmailBody, EnableTwoFactorBody, PASSWORD_MIN, PasswordBody, ResetConfirmBody,
  type ResetRequestResponse,
} from "@port/shared";
import type { AppDeps } from "../app.ts";
import type { Db } from "../db.ts";
import type { User } from "../generated/prisma/client.ts";
import { HttpError, badRequest, forbidden, parse, tooMany } from "../http.ts";
import { issueCode, verifyCode } from "./codes.ts";
import { completeTwoFactor, requireAuth, requirePending } from "./sessions.ts";
import { toMe } from "./routes.ts";

const MAX_PASSWORD_ATTEMPTS = 5;
const LOCK_MS = 15 * 60_000;
// Argon2id, OWASP-recommended parameters (19 MiB, 2 iterations).
const ARGON = { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

const hashPassword = (pw: string) => hash(pw, ARGON);

function checkStrength(pw: string) {
  if (pw.length < PASSWORD_MIN) throw badRequest("weak_password");
}

const normEmail = (e: string) => e.trim().toLowerCase();

export function emailHint(email: string): string {
  const [local, domain] = email.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
}

/**
 * Verifies the 2FA password with lockout. Each attempt atomically reserves one of
 * MAX_PASSWORD_ATTEMPTS before the (slow) Argon2 check, so parallel guesses cannot bypass it.
 */
async function checkPassword(db: Db, userId: string, password: string): Promise<boolean> {
  const now = new Date();
  const reserved = await db.user.updateMany({
    where: {
      id: userId,
      passwordAttempts: { lt: MAX_PASSWORD_ATTEMPTS },
      OR: [{ passwordLockedUntil: null }, { passwordLockedUntil: { lt: now } }],
    },
    data: { passwordAttempts: { increment: 1 } },
  });
  if (reserved.count === 0) throw tooMany();

  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.passwordHash && (await verify(user.passwordHash, password))) {
    await db.user.update({ where: { id: userId }, data: { passwordAttempts: 0, passwordLockedUntil: null } });
    return true;
  }
  if (user.passwordAttempts >= MAX_PASSWORD_ATTEMPTS) {
    await db.user.update({
      where: { id: userId },
      data: { passwordAttempts: 0, passwordLockedUntil: new Date(Date.now() + LOCK_MS) },
    });
  }
  return false;
}

export async function twoFactorRoutes(app: FastifyInstance, { db, email }: AppDeps) {
  const auth = requireAuth(db);
  const pending = requirePending(db);
  const limited = { rateLimit: { max: 20, timeWindow: "1 minute" } };

  /** Sends a verification code to an email the user wants to use for recovery. */
  app.post("/api/2fa/email", { preHandler: auth, config: limited }, async (req, reply) => {
    const addr = normEmail(parse(EmailBody, req.body).email);
    const code = await issueCode(db, addr, "email_verify");
    await email.send(addr, "Port Messenger: підтвердження email", `Код підтвердження: ${code}`);
    return reply.code(204).send();
  });

  app.post("/api/2fa/enable", { preHandler: auth }, async (req) => {
    const body = parse(EnableTwoFactorBody, req.body);
    const user = req.session!.user;
    if (user.passwordHash) throw new HttpError(409, "already_enabled");
    checkStrength(body.password);
    const addr = normEmail(body.email);
    if (!(await verifyCode(db, addr, "email_verify", body.emailCode))) throw badRequest("invalid_code");
    const updated = await db.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(body.password), recoveryEmail: addr, recoveryEmailVerified: true, passwordAttempts: 0 },
    });
    return toMe(updated);
  });

  app.post("/api/2fa/disable", { preHandler: auth }, async (req, reply) => {
    const { password } = parse(PasswordBody, req.body);
    const user = req.session!.user;
    if (!(await checkPassword(db, user.id, password))) throw forbidden("invalid_password");
    await db.user.update({
      where: { id: user.id },
      data: { passwordHash: null, recoveryEmail: null, recoveryEmailVerified: false, passwordAttempts: 0, passwordLockedUntil: null },
    });
    return reply.code(204).send();
  });

  app.post("/api/2fa/change-email", { preHandler: auth }, async (req) => {
    const body = parse(ChangeEmailBody, req.body);
    const user = req.session!.user;
    if (!(await checkPassword(db, user.id, body.password))) throw forbidden("invalid_password");
    const addr = normEmail(body.email);
    if (!(await verifyCode(db, addr, "email_verify", body.emailCode))) throw badRequest("invalid_code");
    return toMe(await db.user.update({ where: { id: user.id }, data: { recoveryEmail: addr, recoveryEmailVerified: true } }));
  });

  /** Second login step: the password, for a session that already passed the SMS code. */
  app.post("/api/2fa/verify", { preHandler: pending, config: limited }, async (req, reply) => {
    const { password } = parse(PasswordBody, req.body);
    const { user, sessionId } = req.session!;
    if (!(await checkPassword(db, user.id, password))) throw badRequest("invalid_password");
    await completeTwoFactor(db, sessionId);
    return reply.code(204).send();
  });

  app.post("/api/2fa/reset/request", { preHandler: pending, config: limited }, async (req): Promise<ResetRequestResponse> => {
    const user = req.session!.user;
    if (!user.recoveryEmail) throw badRequest("no_recovery_email");
    const code = await issueCode(db, user.recoveryEmail, "password_reset");
    await email.send(user.recoveryEmail, "Port Messenger: скидання пароля", `Код для скидання пароля 2FA: ${code}. Якщо це були не ви — нічого не робіть.`);
    return { emailHint: emailHint(user.recoveryEmail) };
  });

  app.post("/api/2fa/reset/confirm", { preHandler: pending, config: limited }, async (req, reply) => {
    const body = parse(ResetConfirmBody, req.body);
    const { user, sessionId } = req.session!;
    checkStrength(body.newPassword);
    if (!user.recoveryEmail || !(await verifyCode(db, user.recoveryEmail, "password_reset", body.code))) {
      throw badRequest("invalid_code");
    }
    const others = await db.session.findMany({ where: { userId: user.id, id: { not: sessionId } }, select: { id: true } });
    await db.$transaction([
      db.user.update({
        where: { id: user.id },
        data: { passwordHash: await hashPassword(body.newPassword), passwordAttempts: 0, passwordLockedUntil: null },
      }),
      db.session.deleteMany({ where: { id: { in: others.map((o) => o.id) } } }),
    ]);
    await completeTwoFactor(db, sessionId);
    app.hub.closeSessions(others.map((o) => o.id));
    return reply.code(204).send();
  });
}
