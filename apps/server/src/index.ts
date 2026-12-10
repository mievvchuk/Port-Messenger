import "dotenv/config";
import { buildApp } from "./app.ts";
import { createDb } from "./db.ts";
import { ConsoleEmailProvider, ConsoleSmsProvider } from "./providers.ts";

if (process.env.NODE_ENV === "production") {
  throw new Error("Configure real SMS and email providers before running in production.");
}

const app = await buildApp({
  db: createDb(process.env.DATABASE_URL ?? "file:./dev.db"),
  sms: new ConsoleSmsProvider(),
  email: new ConsoleEmailProvider(),
  trustProxy: process.env.TRUST_PROXY ? (Number.isNaN(Number(process.env.TRUST_PROXY)) ? process.env.TRUST_PROXY : Number(process.env.TRUST_PROXY)) : false,
  allowedOrigins: process.env.ALLOWED_ORIGINS?.split(",").map((o) => o.trim()),
});
const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: "127.0.0.1" });
console.log(`Port Messenger server: http://localhost:${port}`);
