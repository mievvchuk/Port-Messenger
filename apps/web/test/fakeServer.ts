import type { DeviceBundle, DeviceMe, KeysUpload, KeysUploadResponse, PreKey, SignedDeviceList } from "@port/shared";
import { ApiError } from "../src/api.ts";
import type { KeysApi } from "../src/crypto/signal.ts";

type Device = { deviceId: number; upload: KeysUpload; preKeys: PreKey[]; secret: string; active: boolean };

/** In-memory stand-in for the server's device directory (keys, signed lists, device secrets). */
export class FakeServer {
  users = new Map<string, Device[]>();
  lists = new Map<string, SignedDeviceList>();
  /** Set to make the next publish fail with a version conflict. */
  conflictOnce = false;

  devices(userId: string) {
    let d = this.users.get(userId);
    if (!d) this.users.set(userId, (d = []));
    return d;
  }
  device(userId: string, deviceId: number) {
    return this.devices(userId).find((d) => d.deviceId === deviceId);
  }

  /** One browser session of `userId`; a fresh call is a fresh login. */
  apiFor(userId: string): KeysApi & { session: { deviceId: number | null } } {
    const session = { deviceId: null as number | null };
    const mine = () => {
      if (session.deviceId === null) throw new ApiError(400, "no_device");
      return this.device(userId, session.deviceId)!;
    };
    return {
      session,
      uploadKeys: async (k): Promise<KeysUploadResponse> => {
        if (session.deviceId === null && k.device) {
          const d = this.device(userId, k.device.deviceId);
          if (!d || d.secret !== k.device.secret) throw new ApiError(400, "bad_device_secret");
          session.deviceId = d.deviceId;
        }
        if (session.deviceId !== null) {
          const d = mine();
          d.upload = k;
          d.preKeys = [...k.preKeys];
          return { deviceId: d.deviceId, active: d.active };
        }
        const all = this.devices(userId);
        const deviceId = all.length + 1;
        const secret = btoa(`secret-${userId}-${deviceId}`);
        all.push({ deviceId, upload: k, preKeys: [...k.preKeys], secret, active: !all.some((d) => d.active) });
        session.deviceId = deviceId;
        return { deviceId, active: all[deviceId - 1].active, secret };
      },
      uploadPreKeys: async (p) => void mine().preKeys.push(...p),
      preKeyCount: async () => mine().preKeys.length,
      deviceMe: async (): Promise<DeviceMe> => ({
        deviceId: session.deviceId,
        active: session.deviceId !== null && mine().active,
        otherActive: this.devices(userId).filter((d) => d.active && d.deviceId !== session.deviceId).length,
      }),
      deviceSecret: async () => ({ secret: mine().secret }),
      fetchBundle: async (target, deviceId): Promise<DeviceBundle> => {
        const e = this.device(target, deviceId);
        if (!e) throw new ApiError(404, "not_found");
        const preKey = e.preKeys.shift();
        return { deviceId, registrationId: e.upload.registrationId, identityKey: e.upload.identityKey, signedPreKey: e.upload.signedPreKey, ...(preKey ? { preKey } : {}) };
      },
      fetchDeviceList: async (target) => this.lists.get(target) ?? null,
      publishDeviceList: async (s) => {
        const cur = this.lists.get(userId);
        if (this.conflictOnce || s.list.version !== (cur?.list.version ?? 0) + 1) {
          this.conflictOnce = false;
          throw new ApiError(409, "version_conflict");
        }
        this.lists.set(userId, s);
        for (const d of this.devices(userId)) d.active = s.list.devices.some((x) => x.deviceId === d.deviceId);
      },
    };
  }
}
