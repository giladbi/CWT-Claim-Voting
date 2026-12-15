/**
 * Bug fix test, 2026-12-15: a claim whose asset matches more than one CoinGecko
 * coin could not be confirmed.
 *
 * Found by the live run against real CoinGecko: the search for "solana" returns
 * both `solana` (rank 7) and a junk token whose symbol is also SOLANA (rank
 * 5516). Intake then stored the candidate with `rule: null`, and confirm threw
 * `not_confirmable`, so the claim could never be created.
 *
 * The fix keeps the best ranked match as a provisional asset, so a rule always
 * exists, and confirm swaps in the coin the submitter picks.
 */

import { describe, expect, it } from "vitest";
import request from "supertest";

import { makeHarness } from "../helpers/harness.js";
import { findClaim } from "../../src/db/repo/claims.js";
import type { PriceRule } from "../../src/core/types.js";

const twoSolana = [
  { id: "solana", symbol: "sol", name: "Solana", market_cap_rank: 7 },
  { id: "barbiecrashbandicootrfk88", symbol: "solana", name: "BarbieCrashBandicootRFK88", market_cap_rank: 5516 },
];

describe("multiple asset options can be confirmed", () => {
  it("keeps a provisional rule and lists the options", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z", { searchResults: twoSolana });
    const trust = await h.makeTrust("alice");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "Solana above 300 at 14:00" });

    expect(res.status).toBe(201);
    const candidate = res.body.candidates[0];
    expect(candidate.checkable).toBe(true);
    expect(candidate.rule).not.toBeNull();
    expect(candidate.rule.asset.id).toBe("solana");
    expect(candidate.assetOptions).toHaveLength(2);
    expect(candidate.assetOptions[0].id).toBe("solana");
  });

  it("confirms with the coin the submitter picks", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z", { searchResults: twoSolana });
    const trust = await h.makeTrust("alice");

    const draft = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "Solana above 300 at 14:00" });

    const confirmed = await request(h.app)
      .post(`/api/v1/drafts/${draft.body.draft_id}/confirm`)
      .set("Cookie", h.cookie(trust))
      .send({
        token: draft.body.draft_token,
        picks: [{ index: 0, asset_id: "barbiecrashbandicootrfk88" }],
      });

    expect(confirmed.status).toBe(201);
    const claimId = confirmed.body.claims[0].id as string;
    const claim = await findClaim(h.db, claimId);
    expect(claim).not.toBeNull();
    const rule = claim!.rule as PriceRule;
    expect(rule.asset.id).toBe("barbiecrashbandicootrfk88");
    expect(rule.target_usd).toBe("300");
    expect(rule.direction).toBe("above");
  });

  it("asks for a coin when options exist and none is sent", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z", { searchResults: twoSolana });
    const trust = await h.makeTrust("alice");

    const draft = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "Solana above 300 at 14:00" });

    const confirmed = await request(h.app)
      .post(`/api/v1/drafts/${draft.body.draft_id}/confirm`)
      .set("Cookie", h.cookie(trust))
      .send({ token: draft.body.draft_token, picks: [{ index: 0 }] });

    expect(confirmed.status).toBe(422);
    expect(confirmed.body.error.code).toBe("need_asset_choice");
    expect(confirmed.body.error.assetOptions).toHaveLength(2);
  });

  it("confirms a single match with no pick", async () => {
    const h = await makeHarness();
    const trust = await h.makeTrust("alice");

    const draft = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "Solana above 300 at 14:00" });

    const confirmed = await request(h.app)
      .post(`/api/v1/drafts/${draft.body.draft_id}/confirm`)
      .set("Cookie", h.cookie(trust))
      .send({ token: draft.body.draft_token, picks: [{ index: 0 }] });

    expect(confirmed.status).toBe(201);
    const claim = await findClaim(h.db, confirmed.body.claims[0].id as string);
    expect((claim!.rule as PriceRule).asset.id).toBe("solana");
  });
});
