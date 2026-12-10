import type { ClientFrame, ServerFrame } from "@port/shared";
import { MSG_RESET, type SignalClient } from "../crypto/signal.ts";
import type { ChatMeta, LocalVault } from "../crypto/localVault.ts";
import { withLock } from "../crypto/locks.ts";
import { decodeContent } from "./content.ts";
import { acceptUpdate, describeChange, groupChatId, isMember } from "./groups.ts";

export type MsgFrame = Extract<ServerFrame, { t: "msg" }>;

export interface InboxDeps {
  /** Lock name shared by every tab of this account, e.g. `inbox-<userId>`. */
  lockName: string;
  myId: string;
  signal: Pick<SignalClient, "decryptFrom" | "resetSession">;
  vault: LocalVault;
  send: (f: ClientFrame) => void;
  ensureChat: (userId: string) => Promise<ChatMeta>;
  activeChat: () => string | undefined;
  onChanged: (chatId: string) => void;
}

const systemNote = (vault: LocalVault, chatId: string, text: string, at = Date.now()) =>
  vault.save({ id: crypto.randomUUID(), chatId, from: "system", text, at });

/**
 * Processes incoming envelopes one at a time (across tabs too), so a duplicate delivery
 * can never decrypt against an already-advanced ratchet and overwrite the plaintext.
 */
export function createInbox(d: InboxDeps) {
  const handle = (f: MsgFrame): Promise<void> => withLock(d.lockName, () => process(f));

  async function bump(chat: ChatMeta) {
    const fresh = (await d.vault.getChat(chat.id)) ?? chat;
    await d.vault.upsertChat({ ...fresh, lastAt: Date.now(), unread: d.activeChat() === chat.id ? 0 : (fresh.unread ?? 0) + 1 });
  }

  /** Returns the chat that changed, or undefined if the message was ignored. */
  async function handleContent(f: MsgFrame, raw: string): Promise<string | undefined> {
    const at = Date.parse(f.createdAt);
    const c = decodeContent(raw);

    if (c.k === "text") {
      const chat = await d.ensureChat(f.from);
      await d.vault.save({ id: f.id, chatId: f.from, from: f.from, text: c.text, at });
      await bump(chat);
      return chat.id;
    }

    if (c.k === "gtext") {
      const chat = await d.vault.getChat(groupChatId(c.g));
      if (!chat?.group || chat.left || !isMember(chat.group, f.from)) return undefined; // not a member: drop
      await d.vault.save({ id: f.id, chatId: chat.id, from: f.from, text: c.text, at });
      await bump(chat);
      return chat.id;
    }

    // group update
    const chatId = groupChatId(c.group.id);
    const existing = await d.vault.getChat(chatId);
    const accepted = acceptUpdate(existing?.group, c.group, f.from, d.myId);
    if (!accepted) return undefined;
    const senderName = (existing?.group ?? accepted).members.find((m) => m.id === f.from)?.name ?? "Учасник";
    const chat: ChatMeta = {
      ...(existing ?? { unread: 0 }),
      id: chatId, name: accepted.name, phone: "", lastAt: Date.now(),
      group: accepted, left: !isMember(accepted, d.myId),
    };
    await d.vault.upsertChat(chat);
    await systemNote(d.vault, chatId, describeChange(existing?.group, accepted, f.from, senderName, d.myId), at);
    await bump(chat);
    return chatId;
  }

  async function process(f: MsgFrame): Promise<void> {
    if (await d.vault.has(f.id)) return d.send({ t: "ack", id: f.id });
    let changed: string | undefined;
    if (f.type === MSG_RESET) {
      const chat = await d.ensureChat(f.from);
      await d.signal.resetSession(f.from);
      await systemNote(d.vault, f.from, "Співрозмовник не зміг розшифрувати ваше останнє повідомлення. Захищений канал оновлено — надішліть його ще раз.");
      await bump(chat);
      changed = chat.id;
    } else {
      let raw: string | undefined;
      try {
        raw = await d.signal.decryptFrom(f.from, f.type, f.body);
      } catch {
        // Already handled (e.g. by another tab): never overwrite it, never reset the session.
        if (await d.vault.has(f.id)) return d.send({ t: "ack", id: f.id });
        const chat = await d.ensureChat(f.from);
        await d.vault.save({ id: f.id, chatId: f.from, from: "system", text: "Не вдалося розшифрувати повідомлення.", at: Date.parse(f.createdAt) });
        d.send({ t: "send", to: f.from, type: MSG_RESET, body: "AA==", clientId: crypto.randomUUID() });
        await bump(chat);
        changed = chat.id;
      }
      if (raw !== undefined) changed = await handleContent(f, raw);
    }
    d.send({ t: "ack", id: f.id });
    if (changed) d.onChanged(changed);
  }

  return { handle };
}
