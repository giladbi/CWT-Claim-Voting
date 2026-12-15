import type { Db } from "../db.js";
import type { Receipt } from "../../core/types.js";

interface ReceiptRow {
  id: string;
  claim_id: string | null;
  kind: "claim_settlement" | "daily_root";
  record_json: string;
  sha256: string;
  supersedes_id: string | null;
  cluster: string;
  anchor_status: "pending" | "anchored" | "failed";
  tx_signature: string | null;
  anchored_at: string | null;
  attempts: number;
  last_error: string | null;
  created_at: string;
}

function rowToReceipt(row: ReceiptRow): Receipt {
  return {
    id: row.id,
    claimId: row.claim_id,
    kind: row.kind,
    recordJson: row.record_json,
    sha256: row.sha256,
    supersedesId: row.supersedes_id,
    cluster: row.cluster,
    anchorStatus: row.anchor_status,
    txSignature: row.tx_signature,
    anchoredAt: row.anchored_at,
    attempts: row.attempts,
    lastError: row.last_error,
    createdAt: row.created_at,
  };
}

export async function insertReceipt(
  db: Db,
  r: {
    id: string;
    claimId: string | null;
    kind: "claim_settlement" | "daily_root";
    recordJson: string;
    sha256: string;
    supersedesId: string | null;
    cluster: string;
    createdAt: string;
  },
): Promise<void> {
  await db.run(
    `INSERT INTO receipts (id, claim_id, kind, record_json, sha256, supersedes_id, cluster, anchor_status,
      tx_signature, anchored_at, attempts, last_error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, 0, NULL, ?)`,
    r.id,
    r.claimId,
    r.kind,
    r.recordJson,
    r.sha256,
    r.supersedesId,
    r.cluster,
    r.createdAt,
  );
}

export async function findReceipt(db: Db, id: string): Promise<Receipt | null> {
  const row = await db.get<ReceiptRow>("SELECT * FROM receipts WHERE id = ?", id);
  return row ? rowToReceipt(row) : null;
}

export async function findReceiptByClaim(db: Db, claimId: string): Promise<Receipt | null> {
  const row = await db.get<ReceiptRow>(
    "SELECT * FROM receipts WHERE claim_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
    claimId,
  );
  return row ? rowToReceipt(row) : null;
}

export async function listReceiptsToAnchor(db: Db, maxAttempts = 8, limit = 20): Promise<Receipt[]> {
  const rows = await db.all<ReceiptRow>(
    `SELECT * FROM receipts WHERE anchor_status IN ('pending','failed') AND attempts < ?
     ORDER BY created_at LIMIT ?`,
    maxAttempts,
    limit,
  );
  return rows.map(rowToReceipt);
}

export async function markReceiptAnchored(db: Db, id: string, signature: string, at: string): Promise<void> {
  await db.run(
    "UPDATE receipts SET anchor_status = 'anchored', tx_signature = ?, anchored_at = ?, last_error = NULL WHERE id = ?",
    signature,
    at,
    id,
  );
}

/**
 * A transaction was sent but the memo is not visible on chain yet. The receipt
 * stays pending with its signature; the next job run reads it again.
 */
export async function markReceiptSent(db: Db, id: string, signature: string): Promise<void> {
  await db.run(
    "UPDATE receipts SET anchor_status = 'pending', tx_signature = ?, attempts = attempts + 1, last_error = 'sent to Solana, waiting for confirmation' WHERE id = ?",
    signature,
    id,
  );
}

/** Drops a signature that never landed (or carries the wrong memo) so the next run sends again. */
export async function clearReceiptSignature(db: Db, id: string, reason: string): Promise<void> {
  await db.run(
    "UPDATE receipts SET anchor_status = 'pending', tx_signature = NULL, last_error = ? WHERE id = ?",
    reason.slice(0, 500),
    id,
  );
}

export async function markReceiptFailed(db: Db, id: string, error: string, signature?: string | null): Promise<void> {
  await db.run(
    "UPDATE receipts SET anchor_status = 'failed', attempts = attempts + 1, last_error = ?, tx_signature = COALESCE(?, tx_signature) WHERE id = ?",
    error.slice(0, 500),
    signature ?? null,
    id,
  );
}

export async function markReceiptRetry(db: Db, id: string): Promise<void> {
  await db.run("UPDATE receipts SET anchor_status = 'pending', last_error = NULL WHERE id = ?", id);
}

export async function countReceipts(db: Db, status?: "pending" | "anchored" | "failed"): Promise<number> {
  const row = status
    ? await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM receipts WHERE anchor_status = ?", status)
    : await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM receipts");
  return row?.n ?? 0;
}
