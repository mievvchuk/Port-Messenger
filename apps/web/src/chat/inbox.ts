import type { ClientFrame, ServerFrame } from "@port/shared";
import { MSG_RESET, type SignalClient } from "../crypto/signal.ts";
import type { ChatMeta, LocalVault } from "../crypto/localVault.ts";
import { withLock } from "../crypto/locks.ts";

export type MsgFrame = Extract<ServerFrame, { t: "msg" }>;

export interface InboxDeps {
  /** Lock name shared by every tab of this account, e.g. `inbox-<userId>`. */
  lockName: string;
  signal: Pick<SignalClient, "decryptFrom" | "resetSession">;
  vault: LocalVault;
  send: (f: ClientFrame) => void;
  ensureChat: (userId: string) => Promise<ChatMeta>;
  activeChat: () => string | undefined;
  onChanged: (chatId: string) => void;
}

const systemNote = (vault: LocalVault, chatId: string, text: string) =>
  vault.save({ id: crypto.randomUUID(), chatId, from: "system", text, at: Date.now() });

/**
 * Processes incoming envelopes one at a time (across tabs too), so a duplicate delivery
 * can never decrypt against an already-advanced ratchet and overwrite the plaintext.
 */
export function createInbox(d: InboxDeps) {
  const handle = (f: MsgFrame): Promise<void> => withLock(d.lockName, () => process(f));

  async function process(f: MsgFrame): Promise<void> {
    if (await d.vault.has(f.id)) return d.send({ t: "ack", id: f.id });
    const chat = await d.ensureChat(f.from);
    if (f.type === MSG_RESET) {
      await d.signal.resetSession(f.from);
      await systemNote(d.vault, f.from, "Співрозмовник не зміг розшифрувати ваше останнє повідомлення. Захищений канал оновлено — надішліть його ще раз.");
    } else {
      try {
        const text = await d.signal.decryptFrom(f.from, f.type, f.body);
        await d.vault.save({ id: f.id, chatId: f.from, from: f.from, text, at: Date.parse(f.createdAt) });
      } catch {
        // Already handled (e.g. by another tab): never overwrite it, never reset the session.
        if (await d.vault.has(f.id)) return d.send({ t: "ack", id: f.id });
        await d.vault.save({ id: f.id, chatId: f.from, from: "system", text: "Не вдалося розшифрувати повідомлення.", at: Date.parse(f.createdAt) });
        d.send({ t: "send", to: f.from, type: MSG_RESET, body: "AA==", clientId: crypto.randomUUID() });
      }
    }
    const fresh = (await d.vault.getChat(f.from)) ?? chat;
    await d.vault.upsertChat({ ...fresh, lastAt: Date.now(), unread: d.activeChat() === f.from ? 0 : (fresh.unread ?? 0) + 1 });
    d.send({ t: "ack", id: f.id });
    d.onChanged(f.from);
  }
  return { handle };
}
