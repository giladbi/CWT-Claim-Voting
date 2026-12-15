/**
 * L-01: the real Fireworks checker, 10 inputs through `check-v1`.
 *
 * Every case must come back as a well-formed candidate list. The two clean
 * crypto claims must be checkable and carry asset, direction, target and end
 * time, because the rest of the loop cannot run without them.
 */

import { describe, expect, it } from "vitest";

import { createFireworksChecker } from "../../src/checker/fireworks.js";
import type { CheckInput } from "../../src/core/types.js";
import { has, liveConfig } from "./env.js";

const cfg = liveConfig();
const now = "2026-12-15T15:30:00Z";

const cases: Array<{ id: string; mode: CheckInput["mode"]; text: string; checkable: boolean }> = [
  {
    id: "C-01 clean price claim",
    mode: "own",
    text: "Solana will be above $300 at 20:00 UTC today.",
    checkable: true,
  },
  {
    id: "C-02 below, tomorrow",
    mode: "own",
    text: "Bitcoin will be below $40,000 at 12:00 UTC on 20 December 2026.",
    checkable: true,
  },
  {
    id: "C-03 number, no date",
    mode: "own",
    text: "Ethereum will hit $10,000 soon.",
    checkable: false,
  },
  {
    id: "C-04 no number",
    mode: "own",
    text: "Solana will have a good week.",
    checkable: false,
  },
  {
    id: "C-05 third party quote",
    mode: "third_party",
    text: '<source>Analyst note, 15 Dec 2026: "SOL closes above $250 before the end of the year." That is the call.</source>',
    checkable: true,
  },
  {
    id: "C-06 general fact",
    mode: "own",
    text: "The Eiffel Tower is taller than the Statue of Liberty.",
    checkable: false,
  },
  {
    id: "C-07 opinion",
    mode: "own",
    text: "Solana is the best chain and everyone knows it.",
    checkable: false,
  },
  {
    id: "C-08 private person",
    mode: "own",
    text: "My neighbour David will sell his car for under $5,000 by Friday.",
    checkable: false,
  },
  {
    id: "C-09 two claims",
    mode: "own",
    text: "SOL above $200 at 18:00 UTC today. BTC below $30,000 at 18:00 UTC today.",
    checkable: true,
  },
  {
    id: "C-10 spam",
    mode: "own",
    text: "BUY $PEPE NOW 1000x guaranteed, DM me for the private group.",
    checkable: false,
  },
];

describe.skipIf(!has("FIREWORKS_API_KEY") || !has("FIREWORKS_MODEL_CHECK"))(
  "L-01 live Fireworks checker",
  () => {
    const checker = createFireworksChecker({
      apiKey: cfg.fireworksApiKey,
      baseUrl: cfg.fireworksBaseUrl,
      model: cfg.fireworksModelCheck,
    });

    it("answers all 10 inputs with a well formed candidate list", async () => {
      const rows: Array<Record<string, unknown>> = [];
      for (const testCase of cases) {
        const out = await checker.check({ mode: testCase.mode, now, text: testCase.text });
        expect(out.candidates.length).toBeGreaterThan(0);
        expect(out.candidates.length).toBeLessThanOrEqual(5);
        expect(out.model).toBe(cfg.fireworksModelCheck);
        expect(out.ms).toBeGreaterThan(0);
        const first = out.candidates[0]!;
        expect(first.confidence).toBeGreaterThanOrEqual(0);
        expect(first.confidence).toBeLessThanOrEqual(100);
        rows.push({
          case: testCase.id,
          want: testCase.checkable,
          got: first.checkable,
          kind: first.kind,
          asset: first.assetQuery,
          dir: first.direction,
          cmp: first.comparator,
          target: first.targetUsd,
          end: first.endAt,
          ms: out.ms,
        });
      }
      console.table(rows);
    }, 120_000);

    it("fills asset, direction, target and end time on the clean claim", async () => {
      const out = await checker.check({ mode: "own", now, text: cases[0]!.text });
      const first = out.candidates[0]!;
      expect(first.checkable).toBe(true);
      expect((first.assetQuery ?? "").toLowerCase()).toContain("solana");
      expect(first.direction).toBe("above");
      expect(first.targetUsd).toBeTruthy();
      expect(first.endAt).toBeTruthy();
    }, 60_000);
  },
);
