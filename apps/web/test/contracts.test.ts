import { describe, expect, test } from "vitest";
import { ClientFrame, DeviceList, MAX_BATCH, canonicalDeviceList } from "@port/shared";

const key = (n: number) => Buffer.alloc(33, n).toString("base64");
const dev = (deviceId: number) => ({ deviceId, identityKey: key(deviceId), name: `Пристрій ${deviceId}`, addedAt: 1000 + deviceId });

describe("device list contracts", () => {
  test("canonical form ignores device order and key order", () => {
    const a = { userId: "u1", version: 2, devices: [dev(1), dev(2)] };
    const d2 = dev(2);
    const b = { devices: [{ addedAt: d2.addedAt, name: d2.name, identityKey: d2.identityKey, deviceId: 2 }, dev(1)], version: 2, userId: "u1" };
    expect(canonicalDeviceList(b)).toBe(canonicalDeviceList(a));
    expect(canonicalDeviceList(a)).toBe(JSON.stringify(a));
  });

  test("a list holds at most 5 unique devices", () => {
    expect(() => DeviceList.parse({ userId: "u", version: 1, devices: [1, 2, 3, 4, 5, 6].map(dev) })).toThrow();
    expect(() => DeviceList.parse({ userId: "u", version: 1, devices: [dev(1), dev(1)] })).toThrow();
    expect(DeviceList.parse({ userId: "u", version: 1, devices: [1, 2, 3, 4, 5].map(dev) }).devices).toHaveLength(5);
  });

  test("a batch carries up to 256 per-device items", () => {
    const items = (n: number) => Array.from({ length: n }, (_, i) => ({ to: "u", device: i + 1, type: 1, body: "x" }));
    expect(MAX_BATCH).toBe(256);
    expect(ClientFrame.parse({ t: "send_batch", clientId: "c", items: items(256) }).t).toBe("send_batch");
    expect(() => ClientFrame.parse({ t: "send_batch", clientId: "c", items: items(257) })).toThrow();
  });
});
