import type { Db } from "../db/db.js";
import type { Clock } from "../core/clock.js";
import { iso } from "../core/clock.js";
import type { Anchor } from "../core/types.js";
import {
  clearReceiptSignature,
  listReceiptsToAnchor,
  markReceiptAnchored,
  markReceiptFailed,
  markReceiptSent,
} from "../db/repo/receipts.js";
import { buildMemo, parseMemo } from "../receipts/verify.js";

export interface AnchorJobDeps {
  db: Db;
  clock: Clock;
  anchor: Anchor;
  /** Waits between confirmation reads after a send (default 1.2 s, 3 reads). */
  confirmWaitMs?: number;
  confirmReads?: number;
}

export interface AnchorSummary {
  anchored: number;
  failed: number;
  recovered: number;
  /** Sent to Solana, memo not visible yet; the next run reads it again. */
  unconfirmed: number;
  errors: Array<{ receiptId: string; message: string }>;
}

const DEFAULT_CONFIRM_READS = 3;
const DEFAULT_CONFIRM_WAIT_MS = 1200;
/** Looks at an existing signature before it is treated as dropped and sent again. */
const MAX_LOOKS_PER_SIGNATURE = 2;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends each pending receipt's memo and marks it anchored only when the memo
 * is read back from the chain. A signature that is not visible yet stays
 * pending (never "anchored", never "Hash does not match"); one that never
 * lands, or carries another memo, is dropped and sent again on a later run.
 */
export async function runAnchorJob(deps: AnchorJobDeps): Promise<AnchorSummary> {
  const { db, clock, anchor } = deps;
  const confirmReads = deps.confirmReads ?? DEFAULT_CONFIRM_READS;
  const confirmWaitMs = deps.confirmWaitMs ?? DEFAULT_CONFIRM_WAIT_MS;
  const summary: AnchorSummary = { anchored: 0, failed: 0, recovered: 0, unconfirmed: 0, errors: [] };

  const readMemo = async (signature: string): Promise<string | null> => {
    try {
      const read = await anchor.read(signature);
      return read.memo;
    } catch {
      return null;
    }
  };
  const isOurs = (memo: string | null, receiptId: string, sha256: string): boolean => {
    const parsed = memo ? parseMemo(memo) : null;
    return parsed !== null && parsed.receiptId === receiptId && parsed.sha256 === sha256;
  };

  const receipts = await listReceiptsToAnchor(db);
  for (const receipt of receipts) {
    const expected = buildMemo(receipt.id, receipt.sha256);
    try {
      if (receipt.txSignature) {
        const memo = await readMemo(receipt.txSignature);
        if (isOurs(memo, receipt.id, receipt.sha256)) {
          await markReceiptAnchored(db, receipt.id, receipt.txSignature, iso(clock.now()));
          summary.recovered += 1;
          continue;
        }
        if (memo === null && receipt.attempts < MAX_LOOKS_PER_SIGNATURE) {
          await markReceiptSent(db, receipt.id, receipt.txSignature);
          summary.unconfirmed += 1;
          continue;
        }
        const reason =
          memo === null
            ? "previous transaction not found on chain, sending again"
            : "previous transaction carries another memo, sending again";
        await clearReceiptSignature(db, receipt.id, reason);
      }
      const sent = await anchor.send(expected);
      await markReceiptSent(db, receipt.id, sent.signature);
      let confirmed = false;
      for (let i = 0; i < confirmReads; i += 1) {
        if (i > 0) await sleep(confirmWaitMs);
        const memo = await readMemo(sent.signature);
        if (isOurs(memo, receipt.id, receipt.sha256)) {
          confirmed = true;
          break;
        }
      }
      if (confirmed) {
        await markReceiptAnchored(db, receipt.id, sent.signature, iso(clock.now()));
        summary.anchored += 1;
      } else {
        summary.unconfirmed += 1;
      }
    } catch (error) {
      const message = (error as Error).message ?? "anchor failed";
      await markReceiptFailed(db, receipt.id, message);
      summary.failed += 1;
      summary.errors.push({ receiptId: receipt.id, message });
    }
  }
  return summary;
}
