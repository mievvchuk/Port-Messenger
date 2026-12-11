import libsignal, { type KeyPairType } from "@privacyresearch/libsignal-protocol-typescript";
import { canonicalDeviceList, type DeviceEntry, type DeviceList, type SignedDeviceList } from "@port/shared";
import { b64ToBuf, bufToB64 } from "./encoding.ts";

type AsyncCurve = { calculateSignature(priv: ArrayBuffer, msg: ArrayBuffer): Promise<ArrayBuffer>; verifySignature(pub: ArrayBuffer, msg: ArrayBuffer, sig: ArrayBuffer): Promise<boolean> };
let curve: Promise<AsyncCurve> | undefined;
/** Node gets the factory as the default export; Vite's CommonJS interop nests it one level deeper. */
const factory = (typeof libsignal === "function" ? libsignal : (libsignal as unknown as { default: typeof libsignal }).default);
const getCurve = () => (curve ??= factory().then((l) => l.Curve.async as unknown as AsyncCurve));

const bytes = (l: DeviceList) => new TextEncoder().encode(canonicalDeviceList(l)).buffer as ArrayBuffer;

/** XEdDSA over the canonical list, with the signing device's identity key. */
export async function signDeviceList(list: DeviceList, signerDeviceId: number, identity: KeyPairType): Promise<SignedDeviceList> {
  const sig = await (await getCurve()).calculateSignature(identity.privKey, bytes(list));
  return { list, signerDeviceId, signature: bufToB64(sig) };
}

/**
 * True if the signer is one of the listed devices and the signature is valid under its key.
 * (libsignal's verifySignature throws on a bad signature and returns false on a good one.)
 */
export async function verifyDeviceList(s: SignedDeviceList): Promise<boolean> {
  const signer = s.list.devices.find((d) => d.deviceId === s.signerDeviceId);
  if (!signer) return false;
  try {
    const invalid = await (await getCurve()).verifySignature(b64ToBuf(signer.identityKey), bytes(s.list), b64ToBuf(s.signature));
    return invalid === false;
  } catch {
    return false;
  }
}

export type ListVerdict = {
  kind: "first" | "same" | "changed" | "reset" | "rejected";
  added: DeviceEntry[];
  removed: DeviceEntry[];
};

const sameDevice = (a: DeviceEntry, b: DeviceEntry) => a.deviceId === b.deviceId && a.identityKey === b.identityKey;

/**
 * Decides whether to trust a contact's newly fetched device list, given the last one accepted.
 * A change is trusted quietly only if a device already vouched for signed it; anything else
 * (all devices replaced after an account reset) is accepted but reported as a reset.
 */
export async function judgeDeviceList(prev: SignedDeviceList | undefined, next: SignedDeviceList, expectedUserId: string): Promise<ListVerdict> {
  const none = { added: [], removed: [] };
  if (next.list.userId !== expectedUserId || !(await verifyDeviceList(next))) return { kind: "rejected", ...none };
  if (!prev) return { kind: "first", added: next.list.devices, removed: [] };
  const added = next.list.devices.filter((d) => !prev.list.devices.some((p) => sameDevice(p, d)));
  const removed = prev.list.devices.filter((p) => !next.list.devices.some((d) => sameDevice(p, d)));
  const signer = next.list.devices.find((d) => d.deviceId === next.signerDeviceId)!;
  // A reset starts a fresh list at version 1, so an unknown signer is judged before versions.
  // It is never trusted quietly: the UI shows the same warning as a changed safety key.
  if (!prev.list.devices.some((p) => sameDevice(p, signer))) return { kind: "reset", added, removed };
  if (next.list.version < prev.list.version) return { kind: "rejected", ...none };
  if (next.list.version === prev.list.version) {
    return { kind: canonicalDeviceList(next.list) === canonicalDeviceList(prev.list) ? "same" : "rejected", ...none };
  }
  return { kind: "changed", added, removed };
}
