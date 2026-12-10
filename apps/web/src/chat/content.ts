import type { GroupState } from "./groups.ts";

/** What travels inside an encrypted message. */
export type Content =
  | { k: "text"; text: string }
  | { k: "gtext"; g: string; text: string }
  | { k: "gupdate"; group: GroupState };

const VERSION = 1;

export function encodeContent(c: Content): string {
  return JSON.stringify({ v: VERSION, ...c });
}

/** Decodes a decrypted payload. Anything that is not our v1 envelope is treated as plain direct text (v0.1.0 clients). */
export function decodeContent(raw: string): Content {
  try {
    const o = JSON.parse(raw);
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
