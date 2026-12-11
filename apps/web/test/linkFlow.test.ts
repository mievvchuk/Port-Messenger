import { describe, expect, test } from "vitest";
import type { LinkStatus } from "@port/shared";
import { answerLink, runNewDevice, type LinkApi } from "../src/devices/linkFlow.ts";
import { deviceName } from "../src/devices/deviceName.ts";

const key = Buffer.alloc(33, 5).toString("base64");

/** The server's side of one link request, shared by both devices. */
function fakeServer() {
  const r = { id: "L1", state: "waiting" as LinkStatus["state"], commitment: "", nonceO: undefined as string | undefined, identityKey: "", nonceN: "" };
  const revealed: ((x: { identityKey: string; nonceN: string }) => void)[] = [];
  const api: LinkApi = {
    request: async (commitment) => { r.commitment = commitment; return { id: r.id }; },
    status: async () => ({ id: r.id, state: r.state, ...(r.nonceO ? { nonceO: r.nonceO } : {}) }),
    nonce: async (_id, nonceO) => { r.nonceO = nonceO; r.state = "nonce"; },
    reveal: async (_id, identityKey, nonceN) => { Object.assign(r, { identityKey, nonceN, state: "revealed" }); revealed.forEach((f) => f({ identityKey, nonceN })); },
    reject: async () => { r.state = "rejected"; },
  };
  const waitReveal = () => new Promise<{ identityKey: string; nonceN: string }>((res) => (r.identityKey ? res(r) : revealed.push(res)));
  return { r, api, waitReveal };
}

describe("linking a device", () => {
  test("both sides show the same code", async () => {
    const s = fakeServer();
    let newCode = "";
    const done = runNewDevice(s.api, key, (c) => { newCode = c; }, { pollMs: 5 });
    await new Promise((r) => setTimeout(r, 20));
    const old = await answerLink(s.api, { id: "L1", deviceId: 2, commitment: s.r.commitment }, s.waitReveal, async () => key);
    await new Promise((r) => setTimeout(r, 30));
    expect(old).toMatchObject({ ok: true, identityKey: key });
    expect(old.ok && old.code).toBe(newCode);
    expect(newCode).toMatch(/^\d{3} \d{3}$/);
    s.r.state = "done";
    expect(await done).toBe("done");
  });

  test("a substituted key fails the commitment check", async () => {
    const s = fakeServer();
    void runNewDevice(s.api, key, () => {}, { pollMs: 5 });
    await new Promise((r) => setTimeout(r, 20));
    const swapped = { ...s.api, reveal: async () => {} };
    const fakeReveal = () => Promise.resolve({ identityKey: Buffer.alloc(33, 6).toString("base64"), nonceN: Buffer.alloc(32, 1).toString("base64") });
    expect(await answerLink(swapped, { id: "L1", deviceId: 2, commitment: s.r.commitment }, fakeReveal, async () => key)).toEqual({ ok: false, reason: "bad_commitment" });
  });

  test("a key that differs from the registered device is refused", async () => {
    const s = fakeServer();
    void runNewDevice(s.api, key, () => {}, { pollMs: 5 });
    await new Promise((r) => setTimeout(r, 20));
    const r = await answerLink(s.api, { id: "L1", deviceId: 2, commitment: s.r.commitment }, s.waitReveal, async () => Buffer.alloc(33, 9).toString("base64"));
    expect(r).toEqual({ ok: false, reason: "key_mismatch" });
  });

  test("a rejected request stops with rejected", async () => {
    const s = fakeServer();
    const done = runNewDevice(s.api, key, () => {}, { pollMs: 5 });
    await new Promise((r) => setTimeout(r, 20));
    await s.api.reject("L1");
    expect(await done).toBe("rejected");
  });
});

describe("device names", () => {
  test.each([
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "Chrome на Windows"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0", "Edge на Windows"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", "Firefox на Linux"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", "Safari на iPhone"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", "Safari на Mac"],
    ["Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36", "Chrome на Android"],
    ["curl/8.0", "Браузер"],
  ])("%s", (ua, name) => expect(deviceName(ua)).toBe(name));
});
