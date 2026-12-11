import type { LinkStatus } from "@port/shared";
import { checkCommitment, commitment, randomNonce, sasCode } from "../crypto/linkCode.ts";

/** The server calls of the linking handshake (see apps/server/src/devices/link.ts). */
export interface LinkApi {
  request(commitment: string): Promise<{ id: string }>;
  status(id: string): Promise<LinkStatus>;
  nonce(id: string, nonceO: string): Promise<void>;
  reveal(id: string, identityKey: string, nonceN: string): Promise<void>;
  reject(id: string): Promise<void>;
}

export type LinkOutcome = "done" | "rejected" | "expired" | "cancelled";

/**
 * New device: commits to its identity key, waits for an existing device's nonce, reveals the key,
 * shows the 6-digit code (`onCode`) and polls until the old device links it, rejects it, or time runs out.
 */
export async function runNewDevice(
  api: LinkApi, identityKey: string, onCode: (code: string) => void,
  opts: { pollMs?: number; signal?: AbortSignal } = {},
): Promise<LinkOutcome> {
  const nonceN = randomNonce();
  const { id } = await api.request(await commitment(identityKey, nonceN));
  let revealed = false;
  for (;;) {
    if (opts.signal?.aborted) return "cancelled";
    const s = await api.status(id);
    if (s.state === "done" || s.state === "rejected" || s.state === "expired") return s.state;
    if (s.state === "nonce" && !revealed && s.nonceO) {
      await api.reveal(id, identityKey, nonceN);
      revealed = true;
      onCode(await sasCode(identityKey, nonceN, s.nonceO));
    }
    await new Promise((r) => setTimeout(r, opts.pollMs ?? 2000));
  }
}

export type LinkAnswer = { ok: true; code: string; identityKey: string } | { ok: false; reason: "bad_commitment" | "key_mismatch" };

/**
 * Existing device: answers a link request with its nonce, waits for the reveal, checks it against the
 * commitment and against the key the new device registered, and returns the code to compare.
 */
export async function answerLink(
  api: LinkApi,
  req: { id: string; deviceId: number; commitment: string },
  waitReveal: (id: string) => Promise<{ identityKey: string; nonceN: string }>,
  registeredKey: (deviceId: number) => Promise<string | undefined>,
): Promise<LinkAnswer> {
  const nonceO = randomNonce();
  await api.nonce(req.id, nonceO);
  const { identityKey, nonceN } = await waitReveal(req.id);
  if (!(await checkCommitment(req.commitment, identityKey, nonceN))) return { ok: false, reason: "bad_commitment" };
  if ((await registeredKey(req.deviceId)) !== identityKey) return { ok: false, reason: "key_mismatch" };
  return { ok: true, code: await sasCode(identityKey, nonceN, nonceO), identityKey };
}
