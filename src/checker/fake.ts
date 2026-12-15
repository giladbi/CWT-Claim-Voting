/** A checker for tests: returns a fixed output and records every input. */

import type { CheckCandidate, CheckInput, CheckOutput, Checker } from "../core/types.js";
import { PROMPT_VERSION } from "./prompts/check-v1.js";

export interface FakeChecker extends Checker {
  inputs: CheckInput[];
}

/** Fills every CheckCandidate field with a neutral default. */
export function candidate(partial: Partial<CheckCandidate> = {}): CheckCandidate {
  return {
    index: 0,
    checkable: true,
    kind: "crypto_price",
    statement: "",
    quote: null,
    assetQuery: null,
    direction: null,
    comparator: null,
    targetUsd: null,
    endAt: null,
    missing: [],
    flags: [],
    confidence: 80,
    note: "",
    ...partial,
  };
}

export function createFakeChecker(
  outputs: CheckOutput | ((input: CheckInput) => CheckOutput),
): FakeChecker {
  const inputs: CheckInput[] = [];
  return {
    id: "fake",
    inputs,
    async check(input: CheckInput): Promise<CheckOutput> {
      inputs.push(input);
      if (typeof outputs === "function") return outputs(input);
      return outputs;
    },
  };
}

/** Builds a CheckOutput with the current prompt version and a zero duration. */
export function fakeOutput(candidates: CheckCandidate[], model = "fake-model"): CheckOutput {
  return { candidates, model, promptVersion: PROMPT_VERSION, ms: 0 };
}
