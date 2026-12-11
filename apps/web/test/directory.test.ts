import { describe, expect, test } from "vitest";
import { SignalStore } from "../src/crypto/store.ts";
import { SignalClient } from "../src/crypto/signal.ts";
import { DeviceDirectory } from "../src/crypto/directory.ts";
import type { ListVerdict } from "../src/crypto/deviceList.ts";
import { FakeServer } from "./fakeServer.ts";

let n = 0;
/** A device of `userId` with its own store, Signal client and directory. */
async function device(server: FakeServer, userId: string) {
  n += 1;
  const store = await SignalStore.open(`dir-${userId}-${n}-${Date.now()}`);
  const signal = new SignalClient(store, server.apiFor(userId));
  await signal.ensureKeys(`Браузер ${n}`);
  const verdicts: [string, ListVerdict][] = [];
  const directory = new DeviceDirectory({ api: server.apiFor(userId), store, signal, myId: userId, myName: `Браузер ${n}`, onVerdict: (u, v) => verdicts.push([u, v]) });
  return { signal, directory, verdicts };
}

describe("device directory", () => {
  test("the first device publishes a list of itself; others see it", async () => {
    const server = new FakeServer();
    const bob = await device(server, "bob");
    const signed = await bob.directory.publishOwn({});
    expect(signed.list).toMatchObject({ userId: "bob", version: 1 });
    const alice = await device(server, "alice");
    expect((await alice.directory.devicesOf("bob")).map((d) => d.deviceId)).toEqual([1]);
    expect(alice.verdicts.map(([u, v]) => [u, v.kind])).toEqual([["bob", "first"]]);
  });

  test("a linked device shows up after a refresh as a change", async () => {
    const server = new FakeServer();
    const bob1 = await device(server, "bob");
    await bob1.directory.publishOwn({});
    const alice = await device(server, "alice");
    await alice.directory.devicesOf("bob");
    const bob2 = await device(server, "bob");
    await bob1.directory.publishOwn({ add: await bob2.directory.selfEntry() });

    expect((await alice.directory.devicesOf("bob")).map((d) => d.deviceId)).toEqual([1]); // cached
    expect((await alice.directory.devicesOf("bob", { refresh: true })).map((d) => d.deviceId)).toEqual([1, 2]);
    const last = alice.verdicts.at(-1)![1];
    expect(last.kind).toBe("changed");
    expect(last.added.map((d) => d.deviceId)).toEqual([2]);
  });

  test("a forged list keeps the previous devices and is reported as rejected", async () => {
    const server = new FakeServer();
    const bob = await device(server, "bob");
    const signed = await bob.directory.publishOwn({});
    const alice = await device(server, "alice");
    await alice.directory.devicesOf("bob");
    server.lists.set("bob", { ...signed, list: { ...signed.list, version: 2, devices: [...signed.list.devices, { ...signed.list.devices[0], deviceId: 9 }] } });
    expect((await alice.directory.devicesOf("bob", { refresh: true })).map((d) => d.deviceId)).toEqual([1]);
    expect(alice.verdicts.at(-1)![1].kind).toBe("rejected");
  });

  test("publishOwn retries on a version conflict and can remove a device", async () => {
    const server = new FakeServer();
    const bob1 = await device(server, "bob");
    await bob1.directory.publishOwn({});
    const bob2 = await device(server, "bob");
    await bob1.directory.publishOwn({ add: await bob2.directory.selfEntry() });
    server.conflictOnce = true;
    const s = await bob1.directory.publishOwn({ remove: 2 });
    expect(s.list.version).toBe(3);
    expect(s.list.devices.map((d) => d.deviceId)).toEqual([1]);
  });

  test("a user without a list yet is treated as an unverified device 1", async () => {
    const server = new FakeServer();
    await device(server, "carol");
    const alice = await device(server, "alice");
    expect(await alice.directory.devicesOf("carol")).toEqual([{ deviceId: 1, identityKey: "", name: "", addedAt: 0 }]);
  });
});
