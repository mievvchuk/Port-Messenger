import Fastify, { type FastifyInstance } from "fastify";
import type { Db } from "./db.ts";
import type { EmailProvider, SmsProvider } from "./providers.ts";

export interface AppDeps {
  db: Db;
  sms: SmsProvider;
  email: EmailProvider;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });

  app.get("/api/health", async () => ({ ok: true as const }));

  app.addHook("onClose", async () => {
    await deps.db.$disconnect();
  });
  return app;
}
