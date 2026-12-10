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

export const PublicUser = z.object({ id: z.string(), phone: z.string(), displayName: z.string().nullable() });
export type PublicUser = z.infer<typeof PublicUser>;

// ---- WebSocket frames ----
/** Largest group, including the sender. A group message fans out to at most this many - 1 recipients. */
export const MAX_GROUP_MEMBERS = 50;
export type BatchResult = { to: string; id?: string; error?: string };
export const ClientFrame = z.discriminatedUnion("t", [
  z.object({ t: z.literal("send"), to: z.string().max(64), type: z.number().int(), body: z.string().min(1).max(65536), clientId: z.string().max(64) }),
  z.object({ t: z.literal("ack"), id: z.string().max(64) }),
  z.object({
    t: z.literal("send_batch"),
    clientId: z.string().max(128),
    items: z.array(z.object({ to: z.string().max(64), type: z.number().int(), body: z.string().min(1).max(65536) })).min(1).max(MAX_GROUP_MEMBERS),
  }),
]);
export type ClientFrame = z.infer<typeof ClientFrame>;
export type ServerFrame =
  | { t: "ready" }
  | { t: "sent"; clientId: string; id: string }
  | { t: "sent_batch"; clientId: string; results: BatchResult[] }
  | { t: "msg"; id: string; from: string; type: number; body: string; createdAt: string }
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
