import { openDB, type IDBPDatabase } from "idb";
import type { GroupState } from "../chat/groups.ts";

export interface StoredMessage {
  id: string;
  chatId: string;
  /** "me" or the peer's user id */
  from: string;
  text: string;
  at: number;
  status?: "sending" | "sent" | "partial" | "failed";
}

export interface ChatMeta {
  id: string;
  name: string;
  phone: string;
  lastAt: number;
  unread?: number;
  keyChanged?: boolean;
  /** Present for group chats (id = "g:<groupId>"). */
  group?: GroupState;
  /** True when I am no longer a member of this group. */
  left?: boolean;
}

interface Row { id: string; chatId: string; at: number; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }

/**
 * Local message history, encrypted at rest with a non-extractable AES-GCM key
 * that lives only in this browser's IndexedDB.
 */
export class LocalVault {
  private constructor(private db: IDBPDatabase, private key: CryptoKey) {}

  static async open(name: string): Promise<LocalVault> {
    const db = await openDB(name, 1, {
      upgrade(d) {
        d.createObjectStore("meta");
        d.createObjectStore("messages", { keyPath: "id" }).createIndex("chatId", "chatId");
        d.createObjectStore("chats", { keyPath: "id" });
      },
    });
    let key: CryptoKey | undefined = await db.get("meta", "key");
    if (!key) {
      key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      await db.put("meta", key, "key");
    }
    return new LocalVault(db, key);
  }

  async save(m: StoredMessage): Promise<void> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, this.key, new TextEncoder().encode(JSON.stringify(m)));
    const row: Row = { id: m.id, chatId: m.chatId, at: m.at, iv, data };
    await this.db.put("messages", row);
  }

  async has(id: string): Promise<boolean> {
    return (await this.db.getKey("messages", id)) !== undefined;
  }

  private async open(rows: Row[]): Promise<StoredMessage[]> {
    const out = await Promise.all(
      rows.map(async (r) => {
        const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: r.iv }, this.key, r.data);
        return JSON.parse(new TextDecoder().decode(plain)) as StoredMessage;
      }),
    );
    return out.sort((a, b) => a.at - b.at);
  }

  async load(chatId: string): Promise<StoredMessage[]> {
    return this.open(await this.db.getAllFromIndex("messages", "chatId", chatId));
  }

  /** Every stored message, oldest first (for moving history to a new device). */
  async allMessages(): Promise<StoredMessage[]> {
    return this.open(await this.db.getAll("messages"));
  }

  /** Saves unless a message with this id exists; returns whether it was saved. */
  async saveIfAbsent(m: StoredMessage): Promise<boolean> {
    if (await this.has(m.id)) return false;
    await this.save(m);
    return true;
  }

  async upsertChat(c: ChatMeta): Promise<void> {
    await this.db.put("chats", c);
  }
  getChat(id: string): Promise<ChatMeta | undefined> {
    return this.db.get("chats", id);
  }
  async listChats(): Promise<ChatMeta[]> {
    const all: ChatMeta[] = await this.db.getAll("chats");
    return all.sort((a, b) => b.lastAt - a.lastAt);
  }
}
