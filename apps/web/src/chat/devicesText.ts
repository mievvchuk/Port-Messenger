import type { ListVerdict } from "../crypto/deviceList.ts";

/** Chat note for a contact's device change, or undefined when there is nothing to say. */
export function describeDevices(name: string, v: ListVerdict): string | undefined {
  if (v.kind !== "changed") return undefined;
  const parts = [
    ...v.added.map((d) => `${name}: новий пристрій «${d.name}».`),
    ...v.removed.map((d) => `${name}: пристрій «${d.name}» відключено.`),
  ];
  return parts.length ? parts.join(" ") : undefined;
}
