import {
  KeyHelper, SessionBuilder, SessionCipher, SignalProtocolAddress,
} from "@privacyresearch/libsignal-protocol-typescript";
import type { KeyPairType } from "@privacyresearch/libsignal-protocol-typescript";
import type { DeviceBundle, DeviceMe, KeysUpload, KeysUploadResponse, PreKey, SignedDeviceList } from "@port/shared";
import { ApiError } from "../api.ts";
import { b64ToBuf, bufToB64, sameBytes } from "./encoding.ts";
import type { SignalStore } from "./store.ts";
import { withLock } from "./locks.ts";

export interface KeysApi {
  uploadKeys(k: KeysUpload): Promise<KeysUploadResponse>;
  uploadPreKeys(p: PreKey[]): Promise<void>;
  preKeyCount(): Promise<number>;
  deviceMe(): Promise<DeviceMe>;
  /** Asks for a secret for a device migrated from v0.2.0 (fails if it already has one). */
  deviceSecret(): Promise<{ secret: string }>;
  fetchBundle(userId: string, deviceId: number): Promise<DeviceBundle>;
  fetchDeviceList(userId: string): Promise<SignedDeviceList | null>;
  publishDeviceList(s: SignedDeviceList): Promise<void>;
}

export const PREKEY_BATCH = 100;
export const PREKEY_MIN = 20;
const SIGNED_PREKEY_ID = 1;

/** Message types on the wire: 3 = PreKeyWhisper (session setup), 1 = Whisper, 0 = session reset request. */
export const MSG_RESET = 0;

export class SignalClient {
  private listeners = new Set<(userId: string, deviceId: number) => void>();
  private myDevice = 0;

  constructor(private store: SignalStore, private api: KeysApi) {
    store.onIdentityChange = (userId, deviceId) => this.listeners.forEach((l) => l(userId, deviceId));
  }

  /** This browser's device id (valid after ensureKeys). */
  get deviceId(): number {
    return this.myDevice;
  }

  async identity(): Promise<KeyPairType> {
    return (await this.store.getIdentityKeyPair())!;
  }

  onIdentityChanged(cb: (userId: string, deviceId: number) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /**
   * Generates keys on first run, registers this browser as a device (or rebinds to it after a
   * re-login, using the device secret) and keeps the server stocked with one-time prekeys.
   */
  ensureKeys(name: string): Promise<{ deviceId: number; active: boolean }> {
    return this.store.runExclusive(() => this.ensureKeysUnlocked(name));
  }

  private async ensureKeysUnlocked(name: string): Promise<{ deviceId: number; active: boolean }> {
    let identity = await this.store.getIdentityKeyPair();
    if (!identity) {
      identity = await KeyHelper.generateIdentityKeyPair();
      await this.store.putKv("identityKey", identity);
      await this.store.putKv("registrationId", KeyHelper.generateRegistrationId());
      const signed = await KeyHelper.generateSignedPreKey(identity, SIGNED_PREKEY_ID);
      await this.store.storeSignedPreKey(SIGNED_PREKEY_ID, signed.keyPair);
      await this.store.putKv("signedPreKey", { keyId: signed.keyId, publicKey: bufToB64(signed.keyPair.pubKey), signature: bufToB64(signed.signature) });
    }

    const me = (await this.store.getKv<boolean>("uploaded")) ? await this.api.deviceMe() : undefined;
    if (!me || me.deviceId === null) return this.register(identity, name);

    this.myDevice = me.deviceId;
    await this.store.putKv("deviceId", me.deviceId);
    if (!(await this.store.getKv<string>("deviceSecret"))) {
      try {
        await this.store.putKv("deviceSecret", (await this.api.deviceSecret()).secret);
      } catch {
        // it already has one we lost; rebinding after a re-login will make it a new device
      }
    }
    if ((await this.api.preKeyCount()) < PREKEY_MIN) {
      await this.api.uploadPreKeys(await this.generatePreKeys(PREKEY_BATCH));
    }
    return { deviceId: me.deviceId, active: me.active };
  }

  /** Uploads keys; with a stored device id and secret the server rebinds this session to that device. */
  private async register(identity: KeyPairType, name: string): Promise<{ deviceId: number; active: boolean }> {
    const deviceId = await this.store.getKv<number>("deviceId");
    const secret = await this.store.getKv<string>("deviceSecret");
    const upload = async (withDevice: boolean) => this.api.uploadKeys({
      registrationId: (await this.store.getLocalRegistrationId())!,
      identityKey: bufToB64(identity.pubKey),
      signedPreKey: (await this.store.getKv("signedPreKey"))!,
      preKeys: await this.generatePreKeys(PREKEY_BATCH),
      name,
      ...(withDevice && deviceId && secret ? { device: { deviceId, secret } } : {}),
    });
    let r: KeysUploadResponse;
    try {
      r = await upload(true);
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "bad_device_secret")) throw e;
      r = await upload(false); // the old device is gone: register as a new one
    }
    this.myDevice = r.deviceId;
    await this.store.putKv("deviceId", r.deviceId);
    if (r.secret) await this.store.putKv("deviceSecret", r.secret);
    await this.store.putKv("uploaded", true);
    return { deviceId: r.deviceId, active: r.active };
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

  /** Serializes operations per peer device (across tabs) so ratchet state is never updated concurrently. */
  private withLock<T>(userId: string, deviceId: number, fn: () => Promise<T>): Promise<T> {
    return withLock(`${this.store.name}:peer:${userId}.${deviceId}`, fn);
  }

  /**
   * Encrypts for one device. `expectedIdentityKey` (from the contact's signed device list) is checked
   * against the bundle before a new session is built, so the server cannot slip in other keys.
   */
  encryptFor(userId: string, deviceId: number, plaintext: string, expectedIdentityKey?: string): Promise<{ type: number; body: string }> {
    return this.withLock(userId, deviceId, async () => {
      const address = new SignalProtocolAddress(userId, deviceId);
      const cipher = new SessionCipher(this.store, address);
      if (!(await cipher.hasOpenSession())) {
        const b = await this.api.fetchBundle(userId, deviceId);
        if (expectedIdentityKey && b.identityKey !== expectedIdentityKey) throw new Error("identity_mismatch");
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

  /** Decrypts from one device; with `expectedIdentityKey`, a sender whose key is not in its signed list is refused. */
  decryptFrom(userId: string, deviceId: number, type: number, body: string, expectedIdentityKey?: string): Promise<string> {
    return this.withLock(userId, deviceId, async () => {
      const cipher = new SessionCipher(this.store, new SignalProtocolAddress(userId, deviceId));
      const binary = atob(body);
      const plain = type === 3
        ? await cipher.decryptPreKeyWhisperMessage(binary, "binary")
        : await cipher.decryptWhisperMessage(binary, "binary");
      if (expectedIdentityKey) {
        const seen = await this.store.getIdentity(userId, deviceId);
        if (!seen || !sameBytes(seen, b64ToBuf(expectedIdentityKey))) throw new Error("identity_mismatch");
      }
      return new TextDecoder().decode(plain);
    });
  }

  /** Drops the session so the next message starts fresh from the device's current bundle. */
  resetSession(userId: string, deviceId: number): Promise<void> {
    return this.withLock(userId, deviceId, () => this.store.removeSession(new SignalProtocolAddress(userId, deviceId).toString()));
  }
}
