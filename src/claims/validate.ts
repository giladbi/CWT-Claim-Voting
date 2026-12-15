/** Server-side validation of the model's proposal (PRD F3 step 3). */

import type { CheckCandidate } from "../core/types.js";

const REJECT_FLAGS = new Set(["spam", "abuse", "private_person"]);
const TARGET_RE = /^[0-9]+(\.[0-9]+)?$/;
/** A price claim must end at least this far ahead, so there is time to take positions. */
export const MIN_LEAD_MS = 20 * 60_000;
const MAX_LEAD_MS = 365 * 24 * 60 * 60_000;

export interface ValidateOptions {
  now: Date;
  mode: "own" | "third_party";
  text: string;
}

export type ValidateResult =
  | { ok: true; kind: "crypto_price" | "general_fact"; normalised: CheckCandidate }
  | {
      ok: false;
      code: "flagged" | "not_checkable" | "bad_rule" | "outcome_known";
      message: string;
      flags?: string[];
    };

function fail(
  code: "flagged" | "not_checkable" | "bad_rule" | "outcome_known",
  message: string,
  flags?: string[],
): ValidateResult {
  return flags ? { ok: false, code, message, flags } : { ok: false, code, message };
}

function nonEmpty(value: string | null): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function validateCandidate(
  candidate: CheckCandidate,
  opts: ValidateOptions,
): ValidateResult {
  const flagged = candidate.flags.filter((flag) => REJECT_FLAGS.has(flag));
  if (flagged.length > 0) {
    return fail("flagged", `flagged as ${flagged.join(", ")}`, flagged);
  }

  if (!candidate.checkable || candidate.confidence < 70) {
    const reasons: string[] = [];
    if (candidate.missing.length > 0) reasons.push(`missing ${candidate.missing.join(", ")}`);
    if (!candidate.checkable) reasons.push("the model marked it not checkable");
    if (candidate.confidence < 70) {
      reasons.push(`confidence ${candidate.confidence} is below 70`);
    }
    return fail("not_checkable", `not checkable: ${reasons.join("; ")}`);
  }

  if (candidate.kind === "other") {
    return fail("not_checkable", "not checkable: kind other");
  }

  if (candidate.kind === "crypto_price") {
    if (!nonEmpty(candidate.assetQuery)) {
      return fail("bad_rule", "bad rule: missing asset");
    }
    if (candidate.direction === null) {
      return fail("bad_rule", "bad rule: missing direction");
    }
    if (candidate.comparator === null) {
      return fail("bad_rule", "bad rule: missing comparator");
    }
    if (!nonEmpty(candidate.targetUsd)) {
      return fail("bad_rule", "bad rule: missing number");
    }
    if (!TARGET_RE.test(candidate.targetUsd)) {
      return fail("bad_rule", "bad rule: target_usd must be a positive decimal");
    }
    const target = Number(candidate.targetUsd);
    if (!Number.isFinite(target) || target <= 0) {
      return fail("bad_rule", "bad rule: target_usd must be a positive decimal");
    }
    if (!nonEmpty(candidate.endAt)) {
      return fail("bad_rule", "bad rule: missing date");
    }
    const endMs = Date.parse(candidate.endAt);
    if (!Number.isFinite(endMs)) {
      return fail("bad_rule", "bad rule: end_at must be a valid ISO time");
    }
    const leadMs = endMs - opts.now.getTime();
    if (leadMs <= 0) {
      // Give the end time: "before today" is wrong for a claim that ended earlier the same day (bug N6).
      const ended = new Date(endMs).toISOString().slice(0, 16).replace("T", " at ");
      return fail("outcome_known", `outcome known: this claim ended on ${ended} UTC, which has already passed`);
    }
    if (leadMs < MIN_LEAD_MS) {
      const minutes = Math.floor(leadMs / 60_000);
      return fail(
        "bad_rule",
        `bad rule: the end time is ${minutes} minutes from now, and it must be at least ${MIN_LEAD_MS / 60_000} minutes ahead`,
      );
    }
    if (leadMs > MAX_LEAD_MS) {
      return fail("bad_rule", "bad rule: end_at must be at most 365 days ahead");
    }

    return {
      ok: true,
      kind: "crypto_price",
      normalised: {
        ...candidate,
        assetQuery: candidate.assetQuery.trim(),
        targetUsd: candidate.targetUsd,
        endAt: new Date(endMs).toISOString(),
      },
    };
  }

  if (!nonEmpty(candidate.statement)) {
    return fail("bad_rule", "bad rule: a general fact needs a statement");
  }

  return {
    ok: true,
    kind: "general_fact",
    normalised: {
      ...candidate,
      statement: candidate.statement.trim(),
      assetQuery: null,
      direction: null,
      comparator: null,
      targetUsd: null,
      endAt: null,
    },
  };
}
