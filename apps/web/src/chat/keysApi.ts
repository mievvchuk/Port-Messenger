import type { Bundle, PublicUser } from "@port/shared";
import { api } from "../api.ts";
import type { KeysApi } from "../crypto/signal.ts";

export const httpKeysApi: KeysApi = {
  uploadKeys: (k) => api("PUT", "/api/keys", k),
  uploadPreKeys: (preKeys) => api("POST", "/api/keys/prekeys", { preKeys }),
  preKeyCount: async () => (await api<{ count: number }>("GET", "/api/keys/count")).count,
  fetchBundle: (userId) => api<Bundle>("GET", `/api/keys/bundle/${encodeURIComponent(userId)}`),
};

export const lookupUser = (phone: string) => api<PublicUser>("GET", `/api/users/lookup?phone=${encodeURIComponent(phone)}`);
export const getUser = (id: string) => api<PublicUser>("GET", `/api/users/${encodeURIComponent(id)}`);
