import { describe, expect, it } from "vitest";

import { createFakeCoinGecko } from "../../src/coingecko/fake.js";
import { createCoinGeckoPriceResolver } from "../../src/resolvers/coingeckoPrice.js";
import type { ClaimForResolve, Resolution } from "../../src/core/types.js";

const START = "2026-12-15T12:00:00Z";
const END = "2026-12-15T14:00:00Z";
const CLOSES = "2026-12-15T13:00:00Z";
const END_PLUS_10_MIN = "2026-12-15T14:10:00Z";
const END_PLUS_6_H = "2026-12-15T20:00:00Z";

function series(
  fromIso: string,
  toIso: string,
  stepMinutes: number,
  price: number | ((t: number) => number),
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const step = stepMinutes * 60_000;
  const from = Date.parse(fromIso);
  const to = Date.parse(toIso);
  for (let t = from; t <= to; t += step) {
    out.push([t, typeof price === "number" ? price : price(t)]);
  }
  return out;
}

function baseRule(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    asset: { type: "coingecko_id", id: "bitcoin", symbol: "btc", name: "Bitcoin" },
    direction: "above",
    comparator: "at_time",
    target_usd: "100",
    start_at: START,
    end_at: END,
    ...overrides,
  };
}

function claimFor(rule: Record<string, unknown>): ClaimForResolve {
  return {
    id: "c_test",
    kind: "crypto_price",
    rule,
    opensAt: START,
    closesAt: CLOSES,
    endAt: END,
  };
}

function setup(points: Array<[number, number]>) {
  const client = createFakeCoinGecko(new Map([["bitcoin", points]]));
  const resolver = createCoinGeckoPriceResolver(client);
  return { client, resolver };
}

function expectFinal(resolution: Resolution) {
  if (resolution.status !== "final") throw new Error(`expected final, got ${resolution.status}`);
  return resolution;
}

describe("U-06 at_time", () => {
  it("above target 100: last point 100.4 gives Right", async () => {
    const { resolver } = setup(series(START, END, 5, 100.4));
    const resolution = expectFinal(await resolver.resolve(claimFor(baseRule()), new Date(END_PLUS_10_MIN)));
    expect(resolution.outcome).toBe("right");
    expect(resolution.evidence.deciding_point).toEqual({ t_ms: Date.parse(END), price_usd: "100.4" });
  });

  it("above target 100: last point 99.9 gives Wrong", async () => {
    const { resolver } = setup(series(START, END, 5, 99.9));
    const resolution = expectFinal(await resolver.resolve(claimFor(baseRule()), new Date(END_PLUS_10_MIN)));
    expect(resolution.outcome).toBe("wrong");
  });

  it("above target 100: exactly 100 gives Right", async () => {
    const { resolver } = setup(series(START, END, 5, 100));
    const resolution = expectFinal(await resolver.resolve(claimFor(baseRule()), new Date(END_PLUS_10_MIN)));
    expect(resolution.outcome).toBe("right");
  });

  it("below target 100 is mirrored: 99.9 Right, 100.4 Wrong, exactly 100 Right", async () => {
    for (const [price, expected] of [
      [99.9, "right"],
      [100.4, "wrong"],
      [100, "right"],
    ] as const) {
      const { resolver } = setup(series(START, END, 5, price));
      const resolution = expectFinal(
        await resolver.resolve(claimFor(baseRule({ direction: "below" })), new Date(END_PLUS_10_MIN)),
      );
      expect(resolution.outcome, `price ${price}`).toBe(expected);
    }
  });

  it("last point older than TOL stays pending, then Void at end_at + 6 h", async () => {
    // TOL floors at 20 min, so the last point must be more than 20 min old.
    const points = series(START, "2026-12-15T13:35:00Z", 5, 100.4);
    const { resolver } = setup(points);

    const early = await resolver.resolve(claimFor(baseRule()), new Date(END_PLUS_10_MIN));
    expect(early.status).toBe("pending");

    const late = expectFinal(await resolver.resolve(claimFor(baseRule()), new Date(END_PLUS_6_H)));
    expect(late.outcome).toBe("void");
    expect(late.reason).toBe("no price point near the end time");
    expect(late.evidence.points_count).toBe(points.length - 1); // the point at start_at is not considered
  });
});

describe("U-07 touch_by", () => {
  it("first meeting point decides and sets decisiveAt", async () => {
    const points = series(START, END, 5, (t) => 90 + (t - Date.parse(START)) / (5 * 60_000));
    const { resolver } = setup(points);
    const rule = baseRule({ comparator: "touch_by" });

    const resolution = expectFinal(await resolver.resolve(claimFor(rule), new Date(END_PLUS_10_MIN)));
    expect(resolution.outcome).toBe("right");
    expect(resolution.decisiveAt).toBe("2026-12-15T12:50:00Z");
    expect(resolution.evidence.deciding_point).toEqual({
      t_ms: Date.parse("2026-12-15T12:50:00Z"),
      price_usd: "100",
    });
  });

  it("stays pending before closes_at and does not call the client", async () => {
    const { client, resolver } = setup(series(START, END, 5, 90));
    const resolution = await resolver.resolve(claimFor(baseRule({ comparator: "touch_by" })), new Date("2026-12-15T12:30:00Z"));
    expect(resolution.status).toBe("pending");
    expect(client.calls).toHaveLength(0);
  });

  it("no meeting point at end_at + 10 min gives Wrong", async () => {
    const { resolver } = setup(series(START, END, 5, 90));
    const resolution = expectFinal(
      await resolver.resolve(claimFor(baseRule({ comparator: "touch_by" })), new Date(END_PLUS_10_MIN)),
    );
    expect(resolution.outcome).toBe("wrong");
  });

  it("fewer than 2 considered points at end_at + 10 min gives Void", async () => {
    const { resolver } = setup([[Date.parse("2026-12-15T13:00:00Z"), 90]]);
    const resolution = expectFinal(
      await resolver.resolve(claimFor(baseRule({ comparator: "touch_by" })), new Date(END_PLUS_10_MIN)),
    );
    expect(resolution.outcome).toBe("void");
  });
});

describe("U-08 decimals", () => {
  it("keeps 0.00000012 as a plain string in evidence", async () => {
    const { resolver } = setup(series(START, END, 5, 0.00000012));
    const resolution = expectFinal(
      await resolver.resolve(claimFor(baseRule({ target_usd: "0.0000001" })), new Date(END_PLUS_10_MIN)),
    );
    expect(resolution.outcome).toBe("right");
    const deciding = resolution.evidence.deciding_point as { price_usd: string };
    expect(deciding.price_usd).toBe("0.00000012");
  });

  it("target 150000 meets a price of 150000.0", async () => {
    const { resolver } = setup(series(START, END, 5, 150000.0));
    const resolution = expectFinal(
      await resolver.resolve(claimFor(baseRule({ target_usd: "150000" })), new Date(END_PLUS_10_MIN)),
    );
    expect(resolution.outcome).toBe("right");
    const deciding = resolution.evidence.deciding_point as { price_usd: string };
    expect(deciding.price_usd).toBe("150000");
  });
});

describe("U-21 describe", () => {
  const client = createFakeCoinGecko(new Map());
  const resolver = createCoinGeckoPriceResolver(client);

  it("at_time above", () => {
    const rule = baseRule({ target_usd: "150000", end_at: "2026-12-15T14:00:00Z" });
    expect(resolver.describe(rule)).toBe(
      "Bitcoin (BTC) will be at or above $150,000 on 15 Dec 2026 at 14:00 UTC.",
    );
  });

  it("at_time below", () => {
    const rule = baseRule({ target_usd: "150000", direction: "below" });
    expect(resolver.describe(rule)).toBe(
      "Bitcoin (BTC) will be at or below $150,000 on 15 Dec 2026 at 14:00 UTC.",
    );
  });

  it("touch_by above", () => {
    const rule = baseRule({ target_usd: "150000", comparator: "touch_by" });
    expect(resolver.describe(rule)).toBe(
      "Bitcoin (BTC) will reach $150,000 or more at any time before 15 Dec 2026, 14:00 UTC. Checked on CoinGecko price points: about every 5 minutes for the last day, hourly for older periods.",
    );
  });

  it("touch_by below", () => {
    const rule = baseRule({ target_usd: "150000", direction: "below", comparator: "touch_by" });
    expect(resolver.describe(rule)).toBe(
      "Bitcoin (BTC) will reach $150,000 or less at any time before 15 Dec 2026, 14:00 UTC. Checked on CoinGecko price points: about every 5 minutes for the last day, hourly for older periods.",
    );
  });

  it("small price keeps its digits", () => {
    const rule = baseRule({ target_usd: "0.00000012" });
    expect(resolver.describe(rule)).toBe(
      "Bitcoin (BTC) will be at or above $0.00000012 on 15 Dec 2026 at 14:00 UTC.",
    );
  });
});
