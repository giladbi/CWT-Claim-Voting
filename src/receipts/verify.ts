/** Memo text helpers and the pure three-check receipt verification. */

import { canonicalJson, sha256Hex } from "./hash.js";

const MEMO_PREFIX = "cwt-trust:v1:";
const RECEIPT_ID_RE = /^r_[a-z0-9]+$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

export interface ParsedMemo {
  receiptId: string;
  sha256: string;
}

export interface VerifyResult {
  hashRecomputed: boolean;
  memoFound: boolean;
  hashesMatch: boolean;
  recomputedSha256: string;
  memoSha256: string | null;
}

/** Memo text: `cwt-trust:v1:<receipt id>:<sha256 hex>`. */
export function buildMemo(receiptId: string, sha256: string): string {
  return `${MEMO_PREFIX}${receiptId}:${sha256}`;
}

/** Parses a memo; returns null when the text does not follow the v1 format. */
export function parseMemo(memo: string): ParsedMemo | null {
  if (!memo.startsWith(MEMO_PREFIX)) return null;
  const rest = memo.slice(MEMO_PREFIX.length);
  const colon = rest.indexOf(":");
  if (colon < 0) return null;
  const receiptId = rest.slice(0, colon);
  const sha256 = rest.slice(colon + 1);
  if (!RECEIPT_ID_RE.test(receiptId)) return null;
  if (!SHA256_RE.test(sha256)) return null;
  return { receiptId, sha256 };
}

/**
 * Recomputes the record hash from its JSON, parses the memo, and compares.
 * Pure: no network, no filesystem.
 */
export function verifyRecord(
  recordJson: string,
  memo: string | null,
  expectedId: string,
): VerifyResult {
  let recomputedSha256 = "";
  let hashRecomputed = false;
  try {
    const record: unknown = JSON.parse(recordJson);
    recomputedSha256 = sha256Hex(canonicalJson(record));
    hashRecomputed = true;
  } catch {
    hashRecomputed = false;
  }

  const parsed = memo === null ? null : parseMemo(memo);
  const memoSha256 = parsed ? parsed.sha256 : null;
  const memoFound = parsed !== null && parsed.receiptId === expectedId;
  const hashesMatch =
    hashRecomputed && memoFound && recomputedSha256 === memoSha256;

  return { hashRecomputed, memoFound, hashesMatch, recomputedSha256, memoSha256 };
}
