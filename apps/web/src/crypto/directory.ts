import type { DeviceEntry, SignedDeviceList } from "@port/shared";
import { ApiError } from "../api.ts";
import { judgeDeviceList, signDeviceList, verifyDeviceList, type ListVerdict } from "./deviceList.ts";
import { bufToB64 } from "./encoding.ts";
import type { KeysApi, SignalClient } from "./signal.ts";
import type { SignalStore } from "./store.ts";

/** Stand-in for an account that has not published a list yet (v0.2.0): device 1, key unverified. */
export const LEGACY_DEVICE: DeviceEntry = { deviceId: 1, identityKey: "", name: "", addedAt: 0 };
const PUBLISH_ATTEMPTS = 3;

export interface DirectoryDeps {
  api: KeysApi;
  store: SignalStore;
  signal: Pick<SignalClient, "deviceId" | "identity">;
  myId: string;
  /** This device's name for the list, e.g. "Chrome на Windows". */
  myName: string;
  /** Every accepted or refused change to someone's device list (for chat notes and warnings). */
  onVerdict?: (userId: string, v: ListVerdict) => void;
}

/** Knows which devices each account has, trusting only lists signed by a device already vouched for. */
export class DeviceDirectory {
  constructor(private d: DirectoryDeps) {}

  private cached(userId: string) {
    return this.d.store.getKv<SignedDeviceList>(`list:${userId}`);
  }

  /** Devices of `userId` from the last accepted list; fetches and judges a new one on `refresh` or first use. */
  async devicesOf(userId: string, opts: { refresh?: boolean } = {}): Promise<DeviceEntry[]> {
    const cached = await this.cached(userId);
    if (cached && !opts.refresh) return cached.list.devices;
    const fetched = await this.d.api.fetchDeviceList(userId);
    if (!fetched) return cached?.list.devices ?? [LEGACY_DEVICE];
    const verdict = await judgeDeviceList(cached, fetched, userId);
    if (verdict.kind !== "same") this.d.onVerdict?.(userId, verdict);
    if (verdict.kind === "rejected") return cached?.list.devices ?? [];
    await this.d.store.putKv(`list:${userId}`, fetched);
    return fetched.list.devices;
  }

  /** This device as it appears (or will appear) in my list. */
  async selfEntry(): Promise<DeviceEntry> {
    const identityKey = bufToB64((await this.d.signal.identity()).pubKey);
    const listed = (await this.cached(this.d.myId))?.list.devices.find((x) => x.deviceId === this.d.signal.deviceId && x.identityKey === identityKey);
    return listed ?? { deviceId: this.d.signal.deviceId, identityKey, name: this.d.myName, addedAt: Date.now() };
  }

  /**
   * Publishes the next version of my own list, signed by this device: the current list (or a new one
   * with just me) plus `add` minus `remove`. Retries when another device of mine published first.
   */
  async publishOwn(change: { add?: DeviceEntry; remove?: number }): Promise<SignedDeviceList> {
    for (let attempt = 1; ; attempt++) {
      const current = await this.d.api.fetchDeviceList(this.d.myId);
      const base = current && (await verifyDeviceList(current)) ? current.list.devices : [];
      const me = await this.selfEntry();
      let devices = base.some((x) => x.deviceId === me.deviceId) ? base : [...base, me];
      if (change.add) devices = [...devices.filter((x) => x.deviceId !== change.add!.deviceId), change.add];
      if (change.remove !== undefined && change.remove !== me.deviceId) devices = devices.filter((x) => x.deviceId !== change.remove);
      const list = { userId: this.d.myId, version: (current?.list.version ?? 0) + 1, devices: devices.sort((a, b) => a.deviceId - b.deviceId) };
      const signed = await signDeviceList(list, me.deviceId, await this.d.signal.identity());
      try {
        await this.d.api.publishDeviceList(signed);
        await this.d.store.putKv(`list:${this.d.myId}`, signed);
        return signed;
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 409) || attempt >= PUBLISH_ATTEMPTS) throw e;
      }
    }
  }
}
