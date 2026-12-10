import {
  KeyHelper, SessionBuilder, SessionCipher, SignalProtocolAddress,
} from "@privacyresearch/libsignal-protocol-typescript";
import type { Bundle, KeysUpload, PreKey } from "@port/shared";
import { b64ToBuf, bufToB64 } from "./encoding.ts";
import type { SignalStore } from "./store.ts";

export interface KeysApi {
  uploadKeys(k: KeysUpload): Promise<void>;
  uploadPreKeys(p: PreKey[]): Promise<void>;
  preKeyCount(): Promise<number>;
  fetchBundle(userId: string): Promise<Bundle>;
}

export const PREKEY_BATCH = 100;
export const PREKEY_MIN = 20;
const DEVICE_ID = 1;
const SIGNED_PREKEY_ID = 1;

/** Message types on the wire: 3 = PreKeyWhisper (session setup), 1 = Whisper, 0 = session reset request. */
export const MSG_RESET = 0;

export class SignalClient {
  private listeners = new Set<(userId: string) => void>();
  private locks = new Map<string, Promise<unknown>>();

  constructor(private store: SignalStore, private api: KeysApi) {
    store.onIdentityChange = (userId) => this.listeners.forEach((l) => l(userId));
  }

  onIdentityChanged(cb: (userId: string) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Generates keys on first run and keeps the server stocked with one-time prekeys. */
  ensureKeys(): Promise<void> {
    return this.store.runExclusive(() => this.ensureKeysUnlocked());
  }

  private async ensureKeysUnlocked(): Promise<void> {
    let identity = await this.store.getIdentityKeyPair();
    if (!identity) {
      identity = await KeyHelper.generateIdentityKeyPair();
      await this.store.putKv("identityKey", identity);
      await this.store.putKv("registrationId", KeyHelper.generateRegistrationId());
      const signed = await KeyHelper.generateSignedPreKey(identity, SIGNED_PREKEY_ID);
      await this.store.storeSignedPreKey(SIGNED_PREKEY_ID, signed.keyPair);
      await this.store.putKv("signedPreKey", { keyId: signed.keyId, publicKey: bufToB64(signed.keyPair.pubKey), signature: bufToB64(signed.signature) });
    }
    if (!(await this.store.getKv<boolean>("uploaded"))) {
      await this.api.uploadKeys({
        registrationId: (await this.store.getLocalRegistrationId())!,
        identityKey: bufToB64(identity.pubKey),
        signedPreKey: (await this.store.getKv("signedPreKey"))!,
        preKeys: await this.generatePreKeys(PREKEY_BATCH),
      });
      await this.store.putKv("uploaded", true);
      return;
    }
    if ((await this.api.preKeyCount()) < PREKEY_MIN) {
      await this.api.uploadPreKeys(await this.generatePreKeys(PREKEY_BATCH));
    }
  }

  private async generatePreKeys(count: number): Promise<PreKey[]> {
    const start = (await this.store.getKv<number>("nextPreKeyId")) ?? 1;
    const out: PreKey[] = [];
    for (let id = start; id < start + count; id++) {
      const pk = await KeyHelper.generatePreKey(id);
      await this.store.storePreKey(id, pk.keyPair);
      out.push({ keyId: id, publicKey: bufToB64(pk.keyPair.pubKey) });
    }
    await this.store.putKv("nextPreKeyId", start + count);
    return out;
  }

  /** Serializes operations per peer so ratchet state is never updated concurrently. */
  private withLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(userId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.locks.set(userId, next);
    return next;
  }

  encryptFor(userId: string, plaintext: string): Promise<{ type: number; body: string }> {
    return this.withLock(userId, async () => {
      const address = new SignalProtocolAddress(userId, DEVICE_ID);
      const cipher = new SessionCipher(this.store, address);
      if (!(await cipher.hasOpenSession())) {
        const b = await this.api.fetchBundle(userId);
        await new SessionBuilder(this.store, address).processPreKey({
          registrationId: b.registrationId,
          identityKey: b64ToBuf(b.identityKey),
          signedPreKey: { keyId: b.signedPreKey.keyId, publicKey: b64ToBuf(b.signedPreKey.publicKey), signature: b64ToBuf(b.signedPreKey.signature) },
          ...(b.preKey ? { preKey: { keyId: b.preKey.keyId, publicKey: b64ToBuf(b.preKey.publicKey) } } : {}),
        });
      }
      const msg = await cipher.encrypt(new TextEncoder().encode(plaintext).buffer);
      return { type: msg.type, body: btoa(msg.body!) };
    });
  }

  decryptFrom(userId: string, type: number, body: string): Promise<string> {
    return this.withLock(userId, async () => {
      const cipher = new SessionCipher(this.store, new SignalProtocolAddress(userId, DEVICE_ID));
      const binary = atob(body);
      const plain = type === 3
        ? await cipher.decryptPreKeyWhisperMessage(binary, "binary")
        : await cipher.decryptWhisperMessage(binary, "binary");
      return new TextDecoder().decode(plain);
    });
  }

  /** Drops the session so the next message starts fresh from the peer's current bundle. */
  resetSession(userId: string): Promise<void> {
    return this.withLock(userId, () => this.store.removeSession(new SignalProtocolAddress(userId, DEVICE_ID).toString()));
  }
}
