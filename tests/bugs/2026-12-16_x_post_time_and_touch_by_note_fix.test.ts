/**
 * Bug fix tests, 2026-12-16 (leftovers from the X crypto rerun):
 *   A: a third_party check with only an X source_url uses the post time,
 *      read from the status id (snowflake), when X gives no created_at;
 *   B: touch_by rules say how often CoinGecko price points come, and the
 *      evidence carries median_gap_minutes.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

import { makeHarness, candidateFor } from "../helpers/harness.js";
import { createXFetcher, postedAtFromStatusId } from "../../src/sources/x.js";
import { clearSourceFetchers, registerSourceFetcher } from "../../src/sources/registry.js";
import { createCoinGeckoPriceResolver, TOUCH_BY_GRANULARITY_NOTE } from "../../src/resolvers/coingeckoPrice.js";
import type { ClaimForResolve } from "../../src/core/types.js";

// "the bird is freed", posted 2022-10-28 03:49:11 UTC.
const KNOWN_ID = "1585841080431321088";
const POST_ID = "1990000000000000000"; // 2025-11-16T10:12:27.069Z

describe("A: X post time from the status id", () => {
  beforeEach(() => clearSourceFetchers());
  afterEach(() => clearSourceFetchers());

  it("decodes a known status id to its real post time", () => {
    expect(postedAtFromStatusId(KNOWN_ID)).toBe("2022-10-28T03:49:11.734Z");
  });

  it("returns null for ids that carry no time", () => {
    expect(postedAtFromStatusId("20")).toBeNull();
    expect(postedAtFromStatusId("abc")).toBeNull();
  });

  it("the oEmbed fetcher fills postedAt from the id", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({ html: "<blockquote><p>ETH above 1900 by the end of the year, mark it</p></blockquote>" }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const fetcher = createXFetcher({ fetchImpl: fetchImpl as unknown as typeof fetch });
    const source = await fetcher.fetch(`https://x.com/elonmusk/status/${KNOWN_ID}`);
    expect(source.postedAt).toBe("2022-10-28T03:49:11.734Z");
  });

  it("/claims/check with only source_url reads the post at its own time", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({ html: "<blockquote><p>ETH above 1900 by the end of the year, mark it</p></blockquote>" }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    registerSourceFetcher(createXFetcher({ fetchImpl: fetchImpl as unknown as typeof fetch }));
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
    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(a))
      .send({ mode: "third_party", text: "", source_url: `https://x.com/kriptopratic/status/${POST_ID}` });
    expect(res.status).toBe(201);
    const rows = await h.db.all<{ posted_at: string | null }>("SELECT posted_at FROM sources");
    expect(rows[0]!.posted_at).toBe("2025-11-16T10:12:27.069Z");
    // The rule starts at the post time, not at the server clock.
    const body = JSON.stringify(res.body);
    expect(body).toContain("2025-11-16T10:12");
    expect(body).not.toContain("2026-12-15T12:00:00");
  });
});

describe("B: touch_by rule says how often prices are checked", () => {
  const rule = {
    asset: { type: "coingecko_id", id: "bitcoin", symbol: "btc", name: "Bitcoin" },
    direction: "above",
    comparator: "touch_by",
    target_usd: "150000",
    start_at: "2026-12-01T00:00:00Z",
    end_at: "2026-12-10T00:00:00Z",
  };

  it("describe() adds the price point note, with no em dash", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    const text = createCoinGeckoPriceResolver(h.coingecko).describe(rule);
    expect(text.endsWith(TOUCH_BY_GRANULARITY_NOTE)).toBe(true);
    expect(text.includes(String.fromCharCode(0x2014))).toBe(false);
  });

  it("at_time rules are unchanged", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    const text = createCoinGeckoPriceResolver(h.coingecko).describe({ ...rule, comparator: "at_time" });
    expect(text).not.toContain("Checked on CoinGecko");
  });

  it("evidence carries median_gap_minutes", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    const start = Date.parse("2026-12-01T00:00:00Z");
    const hourly: Array<[number, number]> = [];
    for (let i = 1; i <= 24 * 9; i += 1) hourly.push([start + i * 3_600_000, 90000]);
    h.setSeries("bitcoin", hourly);
    const resolver = createCoinGeckoPriceResolver(h.coingecko, { now: () => h.clock.now() });
    const claim = { id: "c_b", kind: "crypto_price", rule, closesAt: rule.end_at } as unknown as ClaimForResolve;
    const res = await resolver.resolve(claim, new Date("2026-12-15T12:00:00Z"));
    expect(res.status).toBe("final");
    expect((res as { evidence: Record<string, unknown> }).evidence.median_gap_minutes).toBe(60);
  });
});
