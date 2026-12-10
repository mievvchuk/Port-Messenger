import type { FastifyInstance } from "fastify";
import type { PublicUser } from "@port/shared";
import type { AppDeps } from "../app.ts";
import { HttpError, bySession } from "../http.ts";
import { requireAuth } from "../auth/sessions.ts";
import { normalizePhone } from "../auth/phone.ts";

const pub = (u: { id: string; phone: string; displayName: string | null }): PublicUser => ({
  id: u.id, phone: u.phone, displayName: u.displayName,
});

export async function userRoutes(app: FastifyInstance, { db }: AppDeps) {
  const auth = requireAuth(db);

  app.get<{ Querystring: { phone?: string } }>("/api/users/lookup", {
    preHandler: auth,
    config: { rateLimit: { max: 30, timeWindow: "1 minute", keyGenerator: bySession } },
  }, async (req) => {
    const user = await db.user.findUnique({ where: { phone: normalizePhone(req.query.phone ?? "") } });
    if (!user) throw new HttpError(404, "not_found");
    return pub(user);
  });

  app.get<{ Params: { id: string } }>("/api/users/:id", { preHandler: auth }, async (req) => {
    const user = await db.user.findUnique({ where: { id: req.params.id } });
    if (!user) throw new HttpError(404, "not_found");
    return pub(user);
  });
}
