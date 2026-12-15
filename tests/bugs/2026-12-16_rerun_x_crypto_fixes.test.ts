/**
 * Bug fix tests, 2026-12-16, from docs/2026-12-16_rerun_x_crypto_30_day_resolver_test.md:
 *   N1: the same X post sent twice reuses its source, no 500;
 *   N2: a long touch_by claim makes one CoinGecko call and never asks past now;
 *   N3: an already met target refuses only that candidate;
 *   N4: stablecoin cashtags keep their name;
 *   N5: a past post whose target was met since is outcome_known;
 *   N6: "outcome known" gives the end time, not "before today".
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";

import { makeHarness, candidateFor } from "../helpers/harness.js";
import { cleanAssetQuery, baseAssetQuery } from "../../src/claims/intake.js";
import { validateCandidate } from "../../src/claims/validate.js";
import { createCoinGeckoPriceResolver } from "../../src/resolvers/coingeckoPrice.js";
import { clearSourceFetchers, registerSourceFetcher } from "../../src/sources/registry.js";
import type { ClaimForResolve } from "../../src/core/types.js";

const btcTouch = (partial: Parameters<typeof candidateFor>[0] = {}) =>
  candidateFor({
    statement: "Bitcoin will reach $49,000 or less",
    assetQuery: "bitcoin",
    direction: "below",
    comparator: "touch_by",
    targetUsd: "49000",
    endAt: "2026-12-31T23:59:00Z",
    ...partial,
  });

describe("N1: the same X post sent twice", () => {
  beforeEach(() => clearSourceFetchers());
  afterEach(() => clearSourceFetchers());

  it("both checks answer 201 and share one sources row", async () => {
    registerSourceFetcher({
      id: "x-stub",
      canHandle: (url) => url.includes("x.com/"),
      fetch: async (url) => ({
        kind: "x",
        url,
        externalId: "1990000000000000000",
        authorHandle: "kriptopratic",
        postedAt: null,
        text: "ETH above 1900 by the end of the year",
        textOrigin: "post_text",
        fetchedAt: "2026-12-15T12:00:00Z",
      }),
    });
    const h = await makeHarness("2026-12-15T12:00:00Z");
    h.checkerOutput(() => [
      candidateFor({
        statement: "Ethereum will be above $1,900",
        quote: "ETH above 1900",
        assetQuery: "ethereum",
        direction: "above",
        comparator: "at_time",
        targetUsd: "1900",
        endAt: "2026-12-31T23:59:00Z",
      }),
    ]);
    const a = await h.makeTrust("alice");
    const b = await h.makeTrust("bob");
    const body = { mode: "third_party", text: "", source_url: "https://x.com/kriptopratic/status/1990000000000000000" };

    const first = await request(h.app).post("/api/v1/claims/check").set("Cookie", h.cookie(a)).send(body);
    const second = await request(h.app).post("/api/v1/claims/check").set("Cookie", h.cookie(b)).send(body);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const rows = await h.db.all<{ n: number }>("SELECT COUNT(*) AS n FROM sources");
    expect(Number(rows[0]!.n)).toBe(1);
  });
});

describe("N2: one long touch_by claim makes one CoinGecko call", () => {
  it("a 37 day pending claim fetches once and never past now", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    h.setSeries("ripple", [[Date.parse("2026-12-10T00:00:00Z"), 0.7]]);
    const resolver = createCoinGeckoPriceResolver(h.coingecko);
    const claim: ClaimForResolve = {
      id: "c_long",
      kind: "crypto_price",
      rule: {
        asset: { type: "coingecko_id", id: "ripple", symbol: "xrp", name: "XRP" },
        direction: "above",
        comparator: "touch_by",
        target_usd: "0.95",
        start_at: "2026-11-28T00:00:00Z",
        end_at: "2027-01-04T00:00:00Z",
      },
      closesAt: "2026-12-10T00:00:00Z",
    };
    const now = new Date("2026-12-15T12:00:00Z");
    const result = await resolver.resolve(claim, now);
    expect(result.status).toBe("pending");
    const calls = h.coingecko.calls.filter((c) => c.method === "marketChartRange");
    expect(calls).toHaveLength(1);
    const [, , to] = calls[0]!.args as [string, number, number];
    expect(to).toBeLessThanOrEqual(Math.floor(now.getTime() / 1000));
  });
});

describe("N3: an already met target refuses only that candidate", () => {
  it("two candidates, one met: 201 with one refused and one checkable", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    h.checkerOutput(() => [
      btcTouch({ statement: "Bitcoin will reach $1 or more", direction: "above", targetUsd: "1", endAt: "2026-12-20T00:00:00Z" }),
      btcTouch({ statement: "Bitcoin will reach $150,000 or more", direction: "above", targetUsd: "150000", endAt: "2026-12-20T00:00:00Z" }),
    ]);
    const trust = await h.makeTrust("alice");
    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "BTC reaches $1 and then $150,000 by the 20th" });
    expect(res.status).toBe(201);
    const [met, open] = res.body.candidates;
    expect(met.checkable).toBe(false);
    expect(met.reason.code).toBe("already_true");
    expect(open.checkable).toBe(true);
  });

  it("a true past prediction is outcome_known, not 'pick another target'", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    // BTC is at 90,000 in the fake; the post said below 95,000.
    h.checkerOutput(() => [btcTouch({ targetUsd: "95000", quote: "below 95K" })]);
    const trust = await h.makeTrust("alice");
    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "third_party", text: "BTC below 95K by the end of 2026", source_author: "ero_crypto", source_posted_at: "2026-11-20T10:00:00Z" });
    expect(res.status).toBe(201);
    const c = res.body.candidates[0];
    expect(c.checkable).toBe(false);
    expect(c.reason.code).toBe("outcome_known");
    expect(c.reason.message).not.toMatch(/Pick a target/);
  });
});

describe("N4: stablecoin cashtags keep their name", () => {
  it("cleans $USDT, $USDC, TUSD and PYUSD without emptying them", () => {
    expect(cleanAssetQuery("$USDT")).toBe("USDT");
    expect(cleanAssetQuery("$USDC")).toBe("USDC");
    expect(baseAssetQuery("TUSD")).toBe("TUSD");
    expect(baseAssetQuery("PYUSD")).toBe("PYUSD");
    expect(cleanAssetQuery("SOLUSDT")).toBe("SOL");
  });

  it.each([
    ["$USDT", "tether"],
    ["TUSD", "true-usd"],
    ["PYUSD", "paypal-usd"],
    ["SOLUSDT", "solana"],
  ])("%s resolves to %s", async (query, id) => {
    const h = await makeHarness("2026-12-15T12:00:00Z", {
      searchResults: [
        { id: "tether", symbol: "usdt", name: "Tether", market_cap_rank: 3 },
        { id: "true-usd", symbol: "tusd", name: "TrueUSD", market_cap_rank: 400 },
        { id: "paypal-usd", symbol: "pyusd", name: "PayPal USD", market_cap_rank: 100 },
        { id: "solana", symbol: "sol", name: "Solana", market_cap_rank: 5 },
      ],
    });
    h.checkerOutput(() => [
      candidateFor({ assetQuery: query, direction: "above", comparator: "at_time", targetUsd: "2", endAt: "2026-12-20T00:00:00Z" }),
    ]);
    const trust = await h.makeTrust("alice");
    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: `${query} above $2 on the 20th` });
    expect(res.status).toBe(201);
    expect(res.body.candidates[0].rule.asset.id).toBe(id);
  });
});

describe("N5: a past post whose target was met since", () => {
  it("met once and fell back: outcome_known, voting does not open", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    h.setSeries("ripple", [
      [Date.parse("2026-11-29T00:00:00Z"), 0.9],
      [Date.parse("2026-12-01T10:00:00Z"), 0.96],
      [Date.parse("2026-12-10T00:00:00Z"), 0.75],
    ]);
    h.checkerOutput(() => [
      candidateFor({
        statement: "XRP will reach $0.95 or more",
        quote: "XRP above 0.95",
        assetQuery: "ripple",
        direction: "above",
        comparator: "touch_by",
        targetUsd: "0.95",
        endAt: "2026-12-31T23:59:00Z",
      }),
    ]);
    const searchHit = { id: "ripple", symbol: "xrp", name: "XRP", market_cap_rank: 4 };
    h.coingecko.search = async () => [searchHit];
    const trust = await h.makeTrust("alice");
    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "third_party", text: "XRP above 0.95 by 2026-12-31", source_author: "marzell", source_posted_at: "2026-11-28T10:00:00Z" });
    expect(res.status).toBe(201);
    const c = res.body.candidates[0];
    expect(c.checkable).toBe(false);
    expect(c.reason.code).toBe("outcome_known");
    expect(c.reason.message).toContain("2026-12-01 10:00 UTC");
  });
});

describe("N6: outcome known gives the end time", () => {
  it("a claim that ended earlier today does not say 'before today'", () => {
    const result = validateCandidate(
      candidateFor({ assetQuery: "zcash", direction: "above", comparator: "at_time", targetUsd: "860", endAt: "2026-11-30T12:00:00Z" }),
      { now: new Date("2026-11-30T22:31:00Z"), mode: "third_party", text: "ZEC above 860" },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("outcome_known");
    expect(result.message).toContain("2026-11-30 at 12:00 UTC");
    expect(result.message).not.toContain("before today");
  });
});
