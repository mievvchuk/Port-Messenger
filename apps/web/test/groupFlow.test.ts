import { expect, test } from "vitest";
import type { Bundle, ClientFrame, KeysUpload, PreKey, ServerFrame } from "@port/shared";
import { SignalStore } from "../src/crypto/store.ts";
import { SignalClient, type KeysApi } from "../src/crypto/signal.ts";
import { LocalVault } from "../src/crypto/localVault.ts";
import { createInbox } from "../src/chat/inbox.ts";
import { createOutbox } from "../src/chat/outbox.ts";
import { groupChatId, type GroupState } from "../src/chat/groups.ts";

/** Tiny in-memory stand-in for the key directory + relay. */
class World {
  dir = new Map<string, { upload: KeysUpload; preKeys: PreKey[] }>();
  parties = new Map<string, Awaited<ReturnType<World["party"]>>>();
  seq = 0;
  api(id: string): KeysApi {
    return {
      uploadKeys: async (k) => void this.dir.set(id, { upload: k, preKeys: [...k.preKeys] }),
      uploadPreKeys: async (p) => void this.dir.get(id)!.preKeys.push(...p),
      preKeyCount: async () => this.dir.get(id)?.preKeys.length ?? 0,
      fetchBundle: async (t): Promise<Bundle> => {
        const e = this.dir.get(t);
        if (!e) throw new Error("not_found");
        const preKey = e.preKeys.shift();
        return { registrationId: e.upload.registrationId, identityKey: e.upload.identityKey, signedPreKey: e.upload.signedPreKey, ...(preKey ? { preKey } : {}) };
      },
    };
  }
  async party(id: string) {
    const tag = `${id}-${Date.now()}-${Math.random()}`;
    const signal = new SignalClient(await SignalStore.open(`gf-s-${tag}`), this.api(id));
    await signal.ensureKeys();
    const vault = await LocalVault.open(`gf-v-${tag}`);
    const statuses = new Map<string, string>();
    const delivered: Promise<void>[] = [];
    const route = (f: ClientFrame) => this.route(id, f, outbox);
    const outbox = createOutbox({ signal, send: route, onStatus: (msgId, s) => statuses.set(msgId, s) });
    const inbox = createInbox({
      lockName: `gf-inbox-${tag}`, myId: id, signal, vault, send: route,
      ensureChat: async (uid) => ({ id: uid, name: uid, phone: "", lastAt: 0 }),
      activeChat: () => undefined, onChanged: () => {},
    });
    const p = { id, signal, vault, outbox, inbox, statuses, delivered };
    this.parties.set(id, p);
    return p;
  }
  /** Delivers client frames like the server would. */
  route(from: string, f: ClientFrame, outbox: ReturnType<typeof createOutbox>) {
    const push = (to: string, type: number, body: string): { to: string; id?: string; error?: string } => {
      const target = this.parties.get(to);
      if (!target) return { to, error: "unknown_recipient" };
      const id = `e${++this.seq}`;
      target.delivered.push(target.inbox.handle({ t: "msg", id, from, type, body, createdAt: new Date().toISOString() }));
      return { to, id };
    };
    let reply: ServerFrame | undefined;
    if (f.t === "send_batch") reply = { t: "sent_batch", clientId: f.clientId, results: f.items.map((i) => push(i.to, i.type, i.body)) };
    else if (f.t === "send") {
      const r = push(f.to, f.type, f.body);
      reply = r.id ? { t: "sent", clientId: f.clientId, id: r.id } : { t: "error", clientId: f.clientId, error: r.error! };
    }
    if (reply) outbox.handleFrame(reply);
  }
  async settle() {
    for (let i = 0; i < 5; i++) for (const p of this.parties.values()) await Promise.all(p.delivered);
  }
}

const member = (id: string) => ({ id, name: id, phone: `+${id}` });

test("group creation and messages reach every member; outsiders are ignored", async () => {
  const w = new World();
  const alice = await w.party("alice");
  const bob = await w.party("bob");
  const carol = await w.party("carol");
  const dave = await w.party("dave");

  const group: GroupState = { id: "grp1", name: "Друзі", createdBy: "alice", members: ["alice", "bob", "carol"].map(member), version: 1, updatedAt: Date.now() };
  await alice.outbox.sendGroup(group, "alice", { k: "gupdate", group }, "u1");
  await alice.outbox.sendGroup(group, "alice", { k: "gtext", g: "grp1", text: "Привіт усім!" }, "m1");
  await w.settle();

  for (const p of [bob, carol]) {
    const chat = await p.vault.getChat(groupChatId("grp1"));
    expect(chat?.group?.name).toBe("Друзі");
    const texts = (await p.vault.load(groupChatId("grp1"))).filter((m) => m.from !== "system").map((m) => [m.from, m.text]);
    expect(texts).toEqual([["alice", "Привіт усім!"]]);
    expect(await p.vault.getChat("alice")).toBeUndefined(); // group traffic does not create a direct chat
  }
  expect(alice.statuses.get("m1")).toBe("sent");

  // Dave is not a member: his message claiming the group is dropped.
  await dave.outbox.sendDirect("bob", { k: "gtext", g: "grp1", text: "я тут чужий" }, "d1");
  await w.settle();
  expect((await bob.vault.load(groupChatId("grp1"))).some((m) => m.text === "я тут чужий")).toBe(false);
});

test("removed member stops receiving and is marked as out of the group", async () => {
  const w = new World();
  const alice = await w.party("alice");
  const bob = await w.party("bob");
  const carol = await w.party("carol");
  const v1: GroupState = { id: "grp2", name: "Робота", createdBy: "alice", members: ["alice", "bob", "carol"].map(member), version: 1, updatedAt: Date.now() };
  await alice.outbox.sendGroup(v1, "alice", { k: "gupdate", group: v1 }, "u1");
  await w.settle();

  const v2: GroupState = { ...v1, members: ["alice", "bob"].map(member), version: 2, updatedAt: Date.now() + 1 };
  // the removal is sent to the old member list so Carol learns about it
  await alice.outbox.sendGroup(v1, "alice", { k: "gupdate", group: v2 }, "u2");
  await alice.outbox.sendGroup(v2, "alice", { k: "gtext", g: "grp2", text: "без Карини" }, "m2");
  await w.settle();

  const carolChat = await carol.vault.getChat(groupChatId("grp2"));
  expect(carolChat?.left).toBe(true);
  expect((await carol.vault.load(groupChatId("grp2"))).some((m) => m.text === "без Карини")).toBe(false);
  expect((await bob.vault.load(groupChatId("grp2"))).some((m) => m.text === "без Карини")).toBe(true);
});

test("a member without keys makes the message partial, others still get it", async () => {
  const w = new World();
  const alice = await w.party("alice");
  const bob = await w.party("bob");
  const g: GroupState = { id: "grp3", name: "X", createdBy: "alice", members: ["alice", "bob", "ghost"].map(member), version: 1, updatedAt: Date.now() };
  await alice.outbox.sendGroup(g, "alice", { k: "gupdate", group: g }, "u1");
  await alice.outbox.sendGroup(g, "alice", { k: "gtext", g: "grp3", text: "hi" }, "m1");
  await w.settle();
  expect(alice.statuses.get("m1")).toBe("partial");
  expect((await bob.vault.load(groupChatId("grp3"))).some((m) => m.text === "hi")).toBe(true);
});
