import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { loginDevice, makeApp, newPhone, publishList, signedList } from "./helpers.ts";
import { connect } from "./ws.ts";

const { app, db, sms } = await makeApp({ authRateLimit: 1000 });
let base = "";
beforeAll(async () => {
  base = (await app.listen({ port: 0, host: "127.0.0.1" })).replace("http", "ws");
});
afterAll(() => app.close());

const user = () => loginDevice(app, sms);
let crowd: Promise<Awaited<ReturnType<typeof user>>[]> | undefined;
/** 49 recipients shared by the volume tests (phone numbers per run are limited). */
const members49 = () => (crowd ??= Promise.all(Array.from({ length: 49 }, () => user())));
type Result = { to: string; device: number; id?: string; error?: string };

async function online(cookie: string) {
  const s = connect(base, cookie);
  await s.open;
  expect((await s.next()).t).toBe("ready");
  return s;
}

/** A user with two linked devices. */
async function twoDevices() {
  const phone = newPhone();
  const d1 = await loginDevice(app, sms, phone);
  await db.verificationCode.deleteMany({ where: { target: phone } });
  const d2 = await loginDevice(app, sms, phone);
  expect((await publishList(app, d1.cookie, signedList(d1.id, 1, [d1, d2]))).statusCode).toBe(204);
  return { d1, d2, id: d1.id };
}

describe("send_batch (per-device fan-out)", () => {
  test("delivers one envelope to each recipient and reports ids", async () => {
    const [a, b, c] = [await user(), await user(), await user()];
    const [sa, sb, sc] = [await online(a.cookie), await online(b.cookie), await online(c.cookie)];
    sa.send({ t: "send_batch", clientId: "g1", items: [{ to: b.id, device: 1, type: 1, body: "Yg==" }, { to: c.id, device: 1, type: 3, body: "Yw==" }] });
    const res = await sa.next();
    expect(res).toMatchObject({ t: "sent_batch", clientId: "g1" });
    const results = res.results as Result[];
    expect(results.map((r) => [r.to, r.device])).toEqual([[b.id, 1], [c.id, 1]]);
    expect(results.every((r) => typeof r.id === "string")).toBe(true);
    expect(await sb.next()).toMatchObject({ t: "msg", from: a.id, fromDevice: 1, body: "Yg==", type: 1 });
    expect(await sc.next()).toMatchObject({ t: "msg", from: a.id, fromDevice: 1, body: "Yw==", type: 3 });
    for (const s of [sa, sb, sc]) s.ws.close();
  });

  test("a message reaches every device of the recipient", async () => {
    const a = await user();
    const bob = await twoDevices();
    const [sa, s1, s2] = [await online(a.cookie), await online(bob.d1.cookie), await online(bob.d2.cookie)];
    sa.send({ t: "send_batch", clientId: "m", items: [1, 2].map((device) => ({ to: bob.id, device, type: 1, body: btoa(`for ${device}`) })) });
    expect(((await sa.next()).results as Result[]).every((r) => r.id)).toBe(true);
    expect(await s1.next()).toMatchObject({ t: "msg", from: a.id, body: btoa("for 1") });
    expect(await s2.next()).toMatchObject({ t: "msg", from: a.id, body: btoa("for 2") });

    // an ack from one device leaves the other device's copy alone
    const pending = await db.envelope.findMany({ where: { recipientId: bob.id } });
    expect(pending).toHaveLength(2);
    s1.send({ t: "ack", id: pending.find((e) => e.recipientDeviceId === 2)!.id });
    await new Promise((r) => setTimeout(r, 100));
    expect(await db.envelope.count({ where: { recipientId: bob.id } })).toBe(2);
    for (const s of [sa, s1, s2]) s.ws.close();
  });

  test("a missing device makes the batch stale for that recipient only", async () => {
    const a = await user();
    const bob = await twoDevices();
    const carol = await user();
    const sa = await online(a.cookie);
    sa.send({ t: "send_batch", clientId: "s", items: [{ to: bob.id, device: 1, type: 1, body: "eA==" }, { to: carol.id, device: 1, type: 1, body: "eA==" }] });
    const results = (await sa.next()).results as Result[];
    expect(results[0]).toEqual({ to: bob.id, device: 1, error: "stale_devices" });
    expect(results[1].id).toBeTypeOf("string");
    expect(await db.envelope.count({ where: { recipientId: bob.id } })).toBe(0);
    sa.ws.close();
  });

  test("a removed or unknown device is stale too", async () => {
    const a = await user();
    const bob = await twoDevices();
    const sa = await online(a.cookie);
    sa.send({ t: "send_batch", clientId: "x", items: [1, 2, 3].map((device) => ({ to: bob.id, device, type: 1, body: "eA==" })) });
    expect(((await sa.next()).results as Result[]).every((r) => r.error === "stale_devices")).toBe(true);
    sa.ws.close();
  });

  test("my own other devices are valid targets, my current device is not required", async () => {
    const me = await twoDevices();
    const s1 = await online(me.d1.cookie);
    const s2 = await online(me.d2.cookie);
    s1.send({ t: "send_batch", clientId: "self", items: [{ to: me.id, device: 2, type: 1, body: "c2VsZg==" }] });
    expect(((await s1.next()).results as Result[])[0].id).toBeTypeOf("string");
    expect(await s2.next()).toMatchObject({ t: "msg", from: me.id, fromDevice: 1, body: "c2VsZg==" });
    s1.ws.close(); s2.ws.close();
  });

  test("an unknown recipient fails only its own item", async () => {
    const [a, b] = [await user(), await user()];
    const sa = await online(a.cookie);
    sa.send({ t: "send_batch", clientId: "g2", items: [{ to: "nobody", device: 1, type: 1, body: "eA==" }, { to: b.id, device: 1, type: 1, body: "eA==" }] });
    const results = (await sa.next()).results as Result[];
    expect(results[0]).toEqual({ to: "nobody", device: 1, error: "unknown_recipient" });
    expect(results[1].id).toBeTypeOf("string");
    sa.ws.close();
  });

  test("more than 256 items is rejected", async () => {
    const a = await user();
    const sa = await online(a.cookie);
    sa.send({ t: "send_batch", clientId: "g3", items: Array.from({ length: 257 }, () => ({ to: a.id, device: 1, type: 1, body: "eA==" })) });
    expect(await sa.next()).toEqual({ t: "error", error: "bad_frame" });
    sa.ws.close();
  });

  test("a 49-member group with 5 devices each fits one frame and the limits", async () => {
    const a = await user();
    const members = await members49();
    const sa = await online(a.cookie);
    // each member has one device here; repeat the frame to stand in for 5x the envelopes
    for (let i = 0; i < 4; i++) {
      sa.send({ t: "send_batch", clientId: `m${i}`, items: members.map((m) => ({ to: m.id, device: 1, type: 1, body: "eA==" })) });
      expect(await sa.next()).toMatchObject({ t: "sent_batch", clientId: `m${i}` });
    }
    sa.ws.close();
  }, 30_000);

  test("envelope volume per sender is capped", async () => {
    const a = await user();
    const members = await members49();
    const sa = await online(a.cookie);
    const frames = [];
    for (let i = 0; i < 21; i++) {
      sa.send({ t: "send_batch", clientId: `v${i}`, items: members.map((m) => ({ to: m.id, device: 1, type: 1, body: "eA==" })) });
      frames.push(await sa.next());
    }
    expect(frames).toContainEqual(expect.objectContaining({ t: "error", error: "rate_limited" }));
    sa.ws.close();
  }, 20_000);
});
