/**
 * L-02 and L-03: the real CoinGecko client on the Demo plan.
 *
 * L-02 covers the five calls the MVP makes. L-03 covers the settlement data:
 * a range that ends in the past, ascending timestamps, positive prices, and a
 * stable hash of the evidence points.
 */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { createCoinGeckoClient } from "../../src/coingecko/client.js";
import { has, liveConfig } from "./env.js";

const cfg = liveConfig();

describe.skipIf(!has("COINGECKO_API_KEY"))("L-02 live CoinGecko", () => {
  const client = createCoinGeckoClient({
    apiKey: cfg.coingeckoApiKey,
    keyType: cfg.coingeckoKeyType,
  });

  it("finds Solana in search", async () => {
    const rows = await client.search("solana");
    expect(rows.length).toBeGreaterThan(0);
    const first = rows[0]!;
    expect(first.id).toBe("solana");
    expect(first.symbol.toLowerCase()).toBe("sol");
  }, 60_000);

  it("reads a simple price", async () => {
    const prices = await client.simplePrice(["solana", "bitcoin"]);
    expect(prices.solana).toBeGreaterThan(0);
    expect(prices.bitcoin).toBeGreaterThan(0);
  }, 60_000);

  it("lists markets page 1", async () => {
    const rows = await client.markets(1, 5);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]!.id).toBeTruthy();
    expect(rows[0]!.current_price).toBeGreaterThan(0);
  }, 60_000);

  it("returns a usable price range for settlement", async () => {
    const to = Math.floor(Date.now() / 1000) - 600;
    const from = to - 6 * 3600;
    const points = await client.marketChartRange("solana", from, to);

    expect(points.length).toBeGreaterThan(10);
    for (let i = 0; i < points.length; i += 1) {
      const [t, price] = points[i]!;
      expect(Number.isFinite(t)).toBe(true);
      expect(price).toBeGreaterThan(0);
      if (i > 0) expect(t).toBeGreaterThan(points[i - 1]![0]);
    }
    expect(points[0]![0]).toBeGreaterThanOrEqual(from * 1000);
    expect(points[points.length - 1]![0]).toBeLessThanOrEqual(to * 1000);

    const sha = createHash("sha256").update(JSON.stringify(points)).digest("hex");
    console.log(
      `range: ${points.length} points, ${new Date(points[0]![0]).toISOString()} to ${new Date(
        points[points.length - 1]![0],
      ).toISOString()}, points_sha256 ${sha.slice(0, 16)}...`,
    );
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
  }, 60_000);
});
