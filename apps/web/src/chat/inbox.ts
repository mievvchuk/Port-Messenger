import type { ClientFrame, ServerFrame } from "@port/shared";
import { MSG_RESET, type SignalClient } from "../crypto/signal.ts";
import type { DeviceDirectory } from "../crypto/directory.ts";
import type { ChatMeta, LocalVault } from "../crypto/localVault.ts";
import { withLock } from "../crypto/locks.ts";
import { decodeContent, type Content } from "./content.ts";
import { acceptUpdate, describeChange, groupChatId, isMember } from "./groups.ts";

export type MsgFrame = Extract<ServerFrame, { t: "msg" }>;

export interface InboxDeps {
  /** Lock name shared by every tab of this account, e.g. `inbox-<userId>`. */
  lockName: string;
  myId: string;
  signal: Pick<SignalClient, "decryptFrom" | "resetSession">;
  directory: Pick<DeviceDirectory, "devicesOf">;
  vault: LocalVault;
  send: (f: ClientFrame) => void;
  ensureChat: (userId: string) => Promise<ChatMeta>;
  activeChat: () => string | undefined;
  onChanged: (chatId: string) => void;
  /** A part of my history sent by another of my devices (only after it linked this one). */
  onHistory?: (part: number, total: number, data: string, fromDevice: number) => Promise<void>;
}

const systemNote = (vault: LocalVault, chatId: string, text: string, at = Date.now()) =>
  vault.save({ id: crypto.randomUUID(), chatId, from: "system", text, at });

/**
 * Processes incoming envelopes one at a time (across tabs too), so a duplicate delivery
 * can never decrypt against an already-advanced ratchet and overwrite the plaintext.
 * Only devices in the sender's signed device list are accepted.
 */
export function createInbox(d: InboxDeps) {
  const handle = (f: MsgFrame): Promise<void> => withLock(d.lockName, () => process(f));

  async function bump(chat: ChatMeta, mine = false) {
    const fresh = (await d.vault.getChat(chat.id)) ?? chat;
    const unread = mine || d.activeChat() === chat.id ? (mine ? fresh.unread ?? 0 : 0) : (fresh.unread ?? 0) + 1;
    await d.vault.upsertChat({ ...fresh, lastAt: Date.now(), unread });
  }

  /** The sender's device entry from its signed list, refreshing once if it is new to us. */
  async function senderDevice(userId: string, deviceId: number) {
    const find = (list: { deviceId: number; identityKey: string }[]) => list.find((x) => x.deviceId === deviceId);
    return find(await d.directory.devicesOf(userId)) ?? find(await d.directory.devicesOf(userId, { refresh: true }));
  }

  /**
   * Applies decrypted content. `sender` is who wrote it: the envelope's sender, or me for a "sent"
   * copy from my other device, in which case `directTo` names the direct chat it belongs to.
   */
  async function apply(f: MsgFrame, c: Content, sender: string, directTo?: string): Promise<string | undefined> {
    const at = Date.parse(f.createdAt);
    const mine = sender === d.myId;
    const from = mine ? "me" : sender;
    const status = mine ? ("sent" as const) : undefined;

    if (c.k === "text") {
      const chat = await d.ensureChat(directTo ?? sender);
      await d.vault.save({ id: f.id, chatId: chat.id, from, text: c.text, at, ...(status ? { status } : {}) });
      await bump(chat, mine);
      return chat.id;
    }

    if (c.k === "gtext") {
      const chat = await d.vault.getChat(groupChatId(c.g));
      if (!chat?.group || chat.left || !isMember(chat.group, sender)) return undefined; // not a member: drop
      await d.vault.save({ id: f.id, chatId: chat.id, from, text: c.text, at, ...(status ? { status } : {}) });
      await bump(chat, mine);
      return chat.id;
    }

    if (c.k === "gupdate") {
      const chatId = groupChatId(c.group.id);
      const existing = await d.vault.getChat(chatId);
      const accepted = acceptUpdate(existing?.group, c.group, sender, d.myId);
      if (!accepted) return undefined;
      const senderName = (existing?.group ?? accepted).members.find((m) => m.id === sender)?.name ?? "Учасник";
      const chat: ChatMeta = {
        ...(existing ?? { unread: 0 }),
        id: chatId, name: accepted.name, phone: "", lastAt: Date.now(),
        group: accepted, left: !isMember(accepted, d.myId),
      };
      await d.vault.upsertChat(chat);
      await systemNote(d.vault, chatId, describeChange(existing?.group, accepted, sender, senderName, d.myId), at);
      await bump(chat, mine);
      return chatId;
    }
    return undefined;
  }

  async function handleContent(f: MsgFrame, raw: string): Promise<string | undefined> {
    const c = decodeContent(raw);
    const fromMe = f.from === d.myId;
    if (c.k === "sent") {
      if (!fromMe) return undefined; // only my own devices may tell me what I sent
      return apply(f, c.inner, d.myId, c.to.startsWith("g:") ? undefined : c.to);
    }
    if (c.k === "history") {
      if (fromMe) await d.onHistory?.(c.part, c.total, c.data, f.fromDevice);
      return undefined;
    }
    if (fromMe) return undefined; // my devices only send me "sent" copies and history
    return apply(f, c, f.from);
  }

  async function process(f: MsgFrame): Promise<void> {
    if (await d.vault.has(f.id)) return d.send({ t: "ack", id: f.id });
    const device = await senderDevice(f.from, f.fromDevice);
    if (!device) return d.send({ t: "ack", id: f.id }); // a device the sender never vouched for: drop

    let changed: string | undefined;
    if (f.type === MSG_RESET) {
      await d.signal.resetSession(f.from, f.fromDevice);
      if (f.from !== d.myId) {
        const chat = await d.ensureChat(f.from);
        await systemNote(d.vault, f.from, "Співрозмовник не зміг розшифрувати ваше останнє повідомлення. Захищений канал оновлено, надішліть його ще раз.");
        await bump(chat);
        changed = chat.id;
      }
    } else {
      let raw: string | undefined;
      try {
        raw = await d.signal.decryptFrom(f.from, f.fromDevice, f.type, f.body, device.identityKey || undefined);
      } catch {
        // Already handled (e.g. by another tab): never overwrite it, never reset the session.
        if (await d.vault.has(f.id)) return d.send({ t: "ack", id: f.id });
        d.send({ t: "send", to: f.from, device: f.fromDevice, type: MSG_RESET, body: "AA==", clientId: crypto.randomUUID() });
        if (f.from !== d.myId) {
          const chat = await d.ensureChat(f.from);
          await d.vault.save({ id: f.id, chatId: f.from, from: "system", text: "Не вдалося розшифрувати повідомлення.", at: Date.parse(f.createdAt) });
          await bump(chat);
          changed = chat.id;
        }
      }
      if (raw !== undefined) changed = await handleContent(f, raw);
    }
    d.send({ t: "ack", id: f.id });
    if (changed) d.onChanged(changed);
  }

  return { handle };
}
