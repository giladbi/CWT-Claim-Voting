/**
 * `coingecko-price`, version 1 (PRD 7.7).
 *
 * Steps 1 to 7 of the PRD are implemented literally: the considered points are
 * `start_at < t <= end_at`, the tolerance is `clamp(2 * median gap, 20 min,
 * 180 min)`, `at_time` reads the last point and `touch_by` reads the first
 * meeting point. Every price is a string made with `new Big(price).toFixed()`
 * and every comparison goes through big.js.
 */

import { createHash } from "node:crypto";
import Big from "big.js";
import { z } from "zod";

import type { ClaimForResolve, Resolution, Resolver } from "../core/types.js";
import type { ClaimKind, Direction, PriceRule } from "../core/types.js";
import type { CoinGeckoClient } from "../coingecko/client.js";
import { iso } from "../core/clock.js";

const MINUTE_MS = 60_000;
const FIRST_TRY_DELAY_MS = 10 * MINUTE_MS;
const VOID_DELAY_MS = 6 * 60 * MINUTE_MS;
const TOL_MIN_MS = 20 * MINUTE_MS;
const TOL_MAX_MS = 180 * MINUTE_MS;
const FETCH_PADDING_SECONDS = 600;
/*
 * One call per resolve (bug N2). CoinGecko returns 5 minute points only for
 * the latest day; older windows are hourly however short they are, so
 * splitting a window into parts added calls and no finer data.
 */

const decimalString = z
  .string()
  .regex(/^\d+(\.\d+)?$/, "target_usd must be a decimal string")
  .refine((value) => {
    try {
      return new Big(value).gt(0);
    } catch {
      return false;
    }
  }, "target_usd must be greater than zero");

const isoString = z.string().refine((value) => !Number.isNaN(Date.parse(value)), "must be an ISO 8601 time");

const assetSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("coingecko_id"),
    id: z.string().min(1),
    symbol: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("onchain_token"),
    network: z.string().min(1),
    address: z.string().min(1),
    pool: z.string().min(1),
    symbol: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
  }),
]);

const priceRuleSchema = z
  .object({
    asset: assetSchema,
    direction: z.enum(["above", "below"]),
    comparator: z.enum(["at_time", "touch_by"]),
    target_usd: decimalString,
    start_at: isoString,
    end_at: isoString,
  })
  .superRefine((rule, ctx) => {
    if (Date.parse(rule.start_at) >= Date.parse(rule.end_at)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "start_at must be before end_at",
        path: ["start_at"],
      });
    }
  });

type ParsedPriceRule = z.infer<typeof priceRuleSchema>;

interface PricePoint {
  t: number;
  price: string;
}

interface SeriesFetch {
  points: Array<[number, number]>;
  endpoint: string;
  params: Record<string, string>;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface CoinGeckoPriceResolverOptions {
  now?: () => Date;
}

function parseRule(rule: unknown): ParsedPriceRule {
  return priceRuleSchema.parse(rule);
}

/** Thousands separators, no float round trip. */
export function formatUsd(target: string): string {
  const [intPart = "0", fracPart] = target.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fracPart === undefined ? grouped : `${grouped}.${fracPart}`;
}

function formatUtc(value: string, withAt: boolean): string {
  const date = new Date(value);
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = MONTHS[date.getUTCMonth()] ?? "Jan";
  const year = date.getUTCFullYear();
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  return `${day} ${month} ${year}${withAt ? " at" : ","} ${hh}:${mm} UTC`;
}

function assetLabel(rule: ParsedPriceRule): string {
  const asset = rule.asset;
  const fallback = asset.type === "coingecko_id" ? asset.id : asset.address;
  const base = asset.name ?? fallback;
  return asset.symbol !== undefined ? `${base} (${asset.symbol.toUpperCase()})` : base;
}

function meets(price: string, target: string, direction: Direction): boolean {
  const left = new Big(price);
  const right = new Big(target);
  return direction === "above" ? left.gte(right) : left.lte(right);
}

/** Median gap between consecutive points in ms, or null with fewer than 2 points. */
function medianGapMs(points: PricePoint[]): number | null {
  if (points.length < 2) return null;
  const gaps: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    gaps.push(points[i]!.t - points[i - 1]!.t);
  }
  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  return gaps.length % 2 === 1 ? gaps[mid]! : (gaps[mid - 1]! + gaps[mid]!) / 2;
}

function toleranceMs(points: PricePoint[]): number {
  const median = medianGapMs(points);
  if (median === null) return TOL_MIN_MS;
  return Math.min(TOL_MAX_MS, Math.max(TOL_MIN_MS, 2 * median));
}

/** How often CoinGecko price points come, said honestly in every touch_by rule. */
export const TOUCH_BY_GRANULARITY_NOTE =
  "Checked on CoinGecko price points: about every 5 minutes for the last day, hourly for older periods.";

function normalizePoints(raw: Array<[number, number]>): PricePoint[] {
  return raw
    .map(([t, price]): PricePoint => ({ t: Number(t), price: new Big(price).toFixed() }))
    .filter((point) => Number.isFinite(point.t))
    .sort((a, b) => a.t - b.t);
}

/** SHA-256 of the canonical JSON of the considered points as string pairs. */
function pointsSha256(points: PricePoint[]): string {
  const pairs = points.map((point) => [String(point.t), new Big(point.price).toFixed()]);
  return createHash("sha256").update(JSON.stringify(pairs), "utf8").digest("hex");
}

export function createCoinGeckoPriceResolver(
  client: CoinGeckoClient,
  opts: CoinGeckoPriceResolverOptions = {},
): Resolver {
  const kinds: ClaimKind[] = ["crypto_price"];

  async function fetchSeries(rule: ParsedPriceRule, nowMs: number): Promise<SeriesFetch> {
    const fromUnix = Math.floor(Date.parse(rule.start_at) / 1000);
    // Never ask for time that has not happened yet (bug N2).
    const toUnix = Math.min(
      Math.floor(Date.parse(rule.end_at) / 1000) + FETCH_PADDING_SECONDS,
      Math.max(fromUnix + 1, Math.floor(nowMs / 1000)),
    );

    if (rule.asset.type === "coingecko_id") {
      const id = rule.asset.id;
      const params: Record<string, string> = { vs_currency: "usd", from: String(fromUnix), to: String(toUnix) };
      const points = await client.marketChartRange(id, fromUnix, toUnix);
      return {
        points,
        endpoint: `/coins/${id}/market_chart/range`,
        params,
      };
    }

    const network = rule.asset.network;
    const pool = rule.asset.pool;
    const candles = await client.onchainPoolCandles(network, pool, 5);
    return {
      points: candles.map((candle): [number, number] => [candle.t, candle.close]),
      endpoint: `/onchain/networks/${network}/pools/${pool}/ohlcv/minute`,
      params: { aggregate: "5" },
    };
  }

  function evidenceFor(
    fetch: SeriesFetch,
    considered: PricePoint[],
    deciding: PricePoint | null,
    nowMs: number,
  ): Record<string, unknown> {
    return {
      endpoint: fetch.endpoint,
      params: fetch.params,
      points_count: considered.length,
      points_sha256: pointsSha256(considered),
      median_gap_minutes: (() => {
        const gap = medianGapMs(considered);
        return gap === null ? null : Math.round((gap / 60_000) * 10) / 10;
      })(),
      deciding_point: deciding === null ? null : { t_ms: deciding.t, price_usd: deciding.price },
      fetched_at: iso(new Date(nowMs)),
    };
  }

  function finalResolution(
    outcome: "right" | "wrong" | "void",
    nowMs: number,
    evidence: Record<string, unknown>,
    options: { reason?: string; decisiveAt?: string } = {},
  ): Resolution {
    const resolution: Resolution = {
      status: "final",
      outcome,
      decidedAt: iso(new Date(nowMs)),
      evidence,
    };
    if (options.decisiveAt !== undefined) resolution.decisiveAt = options.decisiveAt;
    if (options.reason !== undefined) resolution.reason = options.reason;
    return resolution;
  }

  return {
    id: "coingecko-price",
    version: "1",
    kinds,

    validateRule(rule: unknown): PriceRule {
      return parseRule(rule);
    },

    describe(rule: unknown): string {
      const parsed = parseRule(rule);
      const label = assetLabel(parsed);
      const price = `$${formatUsd(parsed.target_usd)}`;

      if (parsed.comparator === "at_time") {
        const bound = parsed.direction === "above" ? "at or above" : "at or below";
        return `${label} will be ${bound} ${price} on ${formatUtc(parsed.end_at, true)}.`;
      }

      const bound = parsed.direction === "above" ? "or more" : "or less";
      return `${label} will reach ${price} ${bound} at any time before ${formatUtc(parsed.end_at, false)}. ${TOUCH_BY_GRANULARITY_NOTE}`;
    },

    async resolve(claim: ClaimForResolve, now: Date): Promise<Resolution> {
      const rule = parseRule(claim.rule);
      const nowMs = (now ?? opts.now?.() ?? new Date()).getTime();
      const startMs = Date.parse(rule.start_at);
      const endMs = Date.parse(rule.end_at);

      if (rule.comparator === "at_time") {
        if (nowMs < endMs + FIRST_TRY_DELAY_MS) return { status: "pending" };
      } else if (nowMs < Date.parse(claim.closesAt)) {
        return { status: "pending" };
      }

      const fetched = await fetchSeries(rule, nowMs);
      const all = normalizePoints(fetched.points).filter((point) => point.t > startMs && point.t <= endMs);

      if (rule.comparator === "at_time") {
        const tol = toleranceMs(all);
        const last = all.length > 0 ? all[all.length - 1]! : null;
        const valid = last !== null && endMs - last.t <= tol;

        if (!valid) {
          if (nowMs >= endMs + VOID_DELAY_MS) {
            return finalResolution("void", nowMs, evidenceFor(fetched, all, last, nowMs), {
              reason: "no price point near the end time",
            });
          }
          return { status: "pending" };
        }

        const outcome = meets(last.price, rule.target_usd, rule.direction) ? "right" : "wrong";
        return finalResolution(outcome, nowMs, evidenceFor(fetched, all, last, nowMs));
      }

      const visible = all.filter((point) => point.t <= nowMs);
      const firstMeet = visible.find((point) => meets(point.price, rule.target_usd, rule.direction)) ?? null;

      if (firstMeet !== null) {
        return finalResolution("right", nowMs, evidenceFor(fetched, all, firstMeet, nowMs), {
          decisiveAt: iso(new Date(firstMeet.t)),
        });
      }

      if (nowMs >= endMs + FIRST_TRY_DELAY_MS) {
        const last = all.length > 0 ? all[all.length - 1]! : null;
        if (all.length < 2) {
          return finalResolution("void", nowMs, evidenceFor(fetched, all, last, nowMs), {
            reason: "fewer than 2 price points",
          });
        }
        return finalResolution("wrong", nowMs, evidenceFor(fetched, all, last, nowMs));
      }

      return { status: "pending" };
    },
  };
}
