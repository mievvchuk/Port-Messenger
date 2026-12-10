import { MAX_GROUP_MEMBERS } from "@port/shared";

export interface GroupMember {
  id: string;
  name: string;
  phone: string;
}

/**
 * Group state lives only on members' devices and travels inside end-to-end encrypted
 * messages — the server never learns that a group exists or who is in it.
 */
export interface GroupState {
  id: string;
  name: string;
  createdBy: string;
  members: GroupMember[];
  /** Incremented on every change; the higher version wins. */
  version: number;
  updatedAt: number;
}

export const groupChatId = (groupId: string) => `g:${groupId}`;
export const isMember = (g: GroupState, userId: string) => g.members.some((m) => m.id === userId);

function wellFormed(g: GroupState): boolean {
  return (
    typeof g?.id === "string" && typeof g.name === "string" && g.name.length > 0 && g.name.length <= 64 &&
    typeof g.createdBy === "string" && Number.isInteger(g.version) && typeof g.updatedAt === "number" &&
    Array.isArray(g.members) && g.members.length <= MAX_GROUP_MEMBERS &&
    g.members.every((m) => typeof m?.id === "string" && typeof m.name === "string" && typeof m.phone === "string") &&
    new Set(g.members.map((m) => m.id)).size === g.members.length
  );
}

/**
 * Decides whether a group update received from `senderId` should replace our view.
 * Rules: sender must be a member (of our current view, or of the new group);
 * any member may add people or rename; only the creator may remove others; anyone may leave.
 * Returns the state to store, or null to ignore the update.
 */
export function acceptUpdate(current: GroupState | undefined, incoming: GroupState, senderId: string, myId: string): GroupState | null {
  if (!wellFormed(incoming)) return null;
  if (!current) {
    return isMember(incoming, senderId) && isMember(incoming, myId) ? incoming : null;
  }
  if (incoming.id !== current.id || incoming.createdBy !== current.createdBy) return null;
  if (!isMember(current, senderId)) return null;
  const newer = incoming.version > current.version ||
    (incoming.version === current.version && incoming.updatedAt > current.updatedAt);
  if (!newer) return null;
  const removed = current.members.filter((m) => !isMember(incoming, m.id));
  if (removed.some((m) => m.id !== senderId) && senderId !== current.createdBy) return null;
  return incoming;
}

/** "1 учасник", "3 учасники", "5 учасників". */
export function membersLabel(n: number): string {
  const d = n % 10, dd = n % 100;
  const word = d === 1 && dd !== 11 ? "учасник" : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? "учасники" : "учасників";
  return `${n} ${word}`;
}

/** Human-readable summary of what changed, for a system note in the chat. */
export function describeChange(
  before: GroupState | undefined, after: GroupState, senderId: string, senderName: string, myId: string,
): string {
  const mine = senderId === myId;
  const verb = (others: string, self: string) => (mine ? self : others);
  if (!before) return `${senderName} ${verb("створив(ла)", "створили")} групу «${after.name}»`;

  const added = after.members.filter((m) => !isMember(before, m.id));
  const removed = before.members.filter((m) => !isMember(after, m.id));
  const renamed = before.name !== after.name;
  if (removed.length === 1 && removed[0].id === senderId && !added.length && !renamed) {
    return `${senderName} ${verb("вийшов(ла)", "вийшли")} з групи`;
  }

  const who = (list: GroupMember[]) => list.map((m) => (m.id === myId ? "вас" : m.name)).join(", ");
  const parts: string[] = [];
  if (renamed) parts.push(`${verb("перейменував(ла)", "перейменували")} групу на «${after.name}»`);
  if (added.length) parts.push(`${verb("додав(ла)", "додали")} ${who(added)}`);
  if (removed.length) parts.push(`${verb("видалив(ла)", "видалили")} ${who(removed)}`);
  return parts.length ? `${senderName} ${parts.join(", ")}` : `${senderName} ${verb("оновив(ла)", "оновили")} групу`;
}
