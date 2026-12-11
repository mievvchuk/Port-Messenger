import { openDB, type IDBPDatabase } from "idb";
import type { KeyPairType, SessionRecordType, StorageType } from "@privacyresearch/libsignal-protocol-typescript";
import { sameBytes } from "./encoding.ts";
import { withLock } from "./locks.ts";

const STORES = ["kv", "preKeys", "signedPreKeys", "sessions", "identities"] as const;

/**
 * IndexedDB-backed Signal protocol store. Private keys never leave this browser.
 * Trust model: trust on first use; a changed identity key is accepted but reported
 * through `onIdentityChange` so the UI can warn the user.
 */
export class SignalStore implements StorageType {
  /** Called when a known device (`userId.deviceId`) presents a different identity key. */
  onIdentityChange: (userId: string, deviceId: number) => void = () => {};

  private static instances = new Map<string, Promise<SignalStore>>();

  private constructor(private db: IDBPDatabase, readonly name: string) {}

  /** One store instance per database, so every client in this tab shares the same locks. */
  static open(name: string): Promise<SignalStore> {
    let p = SignalStore.instances.get(name);
    if (!p) {
      p = openDB(name, 1, {
        upgrade(d) {
          for (const s of STORES) d.createObjectStore(s);
        },
      }).then((db) => new SignalStore(db, name));
      SignalStore.instances.set(name, p);
    }
    return p;
  }

  /** Runs fn exclusively for this store, across all tabs when Web Locks are available. */
  runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    return withLock(`${this.name}:keys`, fn);
  }

  getKv<T>(key: string): Promise<T | undefined> {
    return this.db.get("kv", key);
  }
  async putKv(key: string, value: unknown): Promise<void> {
    await this.db.put("kv", value, key);
  }

  getIdentityKeyPair = (): Promise<KeyPairType | undefined> => this.getKv("identityKey");
  getLocalRegistrationId = (): Promise<number | undefined> => this.getKv("registrationId");

  isTrustedIdentity = async (): Promise<boolean> => true;

  /** Identity key last seen for one device. v0.2.0 stored it under the bare user id, which means device 1. */
  async getIdentity(userId: string, deviceId: number): Promise<ArrayBuffer | undefined> {
    const own: ArrayBuffer | undefined = await this.db.get("identities", `${userId}.${deviceId}`);
    if (own || deviceId !== 1) return own;
    return this.db.get("identities", userId);
  }

  saveIdentity = async (encodedAddress: string, publicKey: ArrayBuffer): Promise<boolean> => {
    const dot = encodedAddress.lastIndexOf(".");
    const userId = encodedAddress.slice(0, dot);
    const deviceId = Number(encodedAddress.slice(dot + 1));
    const existing = await this.getIdentity(userId, deviceId);
    await this.db.put("identities", publicKey, `${userId}.${deviceId}`);
    if (existing && !sameBytes(existing, publicKey)) {
      this.onIdentityChange(userId, deviceId);
      return true;
    }
    return false;
  };

  loadPreKey = (keyId: string | number): Promise<KeyPairType | undefined> => this.db.get("preKeys", String(keyId));
  storePreKey = async (keyId: number | string, keyPair: KeyPairType) => {
    await this.db.put("preKeys", keyPair, String(keyId));
  };
  removePreKey = async (keyId: number | string) => {
    await this.db.delete("preKeys", String(keyId));
  };

  loadSignedPreKey = (keyId: number | string): Promise<KeyPairType | undefined> =>
    this.db.get("signedPreKeys", String(keyId));
  storeSignedPreKey = async (keyId: number | string, keyPair: KeyPairType) => {
    await this.db.put("signedPreKeys", keyPair, String(keyId));
  };
  removeSignedPreKey = async (keyId: number | string) => {
    await this.db.delete("signedPreKeys", String(keyId));
  };

  loadSession = (encodedAddress: string): Promise<SessionRecordType | undefined> =>
    this.db.get("sessions", encodedAddress);
  storeSession = async (encodedAddress: string, record: SessionRecordType) => {
    await this.db.put("sessions", record, encodedAddress);
  };
  removeSession = async (encodedAddress: string) => {
    await this.db.delete("sessions", encodedAddress);
  };
}
