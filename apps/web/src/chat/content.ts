import type { GroupState } from "./groups.ts";

/** What travels inside an encrypted message. */
export type Content =
  | { k: "text"; text: string }
  | { k: "gtext"; g: string; text: string }
  | { k: "gupdate"; group: GroupState }
  /** A copy of what I sent, for my other devices. `to` is the contact's user id or "g:<groupId>". */
  | { k: "sent"; to: string; inner: Content }
  /** One part of my history, for a device I just linked. */
  | { k: "history"; part: number; total: number; data: string };

const VERSION = 1;

export function encodeContent(c: Content): string {
  return JSON.stringify({ v: VERSION, ...c });
}

/** Decodes a decrypted payload. Anything that is not our v1 envelope is treated as plain direct text (v0.1.0 clients). */
export function decodeContent(raw: string): Content {
  try {
    const o = JSON.parse(raw);
    const inner = o && o.v === VERSION && o.k === "sent" && typeof o.to === "string" && o.inner && typeof o.inner === "object"
      ? decodeContent(JSON.stringify({ ...o.inner, v: VERSION }))
      : undefined;
    if (inner && inner.k !== "sent" && inner.k !== "history") return { k: "sent", to: o.to, inner };
    if (o && o.v === VERSION && o.k === "history" && Number.isInteger(o.part) && Number.isInteger(o.total) && typeof o.data === "string") {
      return { k: "history", part: o.part, total: o.total, data: o.data };
    }
    if (o && o.v === VERSION) {
      if (o.k === "text" && typeof o.text === "string") return { k: "text", text: o.text };
      if (o.k === "gtext" && typeof o.g === "string" && typeof o.text === "string") return { k: "gtext", g: o.g, text: o.text };
      if (o.k === "gupdate" && o.group && typeof o.group === "object") return { k: "gupdate", group: o.group };
    }
  } catch {
    // not JSON: plain text
  }
  return { k: "text", text: raw };
}
