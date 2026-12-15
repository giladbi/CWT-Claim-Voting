/**
 * Bug fix test, 2026-12-15 (bug B, found live): "Bitcoin will be above $45,300
 * at 22:01 UTC today" gave confirm 422 need_asset_choice, although rule.asset
 * was bitcoin (rank 1) and the only other option was a junk token whose symbol
 * is also BITCOIN (HarryPotterObamaSonic10Inu, rank 1219).
 *
 * The fix: confirm without asset_id uses rule.asset when the top option is the
 * rule's asset, has a market cap rank, and every other option is unranked or
 * ranked at least DOMINANT_RANK_RATIO (1000) times lower. Closer cases, such as
 * Solana rank 7 against a token at rank 5516 in
 * 2026-12-15_multiple_asset_options_confirm_fix.test.ts, still ask.
 */

import { describe, expect, it } from "vitest";
import request from "supertest";

import { makeHarness, candidateFor } from "../helpers/harness.js";
import { findClaim } from "../../src/db/repo/claims.js";
import { isDominantAsset } from "../../src/claims/confirm.js";
import type { PriceRule } from "../../src/core/types.js";

const bitcoinAndJunk = [
  { id: "bitcoin", symbol: "btc", name: "Bitcoin", market_cap_rank: 1 },
  { id: "harrypotterobamasonic10inu", symbol: "bitcoin", name: "HarryPotterObamaSonic10Inu", market_cap_rank: 1219 },
];

const bitcoinClaim = () =>
  candidateFor({
    statement: "Bitcoin will be above $45,300 at 22:01 UTC today",
    assetQuery: "bitcoin",
    direction: "above",
    comparator: "at_time",
    targetUsd: "45300",
    endAt: "2026-12-15T22:01:00Z",
  });

describe("bug B: a clearly dominant coin is used without asking", () => {
  it("confirms Bitcoin with no asset_id", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z", { searchResults: bitcoinAndJunk });
    h.checkerOutput(() => [bitcoinClaim()]);
    const trust = await h.makeTrust("alice");

    const draft = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "Bitcoin will be above $45,300 at 22:01 UTC today" });
    expect(draft.status).toBe(201);
    expect(draft.body.candidates[0].rule.asset.id).toBe("bitcoin");
    expect(draft.body.candidates[0].assetOptions).toHaveLength(2);

    const confirmed = await request(h.app)
      .post(`/api/v1/drafts/${draft.body.draft_id}/confirm`)
      .set("Cookie", h.cookie(trust))
      .send({ token: draft.body.draft_token, picks: [{ index: 0 }] });

    expect(confirmed.status).toBe(201);
    const claim = await findClaim(h.db, confirmed.body.claims[0].id as string);
    const rule = claim!.rule as PriceRule;
    expect(rule.asset.id).toBe("bitcoin");
    expect(rule.target_usd).toBe("45300");
  });

  it("still lets the submitter pick the other coin", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z", { searchResults: bitcoinAndJunk });
    h.checkerOutput(() => [bitcoinClaim()]);
    const trust = await h.makeTrust("alice");

    const draft = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "Bitcoin will be above $45,300 at 22:01 UTC today" });
    const confirmed = await request(h.app)
      .post(`/api/v1/drafts/${draft.body.draft_id}/confirm`)
      .set("Cookie", h.cookie(trust))
      .send({ token: draft.body.draft_token, picks: [{ index: 0, asset_id: "harrypotterobamasonic10inu" }] });

    expect(confirmed.status).toBe(201);
    const claim = await findClaim(h.db, confirmed.body.claims[0].id as string);
    expect((claim!.rule as PriceRule).asset.id).toBe("harrypotterobamasonic10inu");
  });

  it("decides dominance only on clear cases", () => {
    const rule = { asset: { id: "bitcoin" } };
    const opt = (id: string, marketCapRank: number | null) => ({ id, symbol: id, name: id, marketCapRank });
    expect(isDominantAsset({ rule, assetOptions: [opt("bitcoin", 1), opt("junk", 1219)] })).toBe(true);
    expect(isDominantAsset({ rule, assetOptions: [opt("bitcoin", 1), opt("junk", null)] })).toBe(true);
    // Too close: ask.
    expect(isDominantAsset({ rule, assetOptions: [opt("bitcoin", 1), opt("junk", 500)] })).toBe(false);
    expect(isDominantAsset({ rule: { asset: { id: "solana" } }, assetOptions: [opt("solana", 7), opt("junk", 5516)] })).toBe(false);
    // Top option is not the rule's asset, or has no rank: ask.
    expect(isDominantAsset({ rule, assetOptions: [opt("other", 1), opt("bitcoin", 5000)] })).toBe(false);
    expect(isDominantAsset({ rule, assetOptions: [opt("bitcoin", null), opt("junk", null)] })).toBe(false);
    expect(isDominantAsset({ rule: null, assetOptions: [opt("bitcoin", 1), opt("junk", 5000)] })).toBe(false);
  });
});
