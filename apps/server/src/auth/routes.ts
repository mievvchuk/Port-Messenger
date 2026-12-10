import type { FastifyInstance } from "fastify";
import { MeResponse, ProfileBody, RequestCodeBody, VerifyCodeBody, type VerifyCodeResponse } from "@port/shared";
import type { AppDeps } from "../app.ts";
import { badRequest, parse } from "../http.ts";
import { issueCode, verifyCode } from "./codes.ts";
import { normalizePhone } from "./phone.ts";
import { SESSION_COOKIE, createSession, requireAuth, setSessionCookie, loadSession } from "./sessions.ts";
import type { User } from "../generated/prisma/client.ts";

export const toMe = (u: User): MeResponse => ({
  id: u.id,
  phone: u.phone,
  displayName: u.displayName,
  twoFactorEnabled: u.passwordHash !== null,
  recoveryEmail: u.recoveryEmail,
});

export async function authRoutes(app: FastifyInstance, { db, sms, authRateLimit = 30 }: AppDeps) {
  const auth = requireAuth(db);
  const ipLimit = { rateLimit: { max: authRateLimit, timeWindow: "1 minute" } };

  app.post(
    "/api/auth/request-code",
    { config: ipLimit },
    async (req, reply) => {
      const phone = normalizePhone(parse(RequestCodeBody, req.body).phone);
      const code = await issueCode(db, phone, "login");
      await sms.send(phone, `Port Messenger: ваш код ${code}. Нікому його не повідомляйте.`);
      return reply.code(204).send();
    },
  );

  app.post(
    "/api/auth/verify-code",
    { config: ipLimit },
    async (req, reply): Promise<VerifyCodeResponse> => {
      const body = parse(VerifyCodeBody, req.body);
      const phone = normalizePhone(body.phone);
      if (!(await verifyCode(db, phone, "login", body.code))) throw badRequest("invalid_code");

      const user = await db.user.upsert({ where: { phone }, update: {}, create: { phone } });
      const pending = user.passwordHash !== null;
      setSessionCookie(reply, await createSession(db, user.id, pending));
      return { status: pending ? "2fa_required" : "ok", isNew: user.displayName === null };
    },
  );

  app.post("/api/auth/profile", { preHandler: auth }, async (req) => {
    const { displayName } = parse(ProfileBody, req.body);
    const user = await db.user.update({ where: { id: req.session!.user.id }, data: { displayName } });
    return toMe(user);
  });

  app.get("/api/me", { preHandler: auth }, async (req) => toMe(req.session!.user));

  app.post("/api/auth/logout", async (req, reply) => {
    const s = await loadSession(db, req);
    if (s) {
      await db.session.delete({ where: { id: s.sessionId } });
      app.hub.closeSessions([s.sessionId]);
    }
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return reply.code(204).send();
  });
}
