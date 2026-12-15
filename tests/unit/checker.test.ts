import { describe, expect, it } from "vitest";
import type { CheckInput } from "../../src/core/types.js";
import { dropUnverified, verifyQuote } from "../../src/claims/quote.js";
import { validateCandidate } from "../../src/claims/validate.js";
import { candidate, createFakeChecker, fakeOutput } from "../../src/checker/fake.js";

const NOW = new Date("2026-12-15T12:00:00Z");

function isoIn(ms: number): string {
  return new Date(NOW.getTime() + ms).toISOString();
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function priceCandidate(partial: Parameters<typeof candidate>[0] = {}) {
  return candidate({
    kind: "crypto_price",
    assetQuery: "solana",
    direction: "above",
    comparator: "at_time",
    targetUsd: "300",
    endAt: isoIn(3 * HOUR),
    ...partial,
  });
}

function opts() {
  return { now: NOW, mode: "own" as const, text: "Solana will be above $300 in three hours" };
}

// ---------------------------------------------------------------------------
// U-10: quote verification
// ---------------------------------------------------------------------------

describe("U-10 quote verification", () => {
  it("accepts a quote after whitespace and curly-quote normalising", () => {
    const text = "He wrote:\n  “Bitcoin   will hit $100,000”\nbefore the weekend.";
    expect(verifyQuote("Bitcoin will hit $100,000", text)).toBe(true);
  });

  it("rejects a quote with one changed word", () => {
    const text = "Bitcoin will hit $100,000 before the weekend.";
    expect(verifyQuote("Bitcoin will reach $100,000", text)).toBe(false);
  });

  it("rejects an empty or null quote", () => {
    expect(verifyQuote("", "any text at all")).toBe(false);
    expect(verifyQuote(null, "any text at all")).toBe(false);
  });

  it("drops only the unverified candidate and preserves indexes", () => {
    const text = "Solana will be above $300. ETH will be below $2,000.";
    const candidates = [
      candidate({ index: 0, quote: "Solana will be above $300" }),
      candidate({ index: 1, quote: "BTC will be above $1,000,000" }),
      candidate({ index: 2, quote: "ETH will be below $2,000" }),
    ];
    const result = dropUnverified(candidates, text);
    expect(result.kept.map((item) => item.index)).toEqual([0, 2]);
    expect(result.dropped).toEqual([1]);
  });
});

// ---------------------------------------------------------------------------
// U-11: candidate validation
// ---------------------------------------------------------------------------

describe("U-11 candidate validation", () => {
  it("rejects a missing asset", () => {
    const result = validateCandidate(priceCandidate({ assetQuery: null }), opts());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("bad_rule");
    expect(result.message).toMatch(/asset/);
  });

  it('rejects target "abc"', () => {
    const result = validateCandidate(priceCandidate({ targetUsd: "abc" }), opts());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("bad_rule");
    expect(result.message).toMatch(/positive decimal/);
  });

  it('rejects target "-5"', () => {
    const result = validateCandidate(priceCandidate({ targetUsd: "-5" }), opts());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("bad_rule");
    expect(result.message).toMatch(/positive decimal/);
  });

  it("rejects an end time in the past with outcome_known", () => {
    const result = validateCandidate(priceCandidate({ endAt: isoIn(-HOUR) }), opts());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("outcome_known");
    expect(result.message).toMatch(/ended on .* before today/);
  });

  it("rejects an end time 10 minutes ahead", () => {
    const result = validateCandidate(priceCandidate({ endAt: isoIn(10 * MINUTE) }), opts());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("bad_rule");
    expect(result.message).toMatch(/20 minutes/);
  });

  it("rejects an end time 400 days ahead", () => {
    const result = validateCandidate(priceCandidate({ endAt: isoIn(400 * DAY) }), opts());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("bad_rule");
    expect(result.message).toMatch(/365 days/);
  });

  it("rejects confidence 69 as not checkable", () => {
    const result = validateCandidate(priceCandidate({ confidence: 69 }), opts());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("not_checkable");
    expect(result.message).toMatch(/69/);
  });

  it("rejects checkable false with the missing parts named", () => {
    const result = validateCandidate(
      candidate({ checkable: false, missing: ["number", "date"] }),
      opts(),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("not_checkable");
    expect(result.message).toMatch(/number, date/);
  });

  it.each(["spam", "abuse", "private_person"])("rejects the flag %s", (flag) => {
    const result = validateCandidate(priceCandidate({ flags: [flag] }), opts());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("flagged");
    expect(result.flags).toEqual([flag]);
  });

  it("rejects kind other as not checkable", () => {
    const result = validateCandidate(
      candidate({ kind: "other", statement: "Pizza is the best food" }),
      opts(),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("not_checkable");
    expect(result.message).toMatch(/other/);
  });

  it("accepts a good crypto price candidate", () => {
    const endAt = isoIn(3 * HOUR);
    const result = validateCandidate(priceCandidate({ endAt }), opts());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.kind).toBe("crypto_price");
    expect(result.normalised.endAt).toBe(endAt);
    expect(result.normalised.targetUsd).toBe("300");
  });

  it("accepts a good general fact and clears rule fields", () => {
    const result = validateCandidate(
      candidate({
        kind: "general_fact",
        statement: "The Eiffel Tower is in Paris.",
        targetUsd: "1",
        endAt: isoIn(HOUR),
      }),
      opts(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.kind).toBe("general_fact");
    expect(result.normalised.assetQuery).toBeNull();
    expect(result.normalised.targetUsd).toBeNull();
    expect(result.normalised.endAt).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Fake checker
// ---------------------------------------------------------------------------

describe("fake checker", () => {
  it("returns the configured output and records the input", async () => {
    const output = fakeOutput([candidate({ index: 0, statement: "Solana above 300" })]);
    const checker = createFakeChecker(output);
    const input: CheckInput = {
      mode: "own",
      now: NOW.toISOString(),
      text: "Solana will be above $300 in three hours",
    };

    const result = await checker.check(input);

    expect(result).toBe(output);
    expect(checker.inputs).toHaveLength(1);
    expect(checker.inputs[0]).toEqual(input);
  });

  it("builds an output from a function of the input", async () => {
    const checker = createFakeChecker((input) =>
      fakeOutput([candidate({ statement: input.text, confidence: 90 })]),
    );
    const result = await checker.check({ mode: "own", now: NOW.toISOString(), text: "abc" });
    expect(result.candidates[0]?.statement).toBe("abc");
    expect(result.candidates[0]?.confidence).toBe(90);
  });
});
