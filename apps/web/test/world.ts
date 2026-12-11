import type { BatchResult, ClientFrame, ServerFrame } from "@port/shared";
import { SignalStore } from "../src/crypto/store.ts";
import { SignalClient } from "../src/crypto/signal.ts";
import { LocalVault } from "../src/crypto/localVault.ts";
import { DeviceDirectory } from "../src/crypto/directory.ts";
import type { ListVerdict } from "../src/crypto/deviceList.ts";
import { createInbox } from "../src/chat/inbox.ts";
import { createOutbox } from "../src/chat/outbox.ts";
import { FakeServer } from "./fakeServer.ts";

export type Party = Awaited<ReturnType<World["device"]>>;

/**
 * People with one or more devices, a fake key directory and a relay that checks device sets
 * the way the real server does (stale_devices when a batch misses or names a wrong device).
 */
export class World {
  server = new FakeServer();
  parties = new Map<string, Party>();
  seq = 0;

  /** A new device of `userId`. The first device of a person publishes its list; later ones must be linked. */
  async device(userId: string) {
    const tag = `${userId}-${Date.now()}-${Math.random()}`;
    const store = await SignalStore.open(`w-s-${tag}`);
    const api = this.server.apiFor(userId);
    const signal = new SignalClient(store, api);
    const { deviceId, active } = await signal.ensureKeys(`Браузер ${userId}`);
    const vault = await LocalVault.open(`w-v-${tag}`);
    const verdicts: [string, ListVerdict][] = [];
    const directory = new DeviceDirectory({ api, store, signal, myId: userId, myName: `Браузер ${userId}.${deviceId}`, onVerdict: (u, v) => verdicts.push([u, v]) });
    const statuses = new Map<string, string>();
    const delivered: Promise<void>[] = [];
    const history: { part: number; total: number; data: string; fromDevice: number }[] = [];
    const route = (f: ClientFrame) => this.route(userId, deviceId, f);
    const outbox = createOutbox({ signal, directory, myId: userId, send: route, onStatus: (msgId, s) => statuses.set(msgId, s) });
    const inbox = createInbox({
      lockName: `w-inbox-${tag}`, myId: userId, signal, directory, vault, send: route,
      ensureChat: async (uid) => (await vault.getChat(uid)) ?? { id: uid, name: uid, phone: "", lastAt: 0 },
      activeChat: () => undefined, onChanged: () => {},
      onHistory: async (part, total, data, fromDevice) => void history.push({ part, total, data, fromDevice }),
    });
    if (active) await directory.publishOwn({});
    const p = { userId, deviceId, signal, directory, vault, outbox, inbox, statuses, delivered, verdicts, history };
    this.parties.set(`${userId}.${deviceId}`, p);
    return p;
  }

  /** A person's first device plus `extra` more devices linked by it. */
  async person(userId: string, extra = 0) {
    const first = await this.device(userId);
    const all = [first];
    for (let i = 0; i < extra; i++) all.push(await this.link(first));
    return all;
  }

  /** A new device of the same person, vouched for by `by`. */
  async link(by: Party) {
    const d = await this.device(by.userId);
    await by.directory.publishOwn({ add: await d.directory.selfEntry() });
    return d;
  }

  private activeDevices(userId: string) {
    return this.server.devices(userId).filter((d) => d.active).map((d) => d.deviceId);
  }

  private push(from: string, fromDevice: number, to: string, device: number, type: number, body: string): string {
    const id = `e${++this.seq}`;
    const target = this.parties.get(`${to}.${device}`)!;
    target.delivered.push(target.inbox.handle({ t: "msg", id, from, fromDevice, type, body, createdAt: new Date().toISOString() }));
    return id;
  }

  /** Delivers client frames like the server would. */
  route(from: string, fromDevice: number, f: ClientFrame) {
    const sender = this.parties.get(`${from}.${fromDevice}`)!;
    let reply: ServerFrame | undefined;
    if (f.t === "send_batch") {
      const results: BatchResult[] = [];
      const verdict = new Map<string, string | null>();
      for (const to of new Set(f.items.map((i) => i.to))) {
        const want = this.activeDevices(to).filter((d) => !(to === from && d === fromDevice));
        const named = new Set(f.items.filter((i) => i.to === to).map((i) => i.device));
        verdict.set(to, want.length === 0 ? "unknown_recipient" : want.length === named.size && want.every((d) => named.has(d)) ? null : "stale_devices");
      }
      for (const i of f.items) {
        const error = verdict.get(i.to);
        results.push(error ? { to: i.to, device: i.device, error } : { to: i.to, device: i.device, id: this.push(from, fromDevice, i.to, i.device, i.type, i.body) });
      }
      reply = { t: "sent_batch", clientId: f.clientId, results };
    } else if (f.t === "send") {
      reply = this.activeDevices(f.to).includes(f.device)
        ? { t: "sent", clientId: f.clientId, id: this.push(from, fromDevice, f.to, f.device, f.type, f.body) }
        : { t: "error", clientId: f.clientId, error: "unknown_recipient" };
    }
    if (reply) queueMicrotask(() => sender.outbox.handleFrame(reply!));
  }

  /** Waits until every delivered envelope (and the replies they cause) has been processed. */
  async settle() {
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 5));
      for (const p of this.parties.values()) await Promise.all(p.delivered);
    }
  }
}

export const member = (id: string) => ({ id, name: id, phone: `+${id}` });
