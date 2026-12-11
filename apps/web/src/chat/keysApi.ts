import type { DeviceBundle, DeviceInfo, DeviceMe, KeysUploadResponse, PublicUser, SignedDeviceList } from "@port/shared";
import { api } from "../api.ts";
import type { KeysApi } from "../crypto/signal.ts";

const enc = encodeURIComponent;

export const httpKeysApi: KeysApi = {
  uploadKeys: (k) => api<KeysUploadResponse>("PUT", "/api/keys", k),
  uploadPreKeys: (preKeys) => api("POST", "/api/keys/prekeys", { preKeys }),
  preKeyCount: async () => (await api<{ count: number }>("GET", "/api/keys/count")).count,
  deviceMe: () => api<DeviceMe>("GET", "/api/devices/me"),
  deviceSecret: () => api<{ secret: string }>("POST", "/api/devices/secret"),
  fetchBundle: (userId, deviceId) => api<DeviceBundle>("GET", `/api/keys/bundle/${enc(userId)}/${deviceId}`),
  fetchDeviceList: (userId) => api<SignedDeviceList | null>("GET", `/api/devices/list/${enc(userId)}`),
  publishDeviceList: (s) => api("PUT", "/api/devices/list", s),
};

export const listMyDevices = () => api<DeviceInfo[]>("GET", "/api/devices");
export const lookupUser = (phone: string) => api<PublicUser>("GET", `/api/users/lookup?phone=${enc(phone)}`);
export const getUser = (id: string) => api<PublicUser>("GET", `/api/users/${enc(id)}`);
