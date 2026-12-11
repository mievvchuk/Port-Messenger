import { describe, expect, test } from "vitest";
import { KeyHelper, type KeyPairType } from "@privacyresearch/libsignal-protocol-typescript";
import type { DeviceEntry, DeviceList, SignedDeviceList } from "@port/shared";
import { judgeDeviceList, signDeviceList, verifyDeviceList } from "../src/crypto/deviceList.ts";
import { bufToB64 } from "../src/crypto/encoding.ts";

const keys = await Promise.all([1, 2, 3].map(() => KeyHelper.generateIdentityKeyPair()));
const entry = (deviceId: number, k: KeyPairType = keys[deviceId - 1]): DeviceEntry =>
  ({ deviceId, identityKey: bufToB64(k.pubKey), name: `Пристрій ${deviceId}`, addedAt: 1000 + deviceId });
const list = (version: number, ids: number[], userId = "alice"): DeviceList => ({ userId, version, devices: ids.map((i) => entry(i)) });
const sign = (l: DeviceList, by: number) => signDeviceList(l, by, keys[by - 1]);

describe("device list signatures", () => {
  test("a signed list verifies, a tampered one does not", async () => {
    const s = await sign(list(1, [1, 2]), 1);
    expect(await verifyDeviceList(s)).toBe(true);
    const tampered: SignedDeviceList = { ...s, list: { ...s.list, devices: [s.list.devices[0], { ...s.list.devices[1], name: "Чужий" }] } };
    expect(await verifyDeviceList(tampered)).toBe(false);
  });

  test("a signer outside the list is rejected", async () => {
    const s = await signDeviceList(list(1, [1]), 2, keys[1]);
    expect(await verifyDeviceList(s)).toBe(false);
  });

  test("a signature by another key under the signer's id is rejected", async () => {
    const s = await signDeviceList(list(1, [1, 2]), 1, keys[2]);
    expect(await verifyDeviceList(s)).toBe(false);
  });
});

describe("judging a contact's new list", () => {
  test("the first list is accepted as first", async () => {
    expect((await judgeDeviceList(undefined, await sign(list(1, [1]), 1), "alice")).kind).toBe("first");
  });

  test("a new device signed by a known device is a change with that device added", async () => {
    const prev = await sign(list(1, [1]), 1);
    const v = await judgeDeviceList(prev, await sign(list(2, [1, 2]), 1), "alice");
    expect(v.kind).toBe("changed");
    expect(v.added.map((d) => d.deviceId)).toEqual([2]);
    expect(v.removed).toEqual([]);
  });

  test("a removal signed by a remaining known device lists the removed device", async () => {
    const prev = await sign(list(2, [1, 2]), 1);
    const v = await judgeDeviceList(prev, await sign(list(3, [2]), 2), "alice");
    expect(v.kind).toBe("changed");
    expect(v.removed.map((d) => d.deviceId)).toEqual([1]);
  });

  test("a list signed by a device the contact never vouched for is a reset", async () => {
    const prev = await sign(list(2, [1, 2]), 1);
    const v = await judgeDeviceList(prev, await sign(list(1, [3]), 3), "alice");
    expect(v.kind).toBe("reset");
  });

  test("a signer known by id but with a different key is a reset", async () => {
    const prev = await sign(list(1, [1]), 1);
    const forged = { userId: "alice", version: 2, devices: [entry(1, keys[2])] };
    expect((await judgeDeviceList(prev, await signDeviceList(forged, 1, keys[2]), "alice")).kind).toBe("reset");
  });

  test("an older version is rejected, the same version must be identical", async () => {
    const prev = await sign(list(3, [1, 2]), 1);
    expect((await judgeDeviceList(prev, await sign(list(2, [1]), 1), "alice")).kind).toBe("rejected");
    expect((await judgeDeviceList(prev, await sign(list(3, [1, 2]), 2), "alice")).kind).toBe("same");
    expect((await judgeDeviceList(prev, await sign(list(3, [1]), 1), "alice")).kind).toBe("rejected");
  });

  test("a list for another user or with a bad signature is rejected", async () => {
    expect((await judgeDeviceList(undefined, await sign(list(1, [1], "bob"), 1), "alice")).kind).toBe("rejected");
    const s = await sign(list(1, [1]), 1);
    expect((await judgeDeviceList(undefined, { ...s, signature: bufToB64(new Uint8Array(64).buffer) }, "alice")).kind).toBe("rejected");
  });
});
