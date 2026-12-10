import { parsePhoneNumberFromString } from "libphonenumber-js";
import { badRequest } from "../http.ts";

/** Normalizes to E.164 or throws 400 invalid_phone. */
export function normalizePhone(input: string): string {
  const p = parsePhoneNumberFromString(input.trim());
  if (!p || !p.isValid()) throw badRequest("invalid_phone");
  return p.number;
}
