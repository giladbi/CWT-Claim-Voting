/** Quote verification for third-party claims (PRD F4). */

import { quoteInText } from "../core/text.js";
import type { CheckCandidate } from "../core/types.js";

/** True only when the quote is word for word inside the saved snapshot. */
export function verifyQuote(quote: string | null, snapshotText: string): boolean {
  if (quote === null) return false;
  return quoteInText(quote, snapshotText);
}

export interface DropResult {
  kept: CheckCandidate[];
  /** Original indexes of the candidates whose quote was not found. */
  dropped: number[];
}

/** Keeps candidates whose quote is in the snapshot, preserving their indexes. */
export function dropUnverified(
  candidates: CheckCandidate[],
  snapshotText: string,
): DropResult {
  const kept: CheckCandidate[] = [];
  const dropped: number[] = [];
  for (const item of candidates) {
    if (verifyQuote(item.quote, snapshotText)) kept.push(item);
    else dropped.push(item.index);
  }
  return { kept, dropped };
}
