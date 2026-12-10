import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { connect as wsConnect } from "./ws.ts";
import { login, makeApp } from "./helpers.ts";

const { app, db, sms } = await makeApp();
let base = "";
beforeAll(async () => {
  const addr = await app.listen({ port: 0, host: "127.0.0.1" });
  base = addr.replace("http", "ws");
});
afterAll(() => app.close());

const connect = (cookie?: string) => wsConnect(base, cookie);

async function user() {
  const u = await login(app, sms);
  const id = (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: u.cookie } })).json().id as string;
  return { ...u, id };
}

describe("websocket relay", () => {
  test("connection without a session is closed with 4401", async () => {
    const c = connect();
    expect(await c.closed).toBe(4401);
  });

  test("online delivery, then ack deletes the envelope", async () => {
    const alice = await user();
    const bob = await user();
    const a = connect(alice.cookie);
    const b = connect(bob.cookie);
    await Promise.all([a.open, b.open]);
    await a.next(); await b.next(); // "ready" frames

    a.send({ t: "send", to: bob.id, type: 3, body: "Y2lwaGVy", clientId: "c1" });
    const sent = await a.next();
    expect(sent).toMatchObject({ t: "sent", clientId: "c1" });
    const got = await b.next();
    expect(got).toMatchObject({ t: "msg", id: sent.id, from: alice.id, type: 3, body: "Y2lwaGVy" });
    expect(await db.envelope.count({ where: { id: String(sent.id) } })).toBe(1);

    b.send({ t: "ack", id: got.id });
    await new Promise((r) => setTimeout(r, 100));
    expect(await db.envelope.count({ where: { id: String(sent.id) } })).toBe(0);
    a.ws.close(); b.ws.close();
  });

  test("offline recipient gets the envelope on connect", async () => {
    const alice = await user();
    const bob = await user();
    const a = connect(alice.cookie);
    await a.open; await a.next();
    a.send({ t: "send", to: bob.id, type: 1, body: "b2ZmbGluZQ==", clientId: "c2" });
    await a.next();

    const b = connect(bob.cookie);
    await b.open;
    expect(await b.next()).toMatchObject({ t: "msg", from: alice.id, body: "b2ZmbGluZQ==" });
    expect(await b.next()).toMatchObject({ t: "ready" });
    a.ws.close(); b.ws.close();
  });

  test("sending to an unknown user returns an error frame", async () => {
    const alice = await user();
    const a = connect(alice.cookie);
    await a.open; await a.next();
    a.send({ t: "send", to: "nope", type: 1, body: "eA==", clientId: "c3" });
    expect(await a.next()).toEqual({ t: "error", clientId: "c3", error: "unknown_recipient" });
    a.ws.close();
  });

  test("a user cannot ack someone else's envelope", async () => {
    const alice = await user();
    const bob = await user();
    const mallory = await user();
    const env = await db.envelope.create({ data: { senderId: alice.id, recipientId: bob.id, type: 1, body: "eA==" } });
    const m = connect(mallory.cookie);
    await m.open; await m.next();
    m.send({ t: "ack", id: env.id });
    await new Promise((r) => setTimeout(r, 100));
    expect(await db.envelope.count({ where: { id: env.id } })).toBe(1);
    m.ws.close();
  });
});
