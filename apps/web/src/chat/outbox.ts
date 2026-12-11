import type { BatchResult, ClientFrame, DeviceEntry, ServerFrame } from "@port/shared";
import type { SignalClient } from "../crypto/signal.ts";
import type { DeviceDirectory } from "../crypto/directory.ts";
import { encodeContent, type Content } from "./content.ts";
import { groupChatId, type GroupState } from "./groups.ts";

export type SendStatus = "sending" | "sent" | "partial" | "failed";

export interface OutboxDeps {
  signal: Pick<SignalClient, "encryptFor" | "deviceId">;
  directory: Pick<DeviceDirectory, "devicesOf">;
  myId: string;
  send: (f: ClientFrame) => void;
  onStatus: (msgId: string, status: SendStatus) => void;
}

type Item = { to: string; device: number; type: number; body: string };
type Reply = BatchResult[] | "error";

/**
 * Encrypts and sends messages. Every message is encrypted separately for every device of every
 * recipient (client-side fan-out over pairwise Signal sessions), plus a "sent" copy for my own
 * other devices, and goes out as one batch. If the server says a recipient's device set changed
 * (`stale_devices`), the signed device list is refetched and that recipient is retried once.
 */
export function createOutbox(d: OutboxDeps) {
  const waiting = new Map<string, (r: Reply) => void>();

  function batch(clientId: string, items: Item[]): Promise<Reply> {
    if (items.length === 0) return Promise.resolve([]);
    return new Promise((resolve) => {
      waiting.set(clientId, resolve);
      d.send({ t: "send_batch", clientId, items });
    });
  }

  /** Encrypts `payload` for each listed device of `to`; devices that fail are left out (the server will call the set stale). */
  async function encryptForDevices(to: string, devices: DeviceEntry[], payload: string): Promise<Item[]> {
    const items: Item[] = [];
    for (const dev of devices) {
      if (to === d.myId && dev.deviceId === d.signal.deviceId) continue;
      try {
        const enc = await d.signal.encryptFor(to, dev.deviceId, payload, dev.identityKey || undefined);
        items.push({ to, device: dev.deviceId, ...enc });
      } catch {
        // no keys for this device (yet): leave it out
      }
    }
    return items;
  }

  /** Sends to whole accounts; returns the accounts that could not be reached. */
  async function fanOut(msgId: string, targets: Map<string, string>): Promise<Set<string>> {
    const failed = new Set<string>();
    const items: Item[] = [];
    for (const [to, payload] of targets) {
      let got = await encryptForDevices(to, await d.directory.devicesOf(to), payload);
      if (got.length === 0 && to !== d.myId) got = await encryptForDevices(to, await d.directory.devicesOf(to, { refresh: true }), payload);
      if (got.length === 0 && to !== d.myId) failed.add(to);
      items.push(...got);
    }

    let reply = await batch(msgId, items);
    if (reply === "error") return new Set([...targets.keys()]);
    const stale = new Set(reply.filter((r) => r.error === "stale_devices").map((r) => r.to));
    if (stale.size > 0) {
      const retry: Item[] = [];
      for (const to of stale) retry.push(...(await encryptForDevices(to, await d.directory.devicesOf(to, { refresh: true }), targets.get(to)!)));
      const second = await batch(`${msgId}#retry`, retry);
      if (second === "error") for (const to of stale) failed.add(to);
      else reply = [...reply.filter((r) => !stale.has(r.to)), ...second];
      for (const to of stale) if (!reply.some((r) => r.to === to)) failed.add(to);
    }
    for (const r of reply) if (r.error) failed.add(r.to);
    return failed;
  }

  async function deliver(msgId: string, people: string[], convo: string, content: Content): Promise<void> {
    try {
      const payload = encodeContent(content);
      const targets = new Map(people.map((p) => [p, payload] as const));
      targets.set(d.myId, encodeContent({ k: "sent", to: convo, inner: content }));
      const failed = await fanOut(msgId, targets);
      const failedPeople = people.filter((p) => failed.has(p)).length;
      d.onStatus(msgId, people.length === 0 || failedPeople === 0 ? "sent" : failedPeople < people.length ? "partial" : "failed");
    } catch {
      d.onStatus(msgId, "failed");
    }
  }

  const sendDirect = (userId: string, content: Content, msgId: string) => deliver(msgId, [userId], userId, content);

  const sendGroup = (group: GroupState, content: Content, msgId: string) =>
    deliver(msgId, group.members.filter((m) => m.id !== d.myId).map((m) => m.id), groupChatId(group.id), content);

  /** Sends to exactly one device (history transfer to a device I just linked). Resolves true when the server took it. */
  async function sendToDevice(userId: string, deviceId: number, content: Content, identityKey?: string): Promise<boolean> {
    const clientId = crypto.randomUUID();
    const enc = await d.signal.encryptFor(userId, deviceId, encodeContent(content), identityKey);
    const reply = await new Promise<Reply>((resolve) => {
      waiting.set(clientId, resolve);
      d.send({ t: "send", to: userId, device: deviceId, clientId, ...enc });
    });
    return reply !== "error";
  }

  function handleFrame(f: ServerFrame): void {
    if (f.t !== "sent" && f.t !== "sent_batch" && f.t !== "error") return;
    const resolve = f.clientId ? waiting.get(f.clientId) : undefined;
    if (!resolve) return;
    waiting.delete(f.clientId!);
    resolve(f.t === "error" ? "error" : f.t === "sent" ? [] : f.results);
  }

  return { sendDirect, sendGroup, sendToDevice, handleFrame };
}
