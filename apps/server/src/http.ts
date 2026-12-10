import type { FastifyInstance, FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import { ZodError, type ZodType } from "zod";

export class HttpError extends Error {
  constructor(public statusCode: number, public code: string) {
    super(code);
  }
}

export const badRequest = (code: string) => new HttpError(400, code);
export const tooMany = () => new HttpError(429, "too_many_requests");
export const unauthorized = (code = "unauthorized") => new HttpError(401, code);
export const forbidden = (code = "forbidden") => new HttpError(403, code);

export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) throw badRequest("invalid_request");
  return r.data;
}

export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.code });
    if (err instanceof ZodError) return reply.code(400).send({ error: "invalid_request" });
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429) return reply.code(429).send({ error: "too_many_requests" });
    if (status && status < 500) return reply.code(status).send({ error: "bad_request" });
    app.log.error(err);
    return reply.code(500).send({ error: "internal" });
  });
}

/** Rate-limit key: the session (hashed) when present, otherwise the client IP. */
export const bySession = (req: FastifyRequest) => {
  const sid = req.cookies?.sid;
  return sid ? "s:" + createHash("sha256").update(sid).digest("hex") : "ip:" + req.ip;
};
