/** Canonical JSON (RFC 8785) and SHA-256 helpers for receipts. */

import canonicalize from "canonicalize";
import { createHash } from "node:crypto";

/**
 * Serializes a value as RFC 8785 canonical JSON: object keys sorted, no
 * insignificant whitespace. Throws when the value has no JSON representation.
 */
export function canonicalJson(value: unknown): string {
  const text = canonicalize(value);
  if (text === undefined) {
    throw new TypeError("Value cannot be serialized as canonical JSON");
  }
  return text;
}

/** Lowercase hex SHA-256 of the UTF-8 bytes of a string. */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
