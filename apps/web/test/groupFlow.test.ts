import { expect, test } from "vitest";
import { groupChatId, type GroupState } from "../src/chat/groups.ts";
import { World, member } from "./world.ts";


test("group creation and messages reach every member; outsiders are ignored", async () => {
  const w = new World();
  const alice = await w.device("alice");
  const bob = await w.device("bob");
  const carol = await w.device("carol");
  const dave = await w.device("dave");

  const group: GroupState = { id: "grp1", name: "Друзі", createdBy: "alice", members: ["alice", "bob", "carol"].map(member), version: 1, updatedAt: Date.now() };
  await alice.outbox.sendGroup(group, { k: "gupdate", group }, "u1");
  await alice.outbox.sendGroup(group, { k: "gtext", g: "grp1", text: "Привіт усім!" }, "m1");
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
  const alice = await w.device("alice");
  const bob = await w.device("bob");
  const carol = await w.device("carol");
  const v1: GroupState = { id: "grp2", name: "Робота", createdBy: "alice", members: ["alice", "bob", "carol"].map(member), version: 1, updatedAt: Date.now() };
  await alice.outbox.sendGroup(v1, { k: "gupdate", group: v1 }, "u1");
  await w.settle();

  const v2: GroupState = { ...v1, members: ["alice", "bob"].map(member), version: 2, updatedAt: Date.now() + 1 };
  // the removal is sent to the old member list so Carol learns about it
  await alice.outbox.sendGroup(v1, { k: "gupdate", group: v2 }, "u2");
  await alice.outbox.sendGroup(v2, { k: "gtext", g: "grp2", text: "без Карини" }, "m2");
  await w.settle();

  const carolChat = await carol.vault.getChat(groupChatId("grp2"));
  expect(carolChat?.left).toBe(true);
  expect((await carol.vault.load(groupChatId("grp2"))).some((m) => m.text === "без Карини")).toBe(false);
  expect((await bob.vault.load(groupChatId("grp2"))).some((m) => m.text === "без Карини")).toBe(true);
});

test("a member without keys makes the message partial, others still get it", async () => {
  const w = new World();
  const alice = await w.device("alice");
  const bob = await w.device("bob");
  const g: GroupState = { id: "grp3", name: "X", createdBy: "alice", members: ["alice", "bob", "ghost"].map(member), version: 1, updatedAt: Date.now() };
  await alice.outbox.sendGroup(g, { k: "gupdate", group: g }, "u1");
  await alice.outbox.sendGroup(g, { k: "gtext", g: "grp3", text: "hi" }, "m1");
  await w.settle();
  expect(alice.statuses.get("m1")).toBe("partial");
  expect((await bob.vault.load(groupChatId("grp3"))).some((m) => m.text === "hi")).toBe(true);
});
