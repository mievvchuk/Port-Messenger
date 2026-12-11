import { expect, test } from "vitest";
import { MSG_RESET } from "../src/crypto/signal.ts";
import type { MsgFrame } from "../src/chat/inbox.ts";
import { World } from "./world.ts";

test("the same envelope delivered twice at once keeps the plaintext and sends no reset", async () => {
  const w = new World();
  const alice = await w.device("alice");
  const bob = await w.device("bob");
  const sent: string[] = [];
  const route = w.route.bind(w);
  w.route = (from, dev, f) => { sent.push(f.t === "send" ? `send:${f.type}` : f.t); route(from, dev, f); };

  const enc = await alice.signal.encryptFor("bob", 1, "тільки раз");
  const frame: MsgFrame = { t: "msg", id: "env-1", from: "alice", fromDevice: 1, type: enc.type, body: enc.body, createdAt: new Date().toISOString() };
  await Promise.all([bob.inbox.handle(frame), bob.inbox.handle(frame)]);

  expect((await bob.vault.load("alice")).map((m) => m.text)).toEqual(["тільки раз"]);
  expect(sent).not.toContain(`send:${MSG_RESET}`);
  expect(sent.filter((t) => t === "ack")).toHaveLength(2);
});

test("a message from a device that is not in the sender's signed list is dropped", async () => {
  const w = new World();
  const alice = await w.device("alice");
  const bob = await w.device("bob");
  const enc = await alice.signal.encryptFor("bob", 1, "від фальшивого пристрою");
  await bob.inbox.handle({ t: "msg", id: "env-2", from: "alice", fromDevice: 7, type: enc.type, body: enc.body, createdAt: new Date().toISOString() });
  expect(await bob.vault.load("alice")).toEqual([]);
});
