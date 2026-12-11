import { describe, expect, test } from "vitest";
import { openDB } from "idb";
import type { KeysUpload } from "@port/shared";
import { FakeServer } from "./fakeServer.ts";
import { SignalStore } from "../src/crypto/store.ts";
import { SignalClient, type KeysApi } from "../src/crypto/signal.ts";
import { LocalVault } from "../src/crypto/localVault.ts";

let n = 0;
/** A new browser (device) of `id`. */
async function party(server: FakeServer, id: string) {
  n += 1;
  const client = new SignalClient(await SignalStore.open(`signal-${id}-${n}`), server.apiFor(id));
  await client.ensureKeys("Тест");
  return client;
}

describe("Signal sessions", () => {
  test("first message is a PreKey message, reply is a normal message, both decrypt", async () => {
    const server = new FakeServer();
    const alice = await party(server, "alice");
    const bob = await party(server, "bob");

    const m1 = await alice.encryptFor("bob", 1, "Привіт, Бобе!");
    expect(m1.type).toBe(3);
    expect(m1.body).not.toContain("Привіт");
    expect(await bob.decryptFrom("alice", 1, m1.type, m1.body)).toBe("Привіт, Бобе!");

    const m2 = await bob.encryptFor("alice", 1, "Привіт, Алісо");
    expect(m2.type).toBe(1);
    expect(await alice.decryptFrom("bob", 1, m2.type, m2.body)).toBe("Привіт, Алісо");
  });

  test("ensureKeys uploads 100 one-time prekeys and tops up when below 20", async () => {
    const server = new FakeServer();
    const bob = await party(server, "bob");
    const dev = server.device("bob", 1)!;
    expect(dev.preKeys).toHaveLength(100);
    dev.preKeys.splice(0, 90);
    await bob.ensureKeys("Тест");
    expect(dev.preKeys).toHaveLength(110);
    const ids = dev.preKeys.map((p) => p.keyId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("concurrent ensureKeys on the same store uploads one consistent key set", async () => {
    const server = new FakeServer();
    const uploads: KeysUpload[] = [];
    const api = server.apiFor("carol");
    const spyApi: KeysApi = { ...api, uploadKeys: async (k) => { uploads.push(k); return api.uploadKeys(k); } };
    const name = `signal-carol-race-${Date.now()}`;
    const a = new SignalClient(await SignalStore.open(name), spyApi);
    const b = new SignalClient(await SignalStore.open(name), spyApi);
    await Promise.all([a.ensureKeys("Тест"), b.ensureKeys("Тест")]);
    expect(uploads).toHaveLength(1);
    expect(uploads[0].registrationId).toBeGreaterThan(0);
  });

  test("several messages in a row decrypt in order", async () => {
    const server = new FakeServer();
    const alice = await party(server, "alice");
    const bob = await party(server, "bob");
    const msgs = [];
    for (const t of ["один", "два", "три"]) msgs.push(await alice.encryptFor("bob", 1, t));
    const out = [];
    for (const m of msgs) out.push(await bob.decryptFrom("alice", 1, m.type, m.body));
    expect(out).toEqual(["один", "два", "три"]);
  });

  test("session works without one-time prekeys (signed prekey only)", async () => {
    const server = new FakeServer();
    const alice = await party(server, "alice");
    const bob = await party(server, "bob");
    server.device("bob", 1)!.preKeys = [];
    const m = await alice.encryptFor("bob", 1, "без prekey");
    expect(await bob.decryptFrom("alice", 1, m.type, m.body)).toBe("без prekey");
  });

  test("each of bob's devices decrypts only its own copy", async () => {
    const server = new FakeServer();
    const alice = await party(server, "alice");
    const bob1 = await party(server, "bob");
    const bob2 = await party(server, "bob");
    expect([bob1.deviceId, bob2.deviceId]).toEqual([1, 2]);
    const c1 = await alice.encryptFor("bob", 1, "для першого");
    const c2 = await alice.encryptFor("bob", 2, "для другого");
    expect(await bob1.decryptFrom("alice", 1, c1.type, c1.body)).toBe("для першого");
    expect(await bob2.decryptFrom("alice", 1, c2.type, c2.body)).toBe("для другого");
    await expect(bob2.decryptFrom("alice", 1, c1.type, c1.body)).rejects.toThrow();
  });

  test("a bundle whose key differs from the signed list is refused", async () => {
    const server = new FakeServer();
    const alice = await party(server, "alice");
    await party(server, "bob");
    await expect(alice.encryptFor("bob", 1, "x", btoa("not bob's key"))).rejects.toThrow("identity_mismatch");
  });

  test("peer device reinstalls keys: after reset the new session works and the change is reported", async () => {
    const server = new FakeServer();
    const alice = await party(server, "alice");
    const bob = await party(server, "bob");
    const first = await alice.encryptFor("bob", 1, "до");
    await bob.decryptFrom("alice", 1, first.type, first.body);

    const changed: string[] = [];
    alice.onIdentityChanged((id, device) => changed.push(`${id}.${device}`));
    // same device id, new identity (as if the server rebound device 1 to fresh keys)
    const fresh = new SignalClient(await SignalStore.open(`signal-bob-fresh-${Date.now()}`), server.apiFor("bob"));
    await fresh.ensureKeys("Тест");
    server.device("bob", 1)!.upload = server.device("bob", 2)!.upload;
    server.device("bob", 1)!.preKeys = server.device("bob", 2)!.preKeys;

    await alice.resetSession("bob", 1);
    const m = await alice.encryptFor("bob", 1, "після");
    expect(await fresh.decryptFrom("alice", 1, m.type, m.body)).toBe("після");
    expect(changed).toEqual(["bob.1"]);
  });

  test("a v0.2.0 browser without a stored device id learns it and gets a secret", async () => {
    const server = new FakeServer();
    const store = await SignalStore.open(`signal-legacy-${Date.now()}`);
    const api = server.apiFor("dan");
    const c = new SignalClient(store, api);
    await c.ensureKeys("Тест");
    await store.putKv("deviceId", undefined);
    await store.putKv("deviceSecret", undefined);
    const again = new SignalClient(store, api);
    expect(await again.ensureKeys("Тест")).toEqual({ deviceId: 1, active: true });
    expect(await store.getKv("deviceSecret")).toBe(server.device("dan", 1)!.secret);
  });

  test("after logging out and back in the browser rebinds to the same device", async () => {
    const server = new FakeServer();
    const store = await SignalStore.open(`signal-relogin-${Date.now()}`);
    await new SignalClient(store, server.apiFor("eve")).ensureKeys("Тест");
    const relogin = new SignalClient(store, server.apiFor("eve")); // new session, no device yet
    expect(await relogin.ensureKeys("Тест")).toEqual({ deviceId: 1, active: true });
    expect(server.devices("eve")).toHaveLength(1);
  });

  test("garbage ciphertext throws instead of returning text", async () => {
    const server = new FakeServer();
    const alice = await party(server, "alice");
    await party(server, "bob");
    await expect(alice.decryptFrom("bob", 1, 1, btoa("not a real message"))).rejects.toThrow();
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
