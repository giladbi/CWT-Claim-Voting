import type { CheckInput, CheckOutput } from "../core/types.js";
import { createFakeChecker } from "./fake.js";
import { PROMPT_VERSION } from "./prompts/check-v1.js";

/**
 * Checker used when MOCK_EXTERNAL=1. It returns one plausible crypto candidate
 * so the whole flow can be clicked through without keys. Pages show the mock
 * banner while it is in use.
 */
export function createMockChecker(): ReturnType<typeof createFakeChecker> {
  return createFakeChecker((input: CheckInput): CheckOutput => {
    const endAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    return {
      candidates: [
        {
          index: 0,
          checkable: true,
          kind: "crypto_price",
          statement: `Mock claim from: ${input.text.slice(0, 60)}`,
          quote: input.mode === "third_party" ? input.text.slice(0, 80) : null,
          assetQuery: "bitcoin",
          direction: "above",
          comparator: "at_time",
          targetUsd: "150000",
          endAt,
          missing: [],
          flags: [],
          confidence: 90,
          note: "Mock mode candidate.",
        },
      ],
      model: "mock-checker",
      promptVersion: PROMPT_VERSION,
      ms: 1,
    };
  });
}
