import type { Db } from "../db.js";
import type { TrustReceipt } from "../../core/types.js";

interface TrustReceiptRow {
  id: string;
  trust_id: string;
  sha256: string;
  memo: string;
  signature: string | null;
  slot: string | null;
  status: "pending" | "anchored" | "failed";
  created_at: string;
}

function rowToTrustReceipt(row: TrustReceiptRow): TrustReceipt {
  return {
    id: row.id,
    trustId: row.trust_id,
    sha256: row.sha256,
    memo: row.memo,
    signature: row.signature,
    slot: row.slot,
    status: row.status,
    createdAt: row.created_at,
  };
}

export async function insertTrustReceipt(
  db: Db,
  r: {
    id: string;
    trustId: string;
    sha256: string;
    memo: string;
    createdAt: string;
  },
): Promise<void> {
  await db.run(
    `INSERT INTO trust_receipts (id, trust_id, sha256, memo, signature, slot, status, created_at)
     VALUES (?, ?, ?, ?, NULL, NULL, 'pending', ?)`,
    r.id,
    r.trustId,
    r.sha256,
    r.memo,
    r.createdAt,
  );
}

export async function findTrustReceiptById(db: Db, id: string): Promise<TrustReceipt | null> {
  const row = await db.get<TrustReceiptRow>("SELECT * FROM trust_receipts WHERE id = ?", id);
  return row ? rowToTrustReceipt(row) : null;
}

export async function findLatestTrustReceipt(db: Db, trustId: string): Promise<TrustReceipt | null> {
  const row = await db.get<TrustReceiptRow>(
    "SELECT * FROM trust_receipts WHERE trust_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
    trustId,
  );
  return row ? rowToTrustReceipt(row) : null;
}

export async function markTrustReceiptAnchored(
  db: Db,
  id: string,
  signature: string,
  slot: string | null,
): Promise<void> {
  await db.run(
    "UPDATE trust_receipts SET status = 'anchored', signature = ?, slot = ? WHERE id = ?",
    signature,
    slot,
    id,
  );
}

export async function markTrustReceiptFailed(db: Db, id: string): Promise<void> {
  await db.run("UPDATE trust_receipts SET status = 'failed', signature = NULL, slot = NULL WHERE id = ?", id);
}
