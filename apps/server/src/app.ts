import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import type { Db } from "./db.ts";
import type { EmailProvider, SmsProvider } from "./providers.ts";
import { registerErrorHandler } from "./http.ts";
import { SocketHub } from "./messages/hub.ts";
import { authRoutes } from "./auth/routes.ts";
import { twoFactorRoutes } from "./auth/twoFactor.ts";
import { keyRoutes } from "./keys/routes.ts";
import { userRoutes } from "./users/routes.ts";
import { relayRoutes } from "./messages/relay.ts";
import { migrateLegacyDevices } from "./devices/migrate.ts";
import { deviceRoutes } from "./devices/routes.ts";

export interface AppDeps {
  db: Db;
  sms: SmsProvider;
  email: EmailProvider;
  /** Fastify trustProxy: false (default), a hop count, or trusted proxy addresses. Never `true`. */
  trustProxy?: false | number | string;
  /** Browser origins allowed to open the WebSocket. */
  allowedOrigins: string[];
  /** Per-IP requests per minute on code endpoints (default 30). */
  authRateLimit?: number;
}

export const DEV_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173", "http://[::1]:5173"];

export async function buildApp(input: Omit<AppDeps, "allowedOrigins"> & { allowedOrigins?: string[] }): Promise<FastifyInstance> {
  const deps: AppDeps = { ...input, allowedOrigins: input.allowedOrigins ?? DEV_ORIGINS };
  const tp = deps.trustProxy ?? false;
  const app = Fastify({
    logger: false,
    trustProxy: typeof tp === "number" ? (_addr: string, hop: number) => hop < tp : tp,
  });
  await migrateLegacyDevices(deps.db);
  app.decorate("hub", new SocketHub());
  registerErrorHandler(app);
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(websocket, { options: { maxPayload: 128 * 1024 } });

  app.get("/api/health", async () => ({ ok: true as const }));
  await authRoutes(app, deps);
  await twoFactorRoutes(app, deps);
  await keyRoutes(app, deps);
  await deviceRoutes(app, deps);
  await userRoutes(app, deps);
  await relayRoutes(app, deps);

  app.addHook("onClose", async () => {
    await deps.db.$disconnect();
  });
  return app;
}
