import type { ClientFrame, ServerFrame } from "@port/shared";
import type { SignalClient } from "../crypto/signal.ts";
import { encodeContent, type Content } from "./content.ts";
import type { GroupState } from "./groups.ts";

export type SendStatus = "sending" | "sent" | "partial" | "failed";

export interface OutboxDeps {
  signal: Pick<SignalClient, "encryptFor">;
  send: (f: ClientFrame) => void;
  onStatus: (msgId: string, status: SendStatus) => void;
}

/**
 * Encrypts and sends messages. A group message is encrypted separately for every other
 * member over their pairwise Signal session (client-side fan-out) and sent as one batch.
 */
export function createOutbox(d: OutboxDeps) {
  /** clientId (= message id) → number of recipients that already failed before sending. */
  const pending = new Map<string, number>();

  async function sendDirect(userId: string, content: Content, msgId: string): Promise<void> {
    try {
      const enc = await d.signal.encryptFor(userId, encodeContent(content));
      pending.set(msgId, 0);
      d.send({ t: "send", to: userId, type: enc.type, body: enc.body, clientId: msgId });
    } catch {
      d.onStatus(msgId, "failed");
    }
  }

  async function sendGroup(group: GroupState, myId: string, content: Content, msgId: string): Promise<void> {
    const recipients = group.members.filter((m) => m.id !== myId);
    if (recipients.length === 0) return d.onStatus(msgId, "sent");
    const payload = encodeContent(content);
    const items = [];
    let failed = 0;
    for (const r of recipients) {
      try {
        const enc = await d.signal.encryptFor(r.id, payload);
        items.push({ to: r.id, type: enc.type, body: enc.body });
      } catch {
        failed += 1; // e.g. the member has never opened Port, so there are no keys yet
      }
    }
    if (items.length === 0) return d.onStatus(msgId, "failed");
    pending.set(msgId, failed);
    d.send({ t: "send_batch", clientId: msgId, items });
  }

  function handleFrame(f: ServerFrame): void {
    if (f.t !== "sent" && f.t !== "sent_batch" && f.t !== "error") return;
    const msgId = f.clientId;
    if (!msgId || !pending.has(msgId)) return;
    const earlyFailures = pending.get(msgId)!;
    pending.delete(msgId);
    if (f.t === "sent") return d.onStatus(msgId, "sent");
    if (f.t === "error") return d.onStatus(msgId, "failed");
    const failures = earlyFailures + f.results.filter((r) => r.error).length;
    const total = earlyFailures + f.results.length;
    d.onStatus(msgId, failures === 0 ? "sent" : failures < total ? "partial" : "failed");
  }

  return { sendDirect, sendGroup, handleFrame };
}
