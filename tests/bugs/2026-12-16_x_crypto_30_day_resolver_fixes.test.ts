/**
 * Bug fix tests, 2026-12-16, from docs/2026-12-15_bugs_x_crypto_30_day_resolver_test.md:
 *   bug 1: a past third-party post is read at its post time, not today;
 *   bug 2: "$BTC" is cleaned to "BTC" and only an exact match is auto-picked;
 *   bug 5: one spam flag drops only that candidate on a third-party post;
 *   bug 6: a sent but unconfirmed memo is "not found yet", not "Hash does not match";
 *   bug 7: touch_by over a long window is fetched in chunks under a day;
 *   bug 8: a touch_by target already met at intake is refused with already_true.
 */

import { describe, expect, it } from "vitest";
import request from "supertest";

import { makeHarness, candidateFor } from "../helpers/harness.js";
import { runAnchorJob } from "../../src/anchor/job.js";
import { findReceipt, insertReceipt } from "../../src/db/repo/receipts.js";
import { cleanAssetQuery } from "../../src/claims/intake.js";
import { createCoinGeckoPriceResolver } from "../../src/resolvers/coingeckoPrice.js";
import { registerResolver } from "../../src/resolvers/resolver.js";
import { buildMemo } from "../../src/receipts/verify.js";
import { canonicalJson, sha256Hex } from "../../src/receipts/hash.js";
import type { Anchor, ClaimForResolve, PriceRule } from "../../src/core/types.js";

const priceCandidate = (partial: Partial<Parameters<typeof candidateFor>[0]> = {}) =>
  candidateFor({
    statement: "Ethereum will be above $1,900",
    assetQuery: "ethereum",
    direction: "above",
    comparator: "at_time",
    targetUsd: "1900",
    endAt: "2026-12-15T14:00:00Z",
    ...partial,
  });

describe("bug 1: a past third-party post is read at its post time", () => {
  it("a post from 30 days ago with an end in the past is outcome_known, not a fresh claim", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    h.checkerOutput(() => [priceCandidate({ endAt: "2026-11-17T23:59:00Z", quote: "test $1,900 today" })]);
    const trust = await h.makeTrust("alice");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({
        mode: "third_party",
        text: "ETH can test $1,900 today",
        source_author: "kriptopratic",
        source_posted_at: "2026-11-17T07:52:21Z",
      });

    expect(res.status).toBe(201);
    const c = res.body.candidates[0];
    expect(c.checkable).toBe(false);
    expect(c.reason.code).toBe("outcome_known");
    expect(c.reason.message).toMatch(/ended on 2026-11-17/);
  });

  it("a post whose end is still ahead starts the rule at the post time", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    h.checkerOutput(() => [priceCandidate({ endAt: "2026-12-20T23:59:00Z", quote: "above 1900 by the end" })]);
    const trust = await h.makeTrust("alice");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({
        mode: "third_party",
        text: "ETH above 1900 by the end of next week",
        source_author: "kriptopratic",
        source_posted_at: "2026-12-10T08:00:00Z",
      });

    expect(res.status).toBe(201);
    const rule = res.body.candidates[0].rule as PriceRule;
    expect(rule.start_at).toBe("2026-12-10T08:00:00Z");
  });
});

describe("bug 2: cashtag asset names pick the right coin", () => {
  it("cleans $, #, .X and USDT suffixes", () => {
    expect(cleanAssetQuery("$BTC")).toBe("BTC");
    expect(cleanAssetQuery("#ETH")).toBe("ETH");
    expect(cleanAssetQuery("ETH.X")).toBe("ETH");
    expect(cleanAssetQuery("SOLUSDT")).toBe("SOL");
  });

  it("$BTC becomes bitcoin, not the token named BTC25", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z", {
      searchResults: [
        { id: "btc25", symbol: "btc25", name: "BTC25", market_cap_rank: 8631 },
        { id: "bitcoin", symbol: "btc", name: "Bitcoin", market_cap_rank: 1 },
      ],
    });
    h.checkerOutput(() => [priceCandidate({ assetQuery: "$BTC", targetUsd: "49000" })]);
    const trust = await h.makeTrust("alice");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "99.99% chance $BTC dumps below 49K" });

    expect(res.status).toBe(201);
    const c = res.body.candidates[0];
    expect(c.rule.asset.id).toBe("bitcoin");
    expect(c.assetOptions).toHaveLength(0);
  });

  it("no exact match: options are offered and nothing is auto-picked", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z", {
      searchResults: [{ id: "qwecoin", symbol: "qw", name: "Qwecoin", market_cap_rank: 500 }],
    });
    h.checkerOutput(() => [priceCandidate({ assetQuery: "$QWE" })]);
    const trust = await h.makeTrust("alice");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "QWE above 1900" });

    expect(res.status).toBe(201);
    expect(res.body.candidates[0].assetOptions).toHaveLength(1);
    const confirmed = await request(h.app)
      .post(`/api/v1/drafts/${res.body.draft_id}/confirm`)
      .set("Cookie", h.cookie(trust))
      .send({ token: res.body.draft_token, picks: [{ index: 0 }] });
    expect(confirmed.status).toBe(422);
    expect(confirmed.body.error.code).toBe("need_asset_choice");
  });
});

describe("bug 5: one spam flag does not refuse a third-party post", () => {
  it("keeps the clean candidate when another is flagged spam", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    h.checkerOutput(() => [
      priceCandidate({ statement: "spam", quote: "join our telegram", flags: ["spam"] }),
      priceCandidate({ statement: "Bitcoin above 43,300", quote: "LONG BTC target 43300", assetQuery: "bitcoin", targetUsd: "43300" }),
    ]);
    const trust = await h.makeTrust("alice");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "third_party", text: "LONG BTC target 43300, join our telegram channel", source_author: "gorg1" });

    expect(res.status).toBe(201);
    expect(res.body.candidates).toHaveLength(1);
    expect(res.body.candidates[0].statement).toContain("43,300");
  });

  it("refuses the whole draft when every candidate is spam", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    h.checkerOutput(() => [priceCandidate({ flags: ["spam"], quote: "join our telegram" })]);
    const trust = await h.makeTrust("alice");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "third_party", text: "join our telegram channel", source_author: "gorg1" });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("flagged");
  });
});

describe("bug 6: a sent but unconfirmed memo is not a mismatch", () => {
  const record = JSON.stringify({ id: "r_test1", result: "right" });
  const sha = sha256Hex(canonicalJson(JSON.parse(record)));

  function customAnchor(state: { memo: string | null }): Anchor {
    return {
      id: "fake-sent",
      cluster: "devnet",
      async send() {
        return { signature: "SigNotVisibleYet" };
      },
      async read() {
        return { memo: state.memo, slot: state.memo ? 1 : 0, blockTime: state.memo ? 1 : null };
      },
    };
  }

  it("stays pending and the verify page says the memo is not found yet", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    await insertReceipt(h.db, {
      id: "r_test1",
      claimId: null,
      kind: "claim_settlement",
      recordJson: record,
      sha256: sha,
      supersedesId: null,
      cluster: "devnet",
      createdAt: "2026-12-15T12:00:00.000Z",
    });
    const state: { memo: string | null } = { memo: null };
    const anchor = customAnchor(state);
    // The app and the job must share one anchor: override the harness anchor in place.
    h.anchor.send = anchor.send;
    h.anchor.read = anchor.read;

    const first = await runAnchorJob({ db: h.db, clock: h.clock, anchor, confirmWaitMs: 0, confirmReads: 2 });
    expect(first.anchored).toBe(0);
    expect(first.unconfirmed).toBe(1);
    const pending = (await findReceipt(h.db, "r_test1"))!;
    expect(pending.anchorStatus).toBe("pending");
    expect(pending.txSignature).toBe("SigNotVisibleYet");

    const page = await request(h.app).get("/verify/r_test1");
    expect(page.text).toContain("Memo not found on Solana yet");
    expect(page.text).not.toContain("Hash does not match");

    state.memo = buildMemo("r_test1", sha);
    const second = await runAnchorJob({ db: h.db, clock: h.clock, anchor, confirmWaitMs: 0, confirmReads: 2 });
    expect(second.recovered).toBe(1);
    const done = (await findReceipt(h.db, "r_test1"))!;
    expect(done.anchorStatus).toBe("anchored");
    const okPage = await request(h.app).get("/verify/r_test1");
    expect(okPage.text).toContain("Hash matches");
  });
});

describe("bug 7: touch_by over a long window is fetched in chunks under a day", () => {
  it("splits the range and finds a short spike", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    const start = Date.parse("2026-11-28T20:49:51Z");
    const end = Date.parse("2026-11-29T23:59:00Z");
    const spike = Date.parse("2026-11-29T16:53:00Z");
    const points: Array<[number, number]> = [];
    for (let t = start + 3600_000; t <= end; t += 3600_000) points.push([t, 0.93]);
    points.push([spike, 0.9558]);
    h.setSeries("ripple", points);
    const resolver = createCoinGeckoPriceResolver(h.coingecko, { now: () => h.clock.now() });
    registerResolver(resolver);

    const claim: ClaimForResolve = {
      id: "c_test",
      kind: "crypto_price",
      rule: {
        asset: { type: "coingecko_id", id: "ripple", symbol: "xrp", name: "XRP" },
        direction: "above",
        comparator: "touch_by",
        target_usd: "0.95",
        start_at: "2026-11-28T20:49:51Z",
        end_at: "2026-11-29T23:59:00Z",
      },
      closesAt: "2026-11-29T10:00:00Z",
    };
    const result = await resolver.resolve(claim, new Date("2026-12-15T12:00:00Z"));
    expect(result.status).toBe("final");
    if (result.status !== "final") return;
    expect(result.outcome).toBe("right");
    expect(result.decisiveAt).toBe("2026-11-29T16:53:00Z");

    const rangeCalls = h.coingecko.calls.filter((c) => c.method === "marketChartRange");
    expect(rangeCalls.length).toBeGreaterThan(1);
    for (const call of rangeCalls) {
      const [, from, to] = call.args as [string, number, number];
      expect(to - from).toBeLessThanOrEqual(23 * 3600);
    }
  });
});

describe("bug 8: a touch_by target already met is refused", () => {
  it("refuses 'above 1' when Bitcoin is at 90,000", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    h.checkerOutput(() => [
      priceCandidate({
        statement: "Bitcoin will reach $1 or more",
        assetQuery: "bitcoin",
        comparator: "touch_by",
        targetUsd: "1",
        endAt: "2026-12-16T14:00:00Z",
      }),
    ]);
    const trust = await h.makeTrust("alice");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "BTC will reach $1 or more by tomorrow" });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("already_true");
    expect(res.body.error.message).toContain("already met");
  });
});
