import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { login, makeApp } from "./helpers.ts";
import { connect } from "./ws.ts";

const { app, db, sms } = await makeApp({ authRateLimit: 1000 });
let base = "";
beforeAll(async () => {
  base = (await app.listen({ port: 0, host: "127.0.0.1" })).replace("http", "ws");
});
afterAll(() => app.close());

async function user() {
  const u = await login(app, sms);
  return { ...u, id: (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: u.cookie } })).json().id as string };
}

describe("send_batch (group fan-out)", () => {
  test("delivers one envelope to each recipient and reports ids", async () => {
    const [a, b, c] = [await user(), await user(), await user()];
    const sa = connect(base, a.cookie), sb = connect(base, b.cookie), sc = connect(base, c.cookie);
    await Promise.all([sa.open, sb.open, sc.open]);
    await Promise.all([sa.next(), sb.next(), sc.next()]);

    sa.send({ t: "send_batch", clientId: "g1", items: [{ to: b.id, type: 1, body: "Yg==" }, { to: c.id, type: 3, body: "Yw==" }] });
    const res = await sa.next();
    expect(res).toMatchObject({ t: "sent_batch", clientId: "g1" });
    const results = res.results as { to: string; id?: string; error?: string }[];
    expect(results.map((r) => r.to)).toEqual([b.id, c.id]);
    expect(results.every((r) => typeof r.id === "string")).toBe(true);

    expect(await sb.next()).toMatchObject({ t: "msg", from: a.id, body: "Yg==", type: 1 });
    expect(await sc.next()).toMatchObject({ t: "msg", from: a.id, body: "Yw==", type: 3 });
    for (const s of [sa, sb, sc]) s.ws.close();
  });

  test("an unknown recipient fails only its own item", async () => {
    const [a, b] = [await user(), await user()];
    const sa = connect(base, a.cookie);
    await sa.open; await sa.next();
    sa.send({ t: "send_batch", clientId: "g2", items: [{ to: "nobody", type: 1, body: "eA==" }, { to: b.id, type: 1, body: "eA==" }] });
    const res = await sa.next();
    const results = res.results as { to: string; id?: string; error?: string }[];
    expect(results[0]).toEqual({ to: "nobody", error: "unknown_recipient" });
    expect(results[1].id).toBeTypeOf("string");
    expect(await db.envelope.count({ where: { recipientId: b.id } })).toBe(1);
    sa.ws.close();
  });

  test("more than 50 items is rejected", async () => {
    const a = await user();
    const sa = connect(base, a.cookie);
    await sa.open; await sa.next();
    sa.send({ t: "send_batch", clientId: "g3", items: Array.from({ length: 51 }, () => ({ to: a.id, type: 1, body: "eA==" })) });
    expect(await sa.next()).toEqual({ t: "error", error: "bad_frame" });
    sa.ws.close();
  });

  test("a 49-member group message does not trip the per-frame send limit", async () => {
    const a = await user();
    const members = await Promise.all(Array.from({ length: 49 }, () => user()));
    const sa = connect(base, a.cookie);
    await sa.open; await sa.next();
    for (let i = 0; i < 3; i++) {
      sa.send({ t: "send_batch", clientId: `m${i}`, items: members.map((m) => ({ to: m.id, type: 1, body: "eA==" })) });
      const r = await sa.next();
      expect(r).toMatchObject({ t: "sent_batch", clientId: `m${i}` });
    }
    sa.ws.close();
  });

  test("envelope volume per sender is capped", async () => {
    const a = await user();
    const b = await user();
    const sa = connect(base, a.cookie);
    await sa.open; await sa.next();
    const frames = [];
    for (let i = 0; i < 8; i++) {
      sa.send({ t: "send_batch", clientId: `v${i}`, items: Array.from({ length: 50 }, () => ({ to: b.id, type: 1, body: "eA==" })) });
      frames.push(await sa.next());
    }
    expect(frames).toContainEqual(expect.objectContaining({ t: "error", error: "rate_limited" }));
    sa.ws.close();
  });
});
