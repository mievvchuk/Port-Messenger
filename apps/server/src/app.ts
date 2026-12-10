import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import type { Db } from "./db.ts";
import type { EmailProvider, SmsProvider } from "./providers.ts";
import { registerErrorHandler } from "./http.ts";
import { authRoutes } from "./auth/routes.ts";
import { twoFactorRoutes } from "./auth/twoFactor.ts";
import { keyRoutes } from "./keys/routes.ts";
import { userRoutes } from "./users/routes.ts";
import { relayRoutes } from "./messages/relay.ts";

export interface AppDeps {
  db: Db;
  sms: SmsProvider;
  email: EmailProvider;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, trustProxy: true });
  registerErrorHandler(app);
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(websocket, { options: { maxPayload: 128 * 1024 } });

  app.get("/api/health", async () => ({ ok: true as const }));
  await authRoutes(app, deps);
  await twoFactorRoutes(app, deps);
  await keyRoutes(app, deps);
  await userRoutes(app, deps);
  await relayRoutes(app, deps);

  app.addHook("onClose", async () => {
    await deps.db.$disconnect();
  });
  return app;
}
