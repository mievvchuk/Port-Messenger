import { b64ToBuf, bufToB64 } from "./encoding.ts";

/**
 * Short authentication string for linking a new device.
 * The new device first commits to its identity key (commitment = sha256(key ‖ nonceN)), only then
 * learns the old device's nonceO, and finally reveals key and nonceN. Because the key is fixed before
 * nonceO is known, a server in the middle cannot search for a substitute key with the same 6 digits.
 */

const concat = (...parts: string[]) => {
  const bufs = parts.map((p) => new Uint8Array(b64ToBuf(p)));
  const out = new Uint8Array(bufs.reduce((n, b) => n + b.length, 0));
  let o = 0;
  for (const b of bufs) { out.set(b, o); o += b.length; }
  return out.buffer;
};

const sha256 = async (...parts: string[]) => new Uint8Array(await crypto.subtle.digest("SHA-256", concat(...parts)));

export const randomNonce = () => bufToB64(crypto.getRandomValues(new Uint8Array(32)).buffer);

export const commitment = async (identityKey: string, nonceN: string) => bufToB64((await sha256(identityKey, nonceN)).buffer as ArrayBuffer);

export const checkCommitment = async (c: string, identityKey: string, nonceN: string) => (await commitment(identityKey, nonceN)) === c;

/** "123 456": the first 4 bytes of sha256(key ‖ nonceN ‖ nonceO) as a big-endian integer, mod 10^6. */
export async function sasCode(identityKey: string, nonceN: string, nonceO: string): Promise<string> {
  const h = await sha256(identityKey, nonceN, nonceO);
  const n = String(new DataView(h.buffer).getUint32(0) % 1_000_000).padStart(6, "0");
  return `${n.slice(0, 3)} ${n.slice(3)}`;
}
