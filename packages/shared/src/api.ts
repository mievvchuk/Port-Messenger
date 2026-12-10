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
