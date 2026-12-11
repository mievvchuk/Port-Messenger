import { describe, expect, test } from "vitest";
import { checkCommitment, commitment, randomNonce, sasCode } from "../src/crypto/linkCode.ts";

const b64 = (n: number, len = 32) => Buffer.alloc(len, n).toString("base64");
const key = b64(5, 33);

describe("link code", () => {
  test("nonces are 32 random bytes", () => {
    const a = randomNonce();
    expect(Buffer.from(a, "base64")).toHaveLength(32);
    expect(randomNonce()).not.toBe(a);
  });

  test("both sides compute the same 6-digit code", async () => {
    const c = await sasCode(key, b64(1), b64(2));
    expect(c).toMatch(/^\d{3} \d{3}$/);
    expect(await sasCode(key, b64(1), b64(2))).toBe(c);
  });

  test("the formula is pinned", async () => {
    expect(await sasCode(key, b64(1), b64(2))).toBe(PINNED);
  });

  test("a different key or nonce gives a different code", async () => {
    const c = await sasCode(key, b64(1), b64(2));
    expect(await sasCode(b64(6, 33), b64(1), b64(2))).not.toBe(c);
    expect(await sasCode(key, b64(1), b64(3))).not.toBe(c);
  });

  test("the commitment binds the key and nonce", async () => {
    const c = await commitment(key, b64(1));
    expect(await checkCommitment(c, key, b64(1))).toBe(true);
    expect(await checkCommitment(c, b64(6, 33), b64(1))).toBe(false);
    expect(await checkCommitment(c, key, b64(2))).toBe(false);
  });
});

// sha256(key ‖ nonceN ‖ nonceO), first 4 bytes big-endian mod 1e6, computed once with node:crypto
const PINNED = await (async () => {
  const { createHash } = await import("node:crypto");
  const h = createHash("sha256").update(Buffer.concat([Buffer.from(key, "base64"), Buffer.alloc(32, 1), Buffer.alloc(32, 2)])).digest();
  const n = String(h.readUInt32BE(0) % 1_000_000).padStart(6, "0");
  return `${n.slice(0, 3)} ${n.slice(3)}`;
})();
