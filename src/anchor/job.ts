import type { Db } from "../db/db.js";
import type { Clock } from "../core/clock.js";
import { iso } from "../core/clock.js";
import type { Anchor } from "../core/types.js";
import {
  listReceiptsToAnchor,
  markReceiptAnchored,
  markReceiptFailed,
} from "../db/repo/receipts.js";
import { buildMemo, parseMemo } from "../receipts/verify.js";

export interface AnchorJobDeps {
  db: Db;
  clock: Clock;
  anchor: Anchor;
}

export interface AnchorSummary {
  anchored: number;
  failed: number;
  recovered: number;
  errors: Array<{ receiptId: string; message: string }>;
}

/**
 * Sends each pending receipt's memo once. If an earlier attempt left a
 * signature, that transaction is read back first so a record is never sent
 * twice.
 */
export async function runAnchorJob(deps: AnchorJobDeps): Promise<AnchorSummary> {
  const { db, clock, anchor } = deps;
  const summary: AnchorSummary = { anchored: 0, failed: 0, recovered: 0, errors: [] };
  const receipts = await listReceiptsToAnchor(db);
  for (const receipt of receipts) {
    const expected = buildMemo(receipt.id, receipt.sha256);
    try {
      if (receipt.txSignature) {
        const read = await anchor.read(receipt.txSignature);
        const parsed = read.memo ? parseMemo(read.memo) : null;
        if (parsed && parsed.receiptId === receipt.id && parsed.sha256 === receipt.sha256) {
          await markReceiptAnchored(db, receipt.id, receipt.txSignature, iso(clock.now()));
          summary.recovered += 1;
          continue;
        }
      }
      const sent = await anchor.send(expected);
      await markReceiptAnchored(db, receipt.id, sent.signature, iso(clock.now()));
      summary.anchored += 1;
    } catch (error) {
      const message = (error as Error).message ?? "anchor failed";
      await markReceiptFailed(db, receipt.id, message);
      summary.failed += 1;
      summary.errors.push({ receiptId: receipt.id, message });
    }
  }
  return summary;
}
