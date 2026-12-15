/**
 * CoinGecko HTTP client (PRD 7.7).
 *
 * The client is the only place that talks to CoinGecko. It keeps at least
 * 2,200 ms between HTTP calls, retries 429 and 5xx three times with growing
 * waits, and reports every real call through `onCall` so the app can count
 * calls per day in `cg_calls`.
 */

export type CoinGeckoKeyType = "demo" | "pro";

export interface CoinGeckoSearchResult {
  id: string;
  symbol: string;
  name: string;
  market_cap_rank: number | null;
}

export interface CoinGeckoMarketRow {
  id: string;
  symbol: string;
  name: string;
  current_price: number;
  market_cap_rank: number | null;
}

export interface CoinGeckoPoolCandle {
  t: number;
  close: number;
}

export interface CoinGeckoClient {
  search(query: string): Promise<CoinGeckoSearchResult[]>;
  markets(page: number, perPage: number): Promise<CoinGeckoMarketRow[]>;
  simplePrice(ids: string[]): Promise<Record<string, number>>;
  /** Prices as `[t_ms, price]` pairs (PRD 7.7 step 1). */
  marketChartRange(id: string, fromUnix: number, toUnix: number): Promise<Array<[number, number]>>;
  onchainToken(network: string, address: string): Promise<unknown>;
  /** 5-minute candles as `{ t: t_ms, close }` (PRD 7.7 step 8). */
  onchainPoolCandles(network: string, pool: string, minutes: number): Promise<CoinGeckoPoolCandle[]>;
}

export interface CoinGeckoClientOptions {
  apiKey: string;
  keyType: CoinGeckoKeyType;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Called once per real HTTP request, retries included. */
  onCall?: () => void;
}

export class CoinGeckoError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "CoinGeckoError";
    this.status = status;
  }
}

const DEMO_BASE_URL = "https://api.coingecko.com/api/v3";
const PRO_BASE_URL = "https://pro-api.coingecko.com/api/v3";
const MIN_SPACING_MS = 2200;
const RETRY_WAITS_MS = [1000, 2000, 4000];
const MAX_ATTEMPTS = RETRY_WAITS_MS.length + 1;

/** Module-level spacing: every client instance shares the same clock. */
let lastCallAtMs: number | null = null;

/** Test hook: forget the module-level spacing state. */
export function resetCoinGeckoSpacing(): void {
  lastCallAtMs = null;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value !== null && typeof value === "object" ? (value as JsonRecord) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asRank(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Factory used by the app and the tests. */
export function createCoinGeckoClient(opts: CoinGeckoClientOptions): CoinGeckoClient {
  return new HttpCoinGeckoClient(opts);
}

export class HttpCoinGeckoClient implements CoinGeckoClient {
  private readonly baseUrl: string;
  private readonly headerName: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly onCall: (() => void) | undefined;

  constructor(opts: CoinGeckoClientOptions) {
    this.baseUrl = opts.keyType === "pro" ? PRO_BASE_URL : DEMO_BASE_URL;
    this.headerName = opts.keyType === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key";
    this.apiKey = opts.apiKey;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.now = opts.now ?? (() => new Date());
    this.sleep = opts.sleep ?? defaultSleep;
    this.onCall = opts.onCall;
  }

  async search(query: string): Promise<CoinGeckoSearchResult[]> {
    const body = await this.getJson<JsonRecord>("/search", { query });
    return asArray(body.coins).map((raw) => {
      const coin = asRecord(raw);
      return {
        id: asString(coin.id),
        symbol: asString(coin.symbol),
        name: asString(coin.name),
        market_cap_rank: asRank(coin.market_cap_rank),
      };
    });
  }

  async markets(page: number, perPage: number): Promise<CoinGeckoMarketRow[]> {
    const body = await this.getJson<unknown>("/coins/markets", {
      vs_currency: "usd",
      order: "market_cap_desc",
      per_page: perPage,
      page,
      sparkline: "false",
    });
    return asArray(body).map((raw) => {
      const row = asRecord(raw);
      return {
        id: asString(row.id),
        symbol: asString(row.symbol),
        name: asString(row.name),
        current_price: asNumber(row.current_price),
        market_cap_rank: asRank(row.market_cap_rank),
      };
    });
  }

  async simplePrice(ids: string[]): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    if (ids.length === 0) return out;
    const body = await this.getJson<JsonRecord>("/simple/price", {
      ids: ids.join(","),
      vs_currencies: "usd",
    });
    for (const id of ids) {
      const entry = asRecord(body[id]);
      const usd = entry.usd;
      if (typeof usd === "number" && Number.isFinite(usd)) out[id] = usd;
    }
    return out;
  }

  async marketChartRange(id: string, fromUnix: number, toUnix: number): Promise<Array<[number, number]>> {
    const body = await this.getJson<JsonRecord>(`/coins/${encodeURIComponent(id)}/market_chart/range`, {
      vs_currency: "usd",
      from: fromUnix,
      to: toUnix,
    });
    return asArray(body.prices)
      .map((raw): [number, number] => {
        const pair = asArray(raw);
        return [asNumber(pair[0]), asNumber(pair[1])];
      })
      .filter(([t, price]) => Number.isFinite(t) && Number.isFinite(price));
  }

  async onchainToken(network: string, address: string): Promise<unknown> {
    return this.getJson<unknown>(
      `/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(address)}`,
    );
  }

  async onchainPoolCandles(network: string, pool: string, minutes: number): Promise<CoinGeckoPoolCandle[]> {
    const aggregate = Number.isFinite(minutes) && minutes > 0 ? minutes : 5;
    const body = await this.getJson<JsonRecord>(
      `/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(pool)}/ohlcv/minute`,
      { aggregate },
    );
    const attributes = asRecord(asRecord(body.data).attributes);
    return asArray(attributes.ohlcv_list)
      .map((raw): CoinGeckoPoolCandle => {
        const row = asArray(raw);
        // [t_seconds, open, high, low, close, volume]
        return { t: asNumber(row[0]) * 1000, close: asNumber(row[4]) };
      })
      .filter((candle) => Number.isFinite(candle.t) && Number.isFinite(candle.close));
  }

  private async getJson<T>(path: string, params?: Record<string, string | number>): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    if (params !== undefined) {
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    }
    const target = url.toString();
    const headers: Record<string, string> = {
      accept: "application/json",
      [this.headerName]: this.apiKey,
    };

    let status = 0;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await this.sleep(RETRY_WAITS_MS[attempt - 1] ?? 4000);
      await this.pace();
      this.onCall?.();

      let response: Response;
      try {
        response = await this.fetchImpl(target, { headers });
      } catch (err) {
        throw new CoinGeckoError(`CoinGecko request failed: ${String(err)}`, 0);
      }

      if (response.ok) return (await response.json()) as T;

      status = response.status;
      if (status !== 429 && status < 500) {
        throw new CoinGeckoError(`CoinGecko request failed with status ${status}`, status);
      }
    }

    throw new CoinGeckoError(`CoinGecko request failed with status ${status} after retries`, status);
  }

  /** Keep at least MIN_SPACING_MS between HTTP calls, module-wide. */
  private async pace(): Promise<void> {
    if (lastCallAtMs !== null) {
      const elapsed = this.now().getTime() - lastCallAtMs;
      const wait = MIN_SPACING_MS - elapsed;
      if (wait > 0) await this.sleep(wait);
    }
    lastCallAtMs = this.now().getTime();
  }
}
