import { z } from "zod";

export const HealthResponse = z.object({ ok: z.literal(true) });
export type HealthResponse = z.infer<typeof HealthResponse>;

export const RequestCodeBody = z.object({ phone: z.string().min(3).max(32) });
export const VerifyCodeBody = z.object({ phone: z.string().min(3).max(32), code: z.string().regex(/^\d{6}$/) });
export const VerifyCodeResponse = z.object({ status: z.enum(["ok", "2fa_required"]), isNew: z.boolean() });
export type VerifyCodeResponse = z.infer<typeof VerifyCodeResponse>;

export const ProfileBody = z.object({ displayName: z.string().trim().min(1).max(64) });

export const MeResponse = z.object({
  id: z.string(),
  phone: z.string(),
  displayName: z.string().nullable(),
  twoFactorEnabled: z.boolean(),
  recoveryEmail: z.string().nullable(),
});
export type MeResponse = z.infer<typeof MeResponse>;

export type ApiError = { error: string };

// ---- Signal keys (all binary values are base64) ----
const B64 = z.string().min(1).max(512).regex(/^[A-Za-z0-9+/]+=*$/);
export const PreKey = z.object({ keyId: z.number().int().nonnegative(), publicKey: B64 });
export type PreKey = z.infer<typeof PreKey>;
export const SignedPreKey = PreKey.extend({ signature: B64 });
export const KeysUpload = z.object({
  registrationId: z.number().int().positive(),
  identityKey: B64,
  signedPreKey: SignedPreKey,
  preKeys: z.array(PreKey).max(200),
  /** Human-readable device name, e.g. "Chrome на Windows". */
  name: z.string().trim().min(1).max(64),
  /** After logging out and back in, proves this browser is the device it was before. */
  device: z.object({ deviceId: z.number().int().positive(), secret: B64 }).optional(),
});
export type KeysUpload = z.infer<typeof KeysUpload>;
export const PreKeysUpload = z.object({ preKeys: z.array(PreKey).min(1).max(200) });
export const Bundle = z.object({
  registrationId: z.number(),
  identityKey: z.string(),
  signedPreKey: SignedPreKey,
  preKey: PreKey.optional(),
});
export type Bundle = z.infer<typeof Bundle>;
/** `secret` is returned once, when the device is created; the browser keeps it to rebind after a re-login. */
export type KeysUploadResponse = { deviceId: number; active: boolean; secret?: string };

// ---- Devices ----
export const MAX_DEVICES = 5;
const DeviceId = z.number().int().positive();
export const DeviceEntry = z.object({ deviceId: DeviceId, identityKey: B64, name: z.string().min(1).max(64), addedAt: z.number().int().nonnegative() });
export type DeviceEntry = z.infer<typeof DeviceEntry>;
export const DeviceList = z.object({
  userId: z.string().min(1).max(64),
  version: z.number().int().positive(),
  devices: z.array(DeviceEntry).min(1).max(MAX_DEVICES)
    .refine((ds) => new Set(ds.map((d) => d.deviceId)).size === ds.length, "duplicate_device"),
});
export type DeviceList = z.infer<typeof DeviceList>;
export const SignedDeviceList = z.object({ list: DeviceList, signerDeviceId: DeviceId, signature: B64 });
export type SignedDeviceList = z.infer<typeof SignedDeviceList>;

/** The exact bytes a device list signature covers: fixed key order, devices sorted by id. */
export function canonicalDeviceList(l: DeviceList): string {
  const devices = [...l.devices]
    .sort((a, b) => a.deviceId - b.deviceId)
    .map((d) => ({ deviceId: d.deviceId, identityKey: d.identityKey, name: d.name, addedAt: d.addedAt }));
  return JSON.stringify({ userId: l.userId, version: l.version, devices });
}

export type DeviceBundle = Bundle & { deviceId: number };
export type DeviceMe = { deviceId: number | null; active: boolean; otherActive: number };
export type DeviceInfo = { deviceId: number; name: string; identityKey: string; createdAt: string; lastSeenAt: string | null; active: boolean };
export const LinkRequestBody = z.object({ commitment: B64 });
export const LinkNonceBody = z.object({ nonceO: B64 });
export const LinkRevealBody = z.object({ identityKey: B64, nonceN: B64 });
export type LinkState = "waiting" | "nonce" | "revealed" | "done" | "rejected" | "expired";
export type LinkStatus = { id: string; state: LinkState; nonceO?: string };

export const PublicUser = z.object({ id: z.string(), phone: z.string(), displayName: z.string().nullable() });
export type PublicUser = z.infer<typeof PublicUser>;

// ---- WebSocket frames ----
/** Largest group, including the sender. A group message fans out to at most this many - 1 recipients. */
export const MAX_GROUP_MEMBERS = 50;
/** Largest batch: (MAX_GROUP_MEMBERS - 1) people x MAX_DEVICES devices + my own other devices. */
export const MAX_BATCH = 256;
export type BatchResult = { to: string; device: number; id?: string; error?: string };
export const ClientFrame = z.discriminatedUnion("t", [
  z.object({ t: z.literal("send"), to: z.string().max(64), device: DeviceId, type: z.number().int(), body: z.string().min(1).max(65536), clientId: z.string().max(64) }),
  z.object({ t: z.literal("ack"), id: z.string().max(64) }),
  z.object({
    t: z.literal("send_batch"),
    clientId: z.string().max(128),
    items: z.array(z.object({ to: z.string().max(64), device: DeviceId, type: z.number().int(), body: z.string().min(1).max(65536) })).min(1).max(MAX_BATCH),
  }),
]);
export type ClientFrame = z.infer<typeof ClientFrame>;
export type ServerFrame =
  | { t: "ready" }
  | { t: "sent"; clientId: string; id: string }
  | { t: "sent_batch"; clientId: string; results: BatchResult[] }
  | { t: "msg"; id: string; from: string; fromDevice: number; type: number; body: string; createdAt: string }
  | { t: "link_request"; id: string; deviceId: number; name: string; commitment: string }
  | { t: "link_reveal"; id: string; identityKey: string; nonceN: string }
  | { t: "devices_changed" }
  | { t: "error"; clientId?: string; error: string };

// ---- Two-factor authentication ----
export const PASSWORD_MIN = 8;
const Email = z.email().max(254);
export const EmailBody = z.object({ email: Email });
export const EnableTwoFactorBody = z.object({ password: z.string().max(256), email: Email, emailCode: z.string().regex(/^\d{6}$/) });
export const PasswordBody = z.object({ password: z.string().max(256) });
export const ChangeEmailBody = EnableTwoFactorBody;
export const ResetConfirmBody = z.object({ code: z.string().regex(/^\d{6}$/), newPassword: z.string().max(256) });
export const ResetRequestResponse = z.object({ emailHint: z.string() });
export type ResetRequestResponse = z.infer<typeof ResetRequestResponse>;
