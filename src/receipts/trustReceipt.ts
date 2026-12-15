/**
 * Per Trust ID score receipt: canonical record, hash, memo and anchoring.
 *
 * The record lists the Trust ID's score events and totals, so anyone can
 * recompute the hash and check it against the Solana memo.
 */

import type { Anchor, TrustReceipt } from "../core/types.js";
import type { Db } from "../db/db.js";
import { newTrustReceiptId } from "../core/ids.js";
import { findTrustById } from "../db/repo/trustIds.js";
import { listScoreEvents } from "../db/repo/voting.js";
import { scoreView } from "../scoring/basicScore.js";
import { IntakeError } from "../claims/intake.js";
import { canonicalJson, sha256Hex } from "./hash.js";
import {
  findTrustReceiptById,
  insertTrustReceipt,
  markTrustReceiptAnchored,
  markTrustReceiptFailed,
} from "../db/repo/trustReceipts.js";

const TRUST_MEMO_PREFIX = "cwt-trust:id:v1:";

/** Memo text: `cwt-trust:id:v1:<trust id>:<sha256 hex>`. */
export function buildTrustMemo(trustId: string, sha256: string): string {
  return `${TRUST_MEMO_PREFIX}${trustId}:${sha256}`;
}

/**
 * Builds the canonical JSON of the Trust ID score record.
 * Throws IntakeError 404 when the Trust ID does not exist, and 422 no_events
 * when it has no score events yet.
 */
export async function buildTrustRecord(db: Db, trustId: string, now: string): Promise<string> {
  // `now` is kept in the signature so callers pass the clock time; the record
  // itself only contains deterministic data (no timestamps).
  void now;
  const trust = await findTrustById(db, trustId);
  if (!trust) {
    throw new IntakeError(404, "not_found", "No Trust ID with that id.");
  }
  const events = (await listScoreEvents(db, trustId)).sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  if (events.length === 0) {
    throw new IntakeError(422, "no_events", "This Trust ID has no score events to anchor.");
  }
  const breakdown = scoreView(trustId, events).breakdown;
  const record = {
    v: 1,
    trust_id: trust.id,
    handle: trust.handle,
    kind: trust.kind,
    google_sub: trust.googleSub,
    score: {
      facts_cp: breakdown.fact,
      prediction_cp: breakdown.prediction,
      participation_cp: breakdown.participation,
    },
    events: events.map((e) => ({
      kind: e.kind,
      track: e.track,
      result: e.result,
      delta_cp: e.deltaCp,
      claim_id: e.claimId,
      day: e.day,
    })),
  };
  return canonicalJson(record);
}

/**
 * Builds the record, stores a pending trust_receipts row, sends the memo
 * through the Anchor and updates the row. A failed send leaves the row with
 * status failed and signature null; the memo text is kept.
 */
export async function anchorTrustReceipt(
  db: Db,
  anchor: Anchor,
  trustId: string,
  now: string,
): Promise<TrustReceipt> {
  const recordJson = await buildTrustRecord(db, trustId, now);
  const sha256 = sha256Hex(recordJson);
  const memo = buildTrustMemo(trustId, sha256);
  const id = newTrustReceiptId();
  await insertTrustReceipt(db, { id, trustId, sha256, memo, createdAt: now });

  let signature: string;
  try {
    const sent = await anchor.send(memo);
    signature = sent.signature;
  } catch {
    await markTrustReceiptFailed(db, id);
    return (await findTrustReceiptById(db, id))!;
  }

  let slot: string | null = null;
  try {
    const read = await anchor.read(signature);
    if (read.slot > 0) slot = String(read.slot);
  } catch {
    slot = null;
  }
  await markTrustReceiptAnchored(db, id, signature, slot);
  return (await findTrustReceiptById(db, id))!;
}

/** True when the stored sha256 still equals the hash of the current record. */
export async function trustReceiptMatches(
  db: Db,
  trustId: string,
  sha256: string,
  now: string,
): Promise<boolean> {
  try {
    const current = await buildTrustRecord(db, trustId, now);
    return sha256Hex(current) === sha256;
  } catch {
    return false;
  }
}
