import { expect, test } from "vitest";
import type { Bundle, ClientFrame, KeysUpload, PreKey } from "@port/shared";
import { SignalStore } from "../src/crypto/store.ts";
import { MSG_RESET, SignalClient, type KeysApi } from "../src/crypto/signal.ts";
import { LocalVault } from "../src/crypto/localVault.ts";
import { createInbox, type MsgFrame } from "../src/chat/inbox.ts";

const dir = new Map<string, { upload: KeysUpload; preKeys: PreKey[] }>();
const apiFor = (id: string): KeysApi => ({
  uploadKeys: async (k) => void dir.set(id, { upload: k, preKeys: [...k.preKeys] }),
  uploadPreKeys: async (p) => void dir.get(id)!.preKeys.push(...p),
  preKeyCount: async () => dir.get(id)?.preKeys.length ?? 0,
  fetchBundle: async (t): Promise<Bundle> => {
    const e = dir.get(t)!;
    const preKey = e.preKeys.shift();
    return { registrationId: e.upload.registrationId, identityKey: e.upload.identityKey, signedPreKey: e.upload.signedPreKey, ...(preKey ? { preKey } : {}) };
  },
});

test("the same envelope delivered twice at once keeps the plaintext and sends no reset", async () => {
  const tag = Date.now();
  const alice = new SignalClient(await SignalStore.open(`in-alice-${tag}`), apiFor("alice"));
  const bob = new SignalClient(await SignalStore.open(`in-bob-${tag}`), apiFor("bob"));
  await alice.ensureKeys();
  await bob.ensureKeys();
  const vault = await LocalVault.open(`in-vault-${tag}`);
  const sent: ClientFrame[] = [];
  const inbox = createInbox({
    lockName: `inbox-bob-${tag}`, myId: "bob", signal: bob, vault, send: (f) => sent.push(f),
    ensureChat: async (id) => ({ id, name: id, phone: "", lastAt: 0 }),
    activeChat: () => undefined, onChanged: () => {},
  });

  const enc = await alice.encryptFor("bob", "тільки раз");
  const frame: MsgFrame = { t: "msg", id: "env-1", from: "alice", type: enc.type, body: enc.body, createdAt: new Date().toISOString() };
  await Promise.all([inbox.handle(frame), inbox.handle(frame)]);

  expect((await vault.load("alice")).map((m) => m.text)).toEqual(["тільки раз"]);
  expect(sent.some((f) => f.t === "send" && f.type === MSG_RESET)).toBe(false);
  expect(sent.filter((f) => f.t === "ack")).toHaveLength(2);
});
