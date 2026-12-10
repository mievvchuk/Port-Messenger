import { describe, expect, test } from "vitest";
import { openDB } from "idb";
import type { Bundle, KeysUpload, PreKey } from "@port/shared";
import { SignalStore } from "../src/crypto/store.ts";
import { SignalClient, type KeysApi } from "../src/crypto/signal.ts";
import { LocalVault } from "../src/crypto/localVault.ts";

/** In-memory stand-in for the server's key directory. */
class FakeServer {
  keys = new Map<string, { upload: KeysUpload; preKeys: PreKey[] }>();
  apiFor(userId: string): KeysApi {
    return {
      uploadKeys: async (k) => void this.keys.set(userId, { upload: k, preKeys: [...k.preKeys] }),
      uploadPreKeys: async (p) => void this.keys.get(userId)!.preKeys.push(...p),
      preKeyCount: async () => this.keys.get(userId)?.preKeys.length ?? 0,
      fetchBundle: async (target): Promise<Bundle> => {
        const e = this.keys.get(target)!;
        const preKey = e.preKeys.shift();
        return { registrationId: e.upload.registrationId, identityKey: e.upload.identityKey, signedPreKey: e.upload.signedPreKey, ...(preKey ? { preKey } : {}) };
      },
    };
  }
}

let n = 0;
async function party(server: FakeServer, id: string) {
  n += 1;
  const client = new SignalClient(await SignalStore.open(`signal-${id}-${n}`), server.apiFor(id));
  await client.ensureKeys();
  return client;
}

describe("Signal sessions", () => {
  test("first message is a PreKey message, reply is a normal message, both decrypt", async () => {
    const server = new FakeServer();
    const alice = await party(server, "alice");
    const bob = await party(server, "bob");

    const m1 = await alice.encryptFor("bob", "Привіт, Бобе!");
    expect(m1.type).toBe(3);
    expect(m1.body).not.toContain("Привіт");
    expect(await bob.decryptFrom("alice", m1.type, m1.body)).toBe("Привіт, Бобе!");

    const m2 = await bob.encryptFor("alice", "Привіт, Алісо");
    expect(m2.type).toBe(1);
    expect(await alice.decryptFrom("bob", m2.type, m2.body)).toBe("Привіт, Алісо");
  });

  test("ensureKeys uploads 100 one-time prekeys and tops up when below 20", async () => {
    const server = new FakeServer();
    const bob = await party(server, "bob");
    expect(server.keys.get("bob")!.preKeys).toHaveLength(100);
    server.keys.get("bob")!.preKeys.splice(0, 90);
    await bob.ensureKeys();
    expect(server.keys.get("bob")!.preKeys).toHaveLength(110);
    const ids = server.keys.get("bob")!.preKeys.map((p) => p.keyId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("concurrent ensureKeys on the same store uploads one consistent key set", async () => {
    const server = new FakeServer();
    const uploads: KeysUpload[] = [];
    const api = server.apiFor("carol");
    const spyApi: KeysApi = { ...api, uploadKeys: async (k) => { uploads.push(k); await api.uploadKeys(k); } };
    const name = `signal-carol-race-${Date.now()}`;
    const a = new SignalClient(await SignalStore.open(name), spyApi);
    const b = new SignalClient(await SignalStore.open(name), spyApi);
    await Promise.all([a.ensureKeys(), b.ensureKeys()]);
    expect(uploads).toHaveLength(1);
    expect(uploads[0].registrationId).toBeGreaterThan(0);
  });

  test("several messages in a row decrypt in order", async () => {
    const server = new FakeServer();
    const alice = await party(server, "alice");
    const bob = await party(server, "bob");
    const msgs = [];
    for (const t of ["один", "два", "три"]) msgs.push(await alice.encryptFor("bob", t));
    const out = [];
    for (const m of msgs) out.push(await bob.decryptFrom("alice", m.type, m.body));
    expect(out).toEqual(["один", "два", "три"]);
  });

  test("session works without one-time prekeys (signed prekey only)", async () => {
    const server = new FakeServer();
    const alice = await party(server, "alice");
    const bob = await party(server, "bob");
    server.keys.get("bob")!.preKeys = [];
    const m = await alice.encryptFor("bob", "без prekey");
    expect(await bob.decryptFrom("alice", m.type, m.body)).toBe("без prekey");
  });

  test("peer reinstalls keys: after reset the new session works and identity change is reported", async () => {
    const server = new FakeServer();
    const alice = await party(server, "alice");
    let bob = await party(server, "bob");
    const first = await alice.encryptFor("bob", "до");
    await bob.decryptFrom("alice", first.type, first.body);

    const changed: string[] = [];
    alice.onIdentityChanged((id) => changed.push(id));
    bob = await party(server, "bob"); // new device, new identity key

    await alice.resetSession("bob");
    const m = await alice.encryptFor("bob", "після");
    expect(await bob.decryptFrom("alice", m.type, m.body)).toBe("після");
    expect(changed).toEqual(["bob"]);
  });

  test("garbage ciphertext throws instead of returning text", async () => {
    const server = new FakeServer();
    const alice = await party(server, "alice");
    await party(server, "bob");
    await expect(alice.decryptFrom("bob", 1, btoa("not a real message"))).rejects.toThrow();
  });
});

describe("LocalVault", () => {
  test("stored history reads back but raw IndexedDB holds no plaintext", async () => {
    const vault = await LocalVault.open("vault-test-1");
    await vault.save({ id: "m1", chatId: "bob", from: "me", text: "секретний текст", at: 1 });
    await vault.save({ id: "m2", chatId: "bob", from: "bob", text: "відповідь", at: 2 });
    expect((await vault.load("bob")).map((m) => m.text)).toEqual(["секретний текст", "відповідь"]);

    const raw = await openDB("vault-test-1");
    const rows = await raw.getAll("messages");
    raw.close();
    const dump = JSON.stringify(rows, (_k, v) => (v instanceof ArrayBuffer || ArrayBuffer.isView(v) ? Array.from(new Uint8Array(v as ArrayBuffer)) : v));
    expect(dump).not.toContain("секретний");
    expect(rows).toHaveLength(2);
  });
});
