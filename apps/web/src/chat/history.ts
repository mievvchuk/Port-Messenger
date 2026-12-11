import type { ChatMeta, LocalVault, StoredMessage } from "../crypto/localVault.ts";
import { b64ToBuf, bufToB64 } from "../crypto/encoding.ts";
import type { createOutbox } from "./outbox.ts";

/** Longest `data` string in one history part (base64 of 24 000 bytes); keeps each envelope well under the 64 KiB limit. */
export const HISTORY_CHUNK = 40_000;
const CHUNK_BYTES = 24_000;

type Snapshot = { chats: ChatMeta[]; messages: StoredMessage[] };

/** My whole local history (chats and messages, no keys), as base64 parts. */
export async function exportHistory(vault: LocalVault): Promise<string[]> {
  const snapshot: Snapshot = { chats: await vault.listChats(), messages: await vault.allMessages() };
  const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
  const parts: string[] = [];
  for (let o = 0; o < bytes.length || parts.length === 0; o += CHUNK_BYTES) {
    parts.push(bufToB64(bytes.slice(o, o + CHUNK_BYTES).buffer));
  }
  return parts;
}

/**
 * Collects history parts from my other device and imports them once all have arrived.
 * Nothing already on this device is overwritten: chats are only added, messages only if absent.
 */
export function createHistoryImporter(vault: LocalVault, onProgress: (done: number, total: number) => void) {
  const byDevice = new Map<number, Map<number, string>>();

  async function add(part: number, total: number, data: string, fromDevice: number): Promise<boolean> {
    if (part < 0 || part >= total || total > 10_000) return false;
    const parts = byDevice.get(fromDevice) ?? new Map<number, string>();
    byDevice.set(fromDevice, parts);
    parts.set(part, data);
    onProgress(parts.size, total);
    if (parts.size < total) return false;

    byDevice.delete(fromDevice);
    const chunks = Array.from({ length: total }, (_, i) => new Uint8Array(b64ToBuf(parts.get(i)!)));
    const all = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; }
    const snapshot = JSON.parse(new TextDecoder().decode(all)) as Snapshot;
    for (const chat of snapshot.chats) if (!(await vault.getChat(chat.id))) await vault.upsertChat(chat);
    for (const m of snapshot.messages) await vault.saveIfAbsent(m);
    return true;
  }

  return { add };
}

/** Sends my history to one of my devices, part by part. Returns false if the server refused a part. */
export async function sendHistory(
  vault: LocalVault,
  outbox: Pick<ReturnType<typeof createOutbox>, "sendToDevice">,
  myId: string,
  deviceId: number,
  onProgress: (done: number, total: number) => void,
  pauseMs = 100,
  identityKey?: string,
): Promise<boolean> {
  const parts = await exportHistory(vault);
  for (let i = 0; i < parts.length; i++) {
    if (!(await outbox.sendToDevice(myId, deviceId, { k: "history", part: i, total: parts.length, data: parts[i] }, identityKey))) return false;
    onProgress(i + 1, parts.length);
    if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
  }
  return true;
}
