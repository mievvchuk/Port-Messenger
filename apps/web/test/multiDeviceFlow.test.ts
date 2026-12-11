import { describe, expect, test } from "vitest";
import { groupChatId, type GroupState } from "../src/chat/groups.ts";
import { describeDevices } from "../src/chat/devicesText.ts";
import { World, member } from "./world.ts";

const texts = async (p: { vault: { load(id: string): Promise<{ from: string; text: string }[]> } }, chat: string) =>
  (await p.vault.load(chat)).filter((m) => m.from !== "system").map((m) => [m.from, m.text]);

describe("messages across devices", () => {
  test("a direct message reaches both of bob's devices", async () => {
    const w = new World();
    const [alice] = await w.person("alice");
    const [bob1, bob2] = await w.person("bob", 1);
    await alice.outbox.sendDirect("bob", { k: "text", text: "Привіт на всі пристрої" }, "m1");
    await w.settle();
    expect(await texts(bob1, "alice")).toEqual([["alice", "Привіт на всі пристрої"]]);
    expect(await texts(bob2, "alice")).toEqual([["alice", "Привіт на всі пристрої"]]);
    expect(alice.statuses.get("m1")).toBe("sent");
  });

  test("my message appears on my other device as mine", async () => {
    const w = new World();
    const [alice1, alice2] = await w.person("alice", 1);
    await w.person("bob");
    await alice1.outbox.sendDirect("bob", { k: "text", text: "з телефона" }, "m2");
    await w.settle();
    const onLaptop = await alice2.vault.load("bob");
    expect(onLaptop.map((m) => [m.from, m.text, m.status])).toEqual([["me", "з телефона", "sent"]]);
  });

  test("a reply reaches every device of the original sender", async () => {
    const w = new World();
    const [alice1, alice2] = await w.person("alice", 1);
    const [bob] = await w.person("bob");
    await bob.outbox.sendDirect("alice", { k: "text", text: "відповідь" }, "r1");
    await w.settle();
    expect(await texts(alice1, "bob")).toEqual([["bob", "відповідь"]]);
    expect(await texts(alice2, "bob")).toEqual([["bob", "відповідь"]]);
  });

  test("a group message reaches every device of every member, and my other device", async () => {
    const w = new World();
    const [alice1, alice2] = await w.person("alice", 1);
    const [bob1, bob2] = await w.person("bob", 1);
    const [carol] = await w.person("carol");
    const g: GroupState = { id: "md1", name: "Усі", createdBy: "alice", members: ["alice", "bob", "carol"].map(member), version: 1, updatedAt: Date.now() };
    await alice1.outbox.sendGroup(g, { k: "gupdate", group: g }, "u1");
    await alice1.outbox.sendGroup(g, { k: "gtext", g: "md1", text: "усім" }, "m1");
    await w.settle();
    for (const p of [bob1, bob2, carol]) expect(await texts(p, groupChatId("md1"))).toEqual([["alice", "усім"]]);
    expect(await texts(alice2, groupChatId("md1"))).toEqual([["me", "усім"]]);
    expect((await alice2.vault.getChat(groupChatId("md1")))?.group?.name).toBe("Усі");
    expect(alice1.statuses.get("m1")).toBe("sent");
  });

  test("a new device of the recipient: the first batch is stale, the retry delivers", async () => {
    const w = new World();
    const [alice] = await w.person("alice");
    const [bob1] = await w.person("bob");
    await alice.outbox.sendDirect("bob", { k: "text", text: "раз" }, "a1");
    await w.settle();
    const bob2 = await w.link(bob1); // alice still has the old list cached
    await alice.outbox.sendDirect("bob", { k: "text", text: "два" }, "a2");
    await w.settle();
    expect(await texts(bob2, "alice")).toEqual([["alice", "два"]]);
    expect(alice.statuses.get("a2")).toBe("sent");
    const note = alice.verdicts.find(([u, v]) => u === "bob" && v.kind === "changed");
    expect(note?.[1].added.map((d) => d.deviceId)).toEqual([2]);
  });

  test("a 'sent' copy coming from another account is ignored", async () => {
    const w = new World();
    const [alice] = await w.person("alice");
    const [mallory] = await w.person("mallory");
    await mallory.outbox.sendDirect("alice", { k: "sent", to: "bob", inner: { k: "text", text: "підробка" } }, "x1");
    await w.settle();
    expect(await alice.vault.load("bob")).toEqual([]);
  });
});

describe("device notes", () => {
  const dev = (deviceId: number, name: string) => ({ deviceId, identityKey: "", name, addedAt: 0 });
  test("added and removed devices are described", () => {
    expect(describeDevices("Боб", { kind: "changed", added: [dev(2, "Firefox на Linux")], removed: [] })).toBe("Боб: новий пристрій «Firefox на Linux».");
    expect(describeDevices("Боб", { kind: "changed", added: [], removed: [dev(1, "Chrome на Windows")] })).toBe("Боб: пристрій «Chrome на Windows» відключено.");
    expect(describeDevices("Боб", { kind: "first", added: [dev(1, "x")], removed: [] })).toBeUndefined();
    expect(describeDevices("Боб", { kind: "same", added: [], removed: [] })).toBeUndefined();
  });
});
