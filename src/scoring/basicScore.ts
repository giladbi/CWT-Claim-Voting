/**
 * basic-score-v1: the one public scoring rule (PRD 7.1 to 7.4).
 * Every stored value is an integer. The only float code lives in wilson.ts.
 */

import type {
  Outcome,
  ScoreEvent,
  ScoreView,
  SettlementInput,
  Side,
} from "../core/types.js";
import { wilson } from "./wilson.js";

export const METHOD = "basic-score-v1";

// PRD 7.1 constants.
export const START_CP = 100000; // 1,000 points
export const K_CP = 2000; // 20 points, most one claim can move a score
export const FLOOR_CP = 10000; // 100 points, lowest shown score
export const PRIOR_BP = 20000; // two virtual votes on each side
export const SLOW = 5; // slow start: outcome changes are multiplied by n / (n + 5)
export const MIN_SETTLED = 10; // no rank and no extra vote weight below this
export const WEIGHT_FULL_AT_CP = 20000; // 200 points above start gives weight 2
export const PART_CP = 20; // 0.2 point per accepted action
export const PART_CAP_CP = 100; // at most 1 point per UTC day
export const MIN_WEIGHT_BP = 10000;
export const MAX_WEIGHT_BP = 20000;

/**
 * Crowd share for the side whose prior-inclusive weight is `rightWeightBp`
 * (PRD 7.2):
 *   floor(((W_s + PRIOR_BP) * 10000 + D / 2) / D), D = W_total + 2 * PRIOR_BP
 * The doubled numerator below is the same formula in exact integer form.
 *
 * The first argument is W_s, the weight of the side whose share is wanted
 * (the right side when computing share_right_at_close); the second is the
 * weight of the other side.
 */
export function crowdShareBp(rightWeightBp: number, wrongWeightBp: number): number {
  const total = rightWeightBp + wrongWeightBp + 2 * PRIOR_BP;
  return Math.floor(((rightWeightBp + PRIOR_BP) * 20000 + total) / (2 * total));
}

/**
 * Participation rise for one accepted action (PRD 7.1 row 8): 20 cp, capped so
 * a Trust ID gains at most PART_CAP_CP (1 point) per UTC day.
 */
export function participationDelta(alreadyTodayCp: number): number {
  return Math.min(PART_CP, Math.max(0, PART_CAP_CP - alreadyTodayCp));
}

/**
 * Score change for one voter (PRD 7.3 rows 1 and 2).
 * Same side as the outcome: + floor((K * (10000 - share) + 5000) / 10000).
 * Different side: - floor((K * share + 5000) / 10000).
 */
export function changeForVote(side: Side, outcome: Outcome, shareBp: number): number {
  if (outcome === "void") return 0;
  if (side === outcome) {
    return Math.floor((K_CP * (10000 - shareBp) + 5000) / 10000);
  }
  return -Math.floor((K_CP * shareBp + 5000) / 10000);
}

/**
 * Builds the score events for one settled claim (PRD 7.3).
 * The claim's track comes from input.track.
 *
 * A void outcome yields no events at all (row 6). A vote cast at or after
 * decisiveAt is late: result "late", delta 0, not counted in n (row 3).
 */
export function buildSettlementEvents(input: SettlementInput): ScoreEvent[] {
  if (input.outcome === "void") return [];

  const events: ScoreEvent[] = [];
  const base = {
    claimId: input.claimId,
    settlementId: null,
    track: input.track,
    method: METHOD,
    day: input.day,
    createdAt: input.decidedAt,
  };

  for (const vote of input.votes) {
    const late = input.decisiveAt !== null && vote.votedAt >= input.decisiveAt;
    events.push({
      ...base,
      trustId: vote.trustId,
      kind: "position",
      result: late ? "late" : input.outcome,
      shareBp: vote.shareBpAtVote,
      deltaCp: late ? 0 : changeForVote(vote.side, input.outcome, vote.shareBpAtVote),
    });
  }

  // Claim maker (rows 4 and 5): treated as a "right" position at the close share.
  events.push({
    ...base,
    trustId: input.claimantTrustId,
    kind: "claimant",
    result: input.outcome,
    shareBp: input.shareRightAtCloseBp,
    deltaCp: changeForVote("right", input.outcome, input.shareRightAtCloseBp),
  });

  return events;
}

/**
 * Shown score (PRD 7.4):
 *   display_cp = max(FLOOR_CP, START_CP + trunc(S * n / (n + SLOW)) + P)
 * S = sum of position and claimant deltas with result right or wrong,
 * n = their count, P = sum of participation deltas. trunc rounds toward zero.
 */
export function displayScoreCp(events: ScoreEvent[]): number {
  let s = 0;
  let n = 0;
  let p = 0;
  for (const event of events) {
    if (event.kind === "participation") {
      p += event.deltaCp;
      continue;
    }
    if (
      (event.kind === "position" || event.kind === "claimant") &&
      (event.result === "right" || event.result === "wrong")
    ) {
      s += event.deltaCp;
      n += 1;
    }
  }
  return Math.max(FLOOR_CP, START_CP + Math.trunc((s * n) / (n + SLOW)) + p);
}

/**
 * Vote weight (PRD 7.4): 10000 until MIN_SETTLED positions, then
 * clamp(10000 + (display_cp - START_CP) * 10000 / WEIGHT_FULL_AT_CP, 10000, 20000).
 * Integer division, truncating toward zero.
 */
export function voteWeightBp(displayCp: number, n: number): number {
  if (n < MIN_SETTLED) return MIN_WEIGHT_BP;
  const raw = MIN_WEIGHT_BP + Math.trunc(((displayCp - START_CP) * 10000) / WEIGHT_FULL_AT_CP);
  return Math.min(MAX_WEIGHT_BP, Math.max(MIN_WEIGHT_BP, raw));
}

/** Full score view for a profile (PRD 7.4). */
export function scoreView(trustId: string, events: ScoreEvent[]): ScoreView {
  let right = 0;
  let wrong = 0;
  const breakdown = { prediction: 0, fact: 0, participation: 0 };

  for (const event of events) {
    if (event.track === "prediction" || event.track === "fact") {
      breakdown[event.track] += event.deltaCp;
    } else if (event.track === "participation") {
      breakdown.participation += event.deltaCp;
    }
    if (event.kind !== "position" && event.kind !== "claimant") continue;
    if (event.result === "right") right += 1;
    else if (event.result === "wrong") wrong += 1;
  }

  const settled = right + wrong;
  return {
    trustId,
    displayCp: displayScoreCp(events),
    n: settled,
    ranked: settled >= MIN_SETTLED,
    hitRate: settled > 0 ? right / settled : null,
    range: wilson(right, settled),
    breakdown,
  };
}
