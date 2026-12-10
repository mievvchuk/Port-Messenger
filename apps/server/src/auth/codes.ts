import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import type { Db } from "../db.ts";
import { tooMany } from "../http.ts";

export type CodePurpose = "login" | "email_verify" | "password_reset";

export const CODE_TTL_MS = 5 * 60_000;
export const MAX_ATTEMPTS = 5;
const RESEND_INTERVAL_MS = 60_000;
const MAX_PER_HOUR = 5;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Creates a fresh 6-digit code, stores only its hash. Throws 429 when sent too often. */
export async function issueCode(db: Db, target: string, purpose: CodePurpose): Promise<string> {
  const hourAgo = new Date(Date.now() - 3_600_000);
  const recent = await db.verificationCode.findMany({
    where: { target, purpose, createdAt: { gt: hourAgo } },
    orderBy: { createdAt: "desc" },
  });
  if (recent.length >= MAX_PER_HOUR) throw tooMany();
  if (recent[0] && Date.now() - recent[0].createdAt.getTime() < RESEND_INTERVAL_MS) throw tooMany();

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await db.verificationCode.create({
    data: { target, purpose, codeHash: sha256(code), expiresAt: new Date(Date.now() + CODE_TTL_MS) },
  });
  return code;
}

/**
 * Checks the latest code. Each guess atomically reserves one of MAX_ATTEMPTS before comparing,
 * so parallel guesses cannot exceed the limit; a correct code is consumed exactly once.
 */
export async function verifyCode(db: Db, target: string, purpose: CodePurpose, code: string): Promise<boolean> {
  const row = await db.verificationCode.findFirst({
    where: { target, purpose },
    orderBy: { createdAt: "desc" },
  });
  if (!row || row.expiresAt.getTime() < Date.now()) return false;

  const reserved = await db.verificationCode.updateMany({
    where: { id: row.id, attempts: { lt: MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (reserved.count === 0) return false;
  if (!timingSafeEqual(Buffer.from(row.codeHash), Buffer.from(sha256(code)))) return false;

  const consumed = await db.verificationCode.deleteMany({ where: { id: row.id } });
  if (consumed.count === 0) return false;
  await db.verificationCode.deleteMany({ where: { target, purpose } });
  return true;
}
