import { describe, expect, test } from "vitest";
import { LocalVault } from "../src/crypto/localVault.ts";
import { createHistoryImporter, exportHistory, sendHistory, HISTORY_CHUNK } from "../src/chat/history.ts";
import { World } from "./world.ts";

let n = 0;
const vault = () => LocalVault.open(`hist-${Date.now()}-${++n}`);

async function filled(messages: number, textLength = 20) {
  const v = await vault();
  await v.upsertChat({ id: "bob", name: "Боб", phone: "+380", lastAt: 100 });
  for (let i = 0; i < messages; i++) {
    await v.save({ id: `m${i}`, chatId: "bob", from: i % 2 ? "bob" : "me", text: `${i}:${"я".repeat(textLength)}`, at: i, status: i % 2 ? undefined : "sent" });
  }
  return v;
}

describe("history transfer", () => {
  test("a round trip restores chats and messages", async () => {
    const src = await filled(5);
    const parts = await exportHistory(src);
    const dst = await vault();
    const progress: [number, number][] = [];
    const imp = createHistoryImporter(dst, (done, total) => progress.push([done, total]));
    for (let i = 0; i < parts.length; i++) expect(await imp.add(i, parts.length, parts[i], 1)).toBe(i === parts.length - 1);
    expect((await dst.listChats()).map((c) => c.name)).toEqual(["Боб"]);
    expect((await dst.load("bob")).map((m) => m.text)).toEqual((await src.load("bob")).map((m) => m.text));
    expect(progress.at(-1)).toEqual([parts.length, parts.length]);
  });

  test("a large history is split into parts under the chunk size", async () => {
    const src = await filled(60, 2000);
    const parts = await exportHistory(src);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.every((p) => p.length <= HISTORY_CHUNK)).toBe(true);
  });

  test("messages that arrived during the transfer are kept", async () => {
    const src = await filled(3);
    const parts = await exportHistory(src);
    const dst = await vault();
    await dst.save({ id: "m1", chatId: "bob", from: "bob", text: "свіжа версія", at: 1 });
    await dst.save({ id: "new", chatId: "bob", from: "bob", text: "нове під час перенесення", at: 50 });
    const imp = createHistoryImporter(dst, () => {});
    for (let i = 0; i < parts.length; i++) await imp.add(i, parts.length, parts[i], 1);
    const texts = (await dst.load("bob")).map((m) => m.text);
    expect(texts).toContain("свіжа версія");
    expect(texts).toContain("нове під час перенесення");
    expect(texts).toHaveLength(4);
  });

  test("parts out of order still assemble", async () => {
    const src = await filled(40, 2000);
    const parts = await exportHistory(src);
    const dst = await vault();
    const imp = createHistoryImporter(dst, () => {});
    const order = parts.map((_, i) => i).reverse();
    for (const i of order) await imp.add(i, parts.length, parts[i], 1);
    expect(await dst.load("bob")).toHaveLength(40);
  });

  test("a refused part is sent again", async () => {
    const src = await filled(2);
    let calls = 0;
    const flaky = { sendToDevice: async () => ++calls !== 1 };
    expect(await sendHistory(src, flaky, "alice", 2, () => {}, 0, undefined, 1)).toBe(true);
    expect(calls).toBe(2);
  });

  test("history goes device to device over Signal", async () => {
    const w = new World();
    const [alice1] = await w.person("alice");
    await alice1.vault.upsertChat({ id: "bob", name: "Боб", phone: "+380", lastAt: 1 });
    await alice1.vault.save({ id: "old", chatId: "bob", from: "bob", text: "стара розмова", at: 1 });
    const alice2 = await w.link(alice1);
    const ok = await sendHistory(alice1.vault, alice1.outbox, "alice", alice2.deviceId, () => {}, 0);
    expect(ok).toBe(true);
    await w.settle();
    const imp = createHistoryImporter(alice2.vault, () => {});
    for (const h of alice2.history) await imp.add(h.part, h.total, h.data, h.fromDevice);
    expect((await alice2.vault.load("bob")).map((m) => m.text)).toEqual(["стара розмова"]);
  });
});
