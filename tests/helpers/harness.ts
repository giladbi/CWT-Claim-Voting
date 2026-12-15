import { openDb, type Db } from "../../src/db/db.js";
import { fakeClock, iso, type FakeClock } from "../../src/core/clock.js";
import { testConfig, type Config } from "../../src/config.js";
import { createApp } from "../../src/app.js";
import type { AppDeps } from "../../src/api/routes.js";
import { createFakeChecker, candidate } from "../../src/checker/fake.js";
import { createFakeCoinGecko, type FakeCoinGecko } from "../../src/coingecko/fake.js";
import { FakeAnchor } from "../../src/anchor/anchor.js";
import { registerResolver } from "../../src/resolvers/resolver.js";
import { createCoinGeckoPriceResolver } from "../../src/resolvers/coingeckoPrice.js";
import { createBasicScoreProvider } from "../../src/scoring/provider.js";
import { listScoreEvents } from "../../src/db/repo/voting.js";
import { createTrustId } from "../../src/db/repo/trustIds.js";
import { signTrustId } from "../../src/identity/session.js";
import type { CheckCandidate, CheckOutput, TrustId } from "../../src/core/types.js";
import type { Express } from "express";

export interface Harness {
  app: Express;
  db: Db;
  clock: FakeClock;
  config: Config;
  coingecko: FakeCoinGecko;
  anchor: FakeAnchor;
  deps: AppDeps;
  makeTrust: (handle: string, kind?: "person" | "agent" | "source") => Promise<TrustId>;
  cookie: (trust: TrustId) => string;
  checkerOutput: (next: (text: string) => CheckCandidate[]) => void;
  setSeries: (id: string, points: Array<[number, number]>) => void;
}

export interface HarnessOptions {
  /** Replaces the default CoinGecko search results. */
  searchResults?: Array<{ id: string; symbol: string; name: string; market_cap_rank: number | null }>;
  /** Fake fetch for Google tokeninfo, so tests never hit the network. */
  googleFetch?: typeof fetch;
  /** Config overrides, for example googleClientId. */
  config?: Partial<Config>;
}

export async function makeHarness(start = "2026-12-15T12:00:00Z", options: HarnessOptions = {}): Promise<Harness> {
  const db = await openDb({ client: "sqlite", path: ":memory:" });
  const clock = fakeClock(start);
  const config = testConfig(options.config ?? {});
  const coingecko = createFakeCoinGecko(new Map(), {
    searchResults: options.searchResults ?? [
      { id: "solana", symbol: "sol", name: "Solana", market_cap_rank: 5 },
      { id: "bitcoin", symbol: "btc", name: "Bitcoin", market_cap_rank: 1 },
      { id: "ethereum", symbol: "eth", name: "Ethereum", market_cap_rank: 2 },
    ],
    simplePrices: { solana: 250, bitcoin: 90000, ethereum: 3000 },
  });
  const anchor = new FakeAnchor();  const defaultEnd = "2026-12-15T14:00:00Z";
  let nextCandidates: (text: string) => CheckCandidate[] = () => [
    candidate({
      statement: "Solana will be at or above $300",
      assetQuery: "solana",
      direction: "above",
      comparator: "at_time",
      targetUsd: "300",
      endAt: defaultEnd,
    }),
  ];
  const checker = createFakeChecker(
    (input): CheckOutput => ({
      candidates: nextCandidates(input.text),
      model: "fake-model",
      promptVersion: "check-v1",
      ms: 5,
    }),
  );
  registerResolver(createCoinGeckoPriceResolver(coingecko, { now: () => clock.now() }));
  const scoreProvider = createBasicScoreProvider((trustId) => listScoreEvents(db, trustId));
  const deps: AppDeps = { config, db, clock, checker, coingecko, anchor, scoreProvider, mock: false };
  if (options.googleFetch) deps.googleFetch = options.googleFetch;
  const app = createApp(deps);

  const makeTrust = (handle: string, kind: "person" | "agent" | "source" = "person"): Promise<TrustId> =>
    createTrustId(db, { kind, handle, label: kind === "agent" ? "fake-model" : null, now: iso(clock.now()) });

  return {
    app,
    db,
    clock,
    config,
    coingecko,
    anchor,
    deps,
    makeTrust,
    cookie: (trust: TrustId) => `cwt_tid=${encodeURIComponent(signTrustId(trust.id, config.sessionSecret))}`,
    checkerOutput: (next) => {
      nextCandidates = next;
    },
    setSeries: (id, points) => coingecko.setSeries(id, points),
  };
}

/** Points every 5 minutes from `from` to `to`, all at `price` unless a value is given. */
export function flatSeries(
  from: Date,
  to: Date,
  price: number,
  lastPrice?: number,
): Array<[number, number]> {
  const points: Array<[number, number]> = [];
  const step = 5 * 60 * 1000;
  for (let t = from.getTime(); t <= to.getTime(); t += step) {
    points.push([t, price]);
  }
  if (lastPrice !== undefined && points.length > 0) {
    const last = points[points.length - 1]!;
    points[points.length - 1] = [last[0], lastPrice];
  }
  return points;
}

export const candidateFor = (partial: Partial<CheckCandidate>): CheckCandidate => candidate(partial);
