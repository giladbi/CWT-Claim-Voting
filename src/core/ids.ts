import { randomBytes } from "node:crypto";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/** Random id with a prefix, for example tid_ + 12 characters (base32). */
export function newId(prefix: string, length = 12): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += ALPHABET[bytes[i]! % ALPHABET.length];
  }
  return `${prefix}_${out}`;
}

export const newTrustId = (): string => newId("tid");
export const newClaimId = (): string => newId("c", 10);
export const newSourceId = (): string => newId("s", 10);
export const newDraftId = (): string => newId("d", 10);
export const newReceiptId = (): string => newId("r", 10);
export const newTrustReceiptId = (): string => newId("tr", 10);

const HANDLE_RE = /^[a-z0-9_]{3,20}$/;

export function isValidHandle(handle: string): boolean {
  return HANDLE_RE.test(handle);
}

export function normalizeHandle(handle: string): string {
  return handle.trim().toLowerCase();
}
