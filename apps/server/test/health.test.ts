import { afterAll, expect, test } from "vitest";
import { makeApp } from "./helpers.ts";

const { app } = await makeApp();
afterAll(() => app.close());

test("GET /api/health returns ok", async () => {
  const res = await app.inject({ method: "GET", url: "/api/health" });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ ok: true });
});
