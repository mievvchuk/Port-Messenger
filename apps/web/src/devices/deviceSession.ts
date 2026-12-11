import type { LinkStatus } from "@port/shared";
import { api } from "../api.ts";
import { SignalStore } from "../crypto/store.ts";
import { SignalClient } from "../crypto/signal.ts";
import { DeviceDirectory } from "../crypto/directory.ts";
import type { ListVerdict } from "../crypto/deviceList.ts";
import { bufToB64 } from "../crypto/encoding.ts";
import { httpKeysApi } from "../chat/keysApi.ts";
import { deviceName } from "./deviceName.ts";
import type { LinkApi } from "./linkFlow.ts";

export type DeviceSession = Awaited<ReturnType<typeof openDevice>>;

/**
 * Opens this browser's keys, registers or rebinds it as a device and builds the device directory.
 * `onVerdict` can be set later (the chat vault opens after this).
 */
export async function openDevice(myId: string) {
  const store = await SignalStore.open(`signal-${myId}`);
  const signal = new SignalClient(store, httpKeysApi);
  const name = deviceName(navigator.userAgent);
  const { deviceId, active } = await signal.ensureKeys(name);
  const session = {
    store, signal, deviceId, active, name,
    identityKey: bufToB64((await signal.identity()).pubKey),
    onVerdict: undefined as ((userId: string, v: ListVerdict) => void) | undefined,
    directory: undefined as unknown as DeviceDirectory,
  };
  session.directory = new DeviceDirectory({
    api: httpKeysApi, store, signal, myId, myName: name,
    onVerdict: (u, v) => session.onVerdict?.(u, v),
  });
  return session;
}

/** First device of an account (or one migrated from v0.2.0): publish a list with just this device. */
export async function publishFirstList(s: DeviceSession, myId: string) {
  if (!(await httpKeysApi.fetchDeviceList(myId))) await s.directory.publishOwn({});
}

export const httpLinkApi: LinkApi = {
  request: (commitment) => api<{ id: string }>("POST", "/api/devices/link", { commitment }),
  status: (id) => api<LinkStatus>("GET", `/api/devices/link/${encodeURIComponent(id)}`),
  nonce: (id, nonceO) => api("POST", `/api/devices/link/${encodeURIComponent(id)}/nonce`, { nonceO }),
  reveal: (id, identityKey, nonceN) => api("POST", `/api/devices/link/${encodeURIComponent(id)}/reveal`, { identityKey, nonceN }),
  reject: (id) => api("POST", `/api/devices/link/${encodeURIComponent(id)}/reject`),
};

/** Disconnects every other device and makes this one the account's only device. */
export async function resetToThisDevice(s: DeviceSession) {
  await api("POST", "/api/devices/reset");
  await s.directory.publishOwn({});
}
