import { buildApp } from "../src/app.ts";
import { createDb } from "../src/db.ts";
import { FakeProvider } from "../src/providers.ts";

export async function makeApp() {
  const db = createDb("file:./test.db");
  const sms = new FakeProvider();
  const email = new FakeProvider();
  const app = await buildApp({ db, sms, email });
  return { app, db, sms, email };
}
