/**
 * In-memory CoinGecko client for tests. Same interface as the real client,
 * records every call, and serves the price series handed to it.
 */

import type {
  CoinGeckoClient,
  CoinGeckoMarketRow,
  CoinGeckoPoolCandle,
  CoinGeckoSearchResult,
} from "./client.js";

export interface FakeCoinGeckoCall {
  method: keyof CoinGeckoClient;
  args: unknown[];
}

export interface FakeCoinGeckoExtra {
  searchResults?: CoinGeckoSearchResult[];
  /** Alias of `searchResults`, kept for callers that use the endpoint name. */
  search?: CoinGeckoSearchResult[];
  marketsRows?: CoinGeckoMarketRow[];
  /** Alias of `marketsRows`. */
  markets?: CoinGeckoMarketRow[];
  simplePrices?: Record<string, number>;
  onchainToken?: unknown;
  /** Keyed by `${network}:${pool}`. */
  onchainCandles?: Map<string, CoinGeckoPoolCandle[]>;
}

export interface FakeCoinGecko extends CoinGeckoClient {
  calls: FakeCoinGeckoCall[];
  setSeries(id: string, points: Array<[number, number]>): void;
}

export function createFakeCoinGecko(
  series: Map<string, Array<[number, number]>>,
  extra: FakeCoinGeckoExtra = {},
): FakeCoinGecko {
  const calls: FakeCoinGeckoCall[] = [];

  const record = (method: keyof CoinGeckoClient, args: unknown[]): void => {
    calls.push({ method, args });
  };

  return {
    calls,

    setSeries(id: string, points: Array<[number, number]>): void {
      series.set(id, points);
    },

    async search(query: string): Promise<CoinGeckoSearchResult[]> {
      record("search", [query]);
      return (extra.searchResults ?? extra.search ?? []).filter((coin) => {
        const haystack = `${coin.id} ${coin.symbol} ${coin.name}`.toLowerCase();
        return haystack.includes(query.toLowerCase());
      });
    },

    async markets(page: number, perPage: number): Promise<CoinGeckoMarketRow[]> {
      record("markets", [page, perPage]);
      const rows = extra.marketsRows ?? extra.markets ?? [];
      const start = (page - 1) * perPage;
      return rows.slice(start, start + perPage);
    },

    async simplePrice(ids: string[]): Promise<Record<string, number>> {
      record("simplePrice", [ids]);
      const out: Record<string, number> = {};
      for (const id of ids) {
        const price = extra.simplePrices?.[id];
        if (price !== undefined) out[id] = price;
      }
      return out;
    },

    async marketChartRange(id: string, fromUnix: number, toUnix: number): Promise<Array<[number, number]>> {
      record("marketChartRange", [id, fromUnix, toUnix]);
      const points = series.get(id) ?? [];
      const fromMs = fromUnix * 1000;
      const toMs = toUnix * 1000;
      return points
        .filter(([t]) => t >= fromMs && t <= toMs)
        .map(([t, price]): [number, number] => [t, price]);
    },

    async onchainToken(network: string, address: string): Promise<unknown> {
      record("onchainToken", [network, address]);
      return extra.onchainToken ?? null;
    },

    async onchainPoolCandles(network: string, pool: string, minutes: number): Promise<CoinGeckoPoolCandle[]> {
      record("onchainPoolCandles", [network, pool, minutes]);
      return extra.onchainCandles?.get(`${network}:${pool}`) ?? [];
    },
  };
}
