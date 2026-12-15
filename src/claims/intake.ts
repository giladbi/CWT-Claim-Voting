import { createHash, randomBytes } from "node:crypto";
import Big from "big.js";
import type { Db } from "../db/db.js";
import type { Clock } from "../core/clock.js";
import { addMinutes, iso } from "../core/clock.js";
import { newDraftId, newSourceId } from "../core/ids.js";
import type {
  CheckCandidate,
  CheckOutput,
  Checker,
  ClaimKind,
  PriceRule,
  Track,
  TrustId,
} from "../core/types.js";
import { insertDraft, insertSource, type Draft } from "../db/repo/claims.js";
import { ensureSourceTrustId } from "../db/repo/trustIds.js";
import { validateCandidate } from "../claims/validate.js";
import { dropUnverified } from "../claims/quote.js";
import { getResolver } from "../resolvers/resolver.js";
import { formatUsd } from "../resolvers/coingeckoPrice.js";
import { fetcherForUrl } from "../sources/registry.js";
import { MAX_SOURCE_TEXT, SourceFetchError, type FetchedSource } from "../sources/types.js";
import type { CoinGeckoClient } from "../coingecko/client.js";

export interface IntakeDeps {
  db: Db;
  clock: Clock;
  checker: Checker;
  coingecko: CoinGeckoClient;
}

/** Why a candidate is not checkable, in plain words. Set only when checkable is false. */
export interface CandidateReason {
  code: "not_checkable" | "bad_rule" | "outcome_known";
  message: string;
}

export interface CandidateView {
  index: number;
  checkable: boolean;
  /** Present when checkable is false: the server's reason, which can differ from the model's note. */
  reason?: CandidateReason;
  kind: ClaimKind | "other";
  statement: string;
  quote: string | null;
  rule: unknown | null;
  ruleText: string | null;
  assetOptions: Array<{ id: string; symbol: string; name: string; marketCapRank: number | null }>;
  missing: string[];
  flags: string[];
  confidence: number;
  note: string;
  endAt: string | null;
  closesAt: string | null;
}

export interface CheckResult {
  draftId: string;
  draftToken: string;
  candidates: CandidateView[];
  droppedNotInSource: number;
  check: { model: string; promptVersion: string; ms: number };
}

export class IntakeError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const MAX_TEXT = 8000;

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function tokenPair(): { token: string; tokenSha256: string } {
  const token = randomBytes(24).toString("base64url");
  return { token, tokenSha256: sha256(token) };
}

/** Drops the "bad rule:" style prefix and starts with a capital letter. */
export function plainReason(message: string): string {
  const text = message.replace(/^(bad rule|not checkable|outcome known):\s*/i, "").trim();
  return text.length > 0 ? text.charAt(0).toUpperCase() + text.slice(1) : "This claim cannot be checked yet";
}

export function closesAtFor(opensAt: Date, endAt: Date): Date {
  return new Date(opensAt.getTime() + Math.floor((endAt.getTime() - opensAt.getTime()) / 2));
}

/**
 * Cleans a cashtag or ticker before a CoinGecko search: "$BTC" becomes "BTC",
 * "ETH.X" becomes "ETH", "SOLUSDT" becomes "SOL".
 */
export function cleanAssetQuery(query: string): string {
  return query
    .trim()
    .replace(/^[$#]+/, "")
    .replace(/\.(x|usdt|usdc|usd)$/i, "")
    .replace(/(usdt|usdc|usd)$/i, (suffix) => (suffix.length < query.trim().length ? "" : suffix))
    .trim();
}

function normAsset(value: string): string {
  return value.toLowerCase().replace(/[\s$-]/g, "");
}

/**
 * Picks the asset from CoinGecko search. Only an exact match (symbol, name or
 * id) is taken automatically; anything else is offered as options and the
 * submitter chooses. Among exact matches the best market cap rank wins.
 */
async function resolveAsset(
  coingecko: CoinGeckoClient,
  query: string,
): Promise<{ asset: { id: string; symbol: string; name: string } | null; options: CandidateView["assetOptions"] }> {
  const cleaned = cleanAssetQuery(query);
  if (cleaned.length === 0) return { asset: null, options: [] };
  const results = await coingecko.search(cleaned);
  if (results.length === 0) return { asset: null, options: [] };
  const q = normAsset(cleaned);
  const exact = results.filter(
    (r) => normAsset(r.symbol) === q || normAsset(r.name) === q || normAsset(r.id) === q,
  );
  const sorted = [...exact].sort((a, b) => (a.market_cap_rank ?? 1e9) - (b.market_cap_rank ?? 1e9));
  const options = sorted.slice(0, 3).map((r) => ({
    id: r.id,
    symbol: r.symbol,
    name: r.name,
    marketCapRank: r.market_cap_rank ?? null,
  }));
  if (options.length > 1) {
    // Two or more equal matches: the submitter chooses.
    return { asset: null, options };
  }
  const only = sorted[0];
  if (!only) {
    // No exact match: never guess. Offer what the search found.
    const near = [...results]
      .sort((a, b) => (a.market_cap_rank ?? 1e9) - (b.market_cap_rank ?? 1e9))
      .slice(0, 3)
      .map((r) => ({ id: r.id, symbol: r.symbol, name: r.name, marketCapRank: r.market_cap_rank ?? null }));
    return { asset: null, options: near };
  }
  return { asset: { id: only.id, symbol: only.symbol, name: only.name }, options: [] };
}

async function buildCryptoRule(
  coingecko: CoinGeckoClient,
  candidate: CheckCandidate,
  now: Date,
  chosenAssetId?: string,
  ruleStartAt: Date = now,
): Promise<{ rule: PriceRule; ruleText: string; assetOptions: CandidateView["assetOptions"] }> {
  const resolver = getResolver("coingecko-price");
  if (!resolver) throw new IntakeError(500, "resolver_missing", "The price resolver is not registered.");
  let asset: { id: string; symbol: string; name: string } | null = null;
  let assetOptions: CandidateView["assetOptions"] = [];
  if (chosenAssetId) {
    const results = await coingecko.search(chosenAssetId);
    const hit = results.find((r) => r.id === chosenAssetId);
    if (hit) asset = { id: hit.id, symbol: hit.symbol, name: hit.name };
  } else if (candidate.assetQuery) {
    const resolved = await resolveAsset(coingecko, candidate.assetQuery);
    if (!resolved.asset && resolved.options.length > 0) {
      // Several coins match, or none matched exactly: keep the best ranked one as
      // the provisional asset so the rule exists, and let the submitter choose
      // when confirming.
      assetOptions = resolved.options;
      const top = resolved.options[0];
      if (top) asset = { id: top.id, symbol: top.symbol, name: top.name };
    } else {
      asset = resolved.asset;
    }
  }
  if (!asset) {
    throw new IntakeError(422, "asset_not_found", "We could not match the asset to a CoinGecko coin. Choose one.", {
      assetOptions: [],
    });
  }
  const endAt = candidate.endAt ? new Date(candidate.endAt) : null;
  if (!endAt || Number.isNaN(endAt.getTime())) {
    throw new IntakeError(422, "bad_rule", "The claim needs a date and time it will be checked.");
  }
  const rule: PriceRule = {
    asset: { type: "coingecko_id", id: asset.id, symbol: asset.symbol, name: asset.name },
    direction: candidate.direction ?? "above",
    comparator: candidate.comparator ?? "at_time",
    target_usd: candidate.targetUsd ?? "0",
    start_at: iso(ruleStartAt),
    end_at: iso(endAt),
  };
  let parsed: PriceRule;
  try {
    parsed = resolver.validateRule(rule) as PriceRule;
  } catch (error) {
    throw new IntakeError(422, "bad_rule", `The claim's rule is not valid: ${(error as Error).message}`);
  }
  // A touch_by target the price already meets would settle right at once and
  // move the score for nothing. Refuse it and say why.
  const assetId = parsed.asset.type === "coingecko_id" ? parsed.asset.id : undefined;
  if (parsed.comparator === "touch_by" && assetId) {
    try {
      const prices = await coingecko.simplePrice([assetId]);
      const current = prices[assetId];
      if (current !== undefined) {
        const currentBig = new Big(current);
        const target = new Big(parsed.target_usd);
        const met = parsed.direction === "above" ? currentBig.gte(target) : currentBig.lte(target);
        if (met) {
          const bound = parsed.direction === "above" ? "or more" : "or less";
          throw new IntakeError(
            422,
            "already_true",
            `The target is already met: ${parsed.asset.name ?? parsed.asset.id} is at $${formatUsd(currentBig.toFixed())} now, and the claim says it will reach $${formatUsd(parsed.target_usd)} ${bound}. Pick a target the price has not reached yet.`,
          );
        }
      }
    } catch (error) {
      if (error instanceof IntakeError) throw error;
      // Price lookup failed: do not block the check on it.
    }
  }
  return { rule: parsed, ruleText: resolver.describe(parsed), assetOptions };
}

export async function runCheck(
  deps: IntakeDeps,
  input: {
    mode: "own" | "third_party";
    text: string;
    submitter: TrustId;
    sourceAuthor?: string | null;
    sourceUrl?: string | null;
    sourcePostedAt?: string | null;
    chosenAssetId?: string;
    evidenceUrls?: string[];
  },
): Promise<CheckResult> {
  const { db, clock, checker, coingecko } = deps;
  const pasted = input.text.trim();
  if (input.mode === "third_party" && !input.sourceAuthor && !input.sourceUrl) {
    throw new IntakeError(400, "no_author", "Say who made the claim.");
  }

  const now = clock.now();

  // A recognised source URL is read first: the checker must see the real words,
  // not the submitter's summary of them.
  let fetched: FetchedSource | null = null;
  if (input.sourceUrl) {
    const fetcher = fetcherForUrl(input.sourceUrl);
    if (fetcher) {
      try {
        fetched = await fetcher.fetch(input.sourceUrl);
      } catch (error) {
        if (error instanceof SourceFetchError) {
          throw new IntakeError(error.status, error.code, error.message);
        }
        throw error;
      }
    }
  }

  const text = fetched ? fetched.text : pasted;
  if (text.length < 5) throw new IntakeError(400, "text_too_short", "Write a little more.");
  // A fetched transcript is legitimately long; only typed text is capped tightly.
  const maxText = fetched ? MAX_SOURCE_TEXT : MAX_TEXT;
  if (text.length > maxText) {
    throw new IntakeError(400, "text_too_long", `Keep it under ${maxText} characters.`);
  }

  // A third-party post is read at the time it was written, not today: "today"
  // in a post from 17 Nov means 17 Nov. The rule starts at the post time too.
  const postedAtRaw = input.mode === "third_party" ? (fetched?.postedAt ?? input.sourcePostedAt ?? null) : null;
  const postedAtMs = postedAtRaw ? Date.parse(postedAtRaw) : Number.NaN;
  const ruleNow = Number.isFinite(postedAtMs) && postedAtMs < now.getTime() ? new Date(postedAtMs) : now;

  const output: CheckOutput = await checker.check({ mode: input.mode, now: iso(ruleNow), text });

  let sourceId: string | null = null;
  let claimant: TrustId = input.submitter;
  let snapshotText = text;

  if (input.mode === "third_party") {
    // The source's own author wins over a host fallback: a tweet is by its
    // author, not by x.com.
    let authorHandle = input.sourceAuthor?.trim().toLowerCase() ?? "";
    if (!authorHandle && fetched?.authorHandle) authorHandle = fetched.authorHandle.toLowerCase();
    if (!authorHandle && input.sourceUrl) {
      try {
        authorHandle = `web:${new URL(input.sourceUrl).hostname.replace(/^www\./, "")}`;
      } catch {
        throw new IntakeError(400, "bad_url", "That link does not look right.");
      }
    }
    claimant = await ensureSourceTrustId(db, authorHandle, iso(now));
    sourceId = newSourceId();
    await insertSource(db, {
      id: sourceId,
      kind: fetched ? fetched.kind : authorHandle.startsWith("web:") ? "web" : "x",
      url: fetched ? fetched.url : (input.sourceUrl ?? null),
      authorHandle,
      authorTrustId: claimant.id,
      postedAt: fetched?.postedAt ?? input.sourcePostedAt ?? null,
      textOrigin: fetched ? fetched.textOrigin : "pasted",
      snapshotText,
      snapshotSha256: sha256(snapshotText),
      externalId: fetched?.externalId ?? null,
      fetchedAt: fetched ? fetched.fetchedAt : iso(now),
    });
  }

  let dropped = 0;
  let candidates = output.candidates;
  if (input.mode === "third_party") {
    const filtered = dropUnverified(candidates, snapshotText);
    candidates = filtered.kept;
    dropped = filtered.dropped.length;
  }

  const views: CandidateView[] = [];
  let skippedSpam = 0;
  let skippedSpamFlags: string[] = [];
  for (const candidate of candidates.slice(0, 5)) {
    const check = validateCandidate(candidate, { now, mode: input.mode, text });
    if (!check.ok) {
      if (check.code === "flagged") {
        const flags = check.flags ?? [];
        // For a third-party post the submitter is not the spammer: a "spam"
        // flag (a trade signal that ends with a channel link) drops only that
        // candidate. Abuse and private-person flags still refuse the draft.
        const spamOnly = flags.length > 0 && flags.every((flag) => flag === "spam");
        if (input.mode === "third_party" && spamOnly) {
          skippedSpam += 1;
          skippedSpamFlags = flags;
          continue;
        }
        throw new IntakeError(422, "flagged", check.message, { flags });
      }
      views.push({
        index: views.length,
        checkable: false,
        reason: { code: check.code, message: plainReason(check.message) },
        kind: candidate.kind,
        statement: candidate.statement,
        quote: candidate.quote,
        rule: null,
        ruleText: null,
        assetOptions: [],
        missing: candidate.missing,
        flags: candidate.flags,
        confidence: candidate.confidence,
        note: candidate.note,
        endAt: candidate.endAt,
        closesAt: null,
      });
      continue;
    }
    const normalised = check.normalised;
    let rule: unknown = null;
    let ruleText: string | null = null;
    let assetOptions: CandidateView["assetOptions"] = [];
    let closesAt: string | null = null;
    if (check.kind === "crypto_price") {
      const built = await buildCryptoRule(coingecko, normalised, now, input.chosenAssetId, ruleNow);
      rule = built.rule;
      ruleText = built.ruleText;
      assetOptions = built.assetOptions;
      closesAt = iso(closesAtFor(now, new Date(built.rule.end_at)));
    } else {
      const evidence = getResolver("evidence-quote");
      const urls = (input.evidenceUrls ?? []).filter((u) => /^https:\/\//i.test(u)).slice(0, 5);
      // Fact claims keep no end date through validation, so the deadline is the
      // model's date when it gave one, otherwise a week from now.
      const factDeadline = candidate.endAt ?? iso(addMinutes(now, 7 * 24 * 60));
      // A fact claim is only checkable when it names where the proof lives and
      // quotes the words that must still be there at the deadline.
      if (evidence && urls.length > 0 && normalised.quote) {
        const candidateRule = {
          statement: normalised.statement.slice(0, 500),
          evidence: urls.map((url) => ({ url, must_contain: [normalised.quote as string] })),
          deadline: factDeadline,
        };
        try {
          rule = evidence.validateRule(candidateRule);
          ruleText = evidence.describe(rule);
          closesAt = iso(closesAtFor(now, new Date(factDeadline)));
        } catch {
          rule = { statement: normalised.statement };
          ruleText = "The evidence for this claim is not in a shape the resolver can read.";
          closesAt = iso(addMinutes(now, 30 * 24 * 60));
        }
      } else {
        const reviewer = getResolver("reviewer");
        rule = { statement: normalised.statement };
        ruleText = reviewer
          ? "Settled by a reviewer, with evidence and a 60-minute appeal window."
          : "No resolver yet for this kind of claim: positions are recorded, no score moves.";
        closesAt = iso(addMinutes(now, reviewer ? 60 * 24 : 30 * 24 * 60));
      }
    }
    views.push({
      index: views.length,
      checkable: true,
      kind: check.kind,
      statement: normalised.statement,
      quote: normalised.quote,
      rule,
      ruleText,
      assetOptions,
      missing: [],
      flags: [],
      confidence: normalised.confidence,
      note: normalised.note,
      endAt: normalised.endAt,
      closesAt,
    });
  }

  if (views.length === 0) {
    if (skippedSpam > 0) {
      throw new IntakeError(422, "flagged", "flagged as spam", { flags: skippedSpamFlags });
    }
    throw new IntakeError(422, "no_candidates", "No checkable claim was found in that text.");
  }

  const { token, tokenSha256 } = tokenPair();
  const draftId = newDraftId();
  const draft: Draft = {
    id: draftId,
    tokenSha256,
    mode: input.mode,
    submitterTrustId: input.submitter.id,
    sourceId,
    inputJson: JSON.stringify({
      text,
      sourceAuthor: input.sourceAuthor ?? null,
      sourceUrl: input.sourceUrl ?? null,
      sourcePostedAt: input.sourcePostedAt ?? null,
      evidenceUrls: input.evidenceUrls ?? [],
    }),
    candidatesJson: JSON.stringify(views),
    checkModel: output.model,
    promptVersion: output.promptVersion,
    checkMs: output.ms,
    createdAt: iso(now),
    confirmedAt: null,
    expiresAt: iso(addMinutes(now, 24 * 60)),
  };
  await insertDraft(db, draft);

  return {
    draftId,
    draftToken: token,
    candidates: views,
    droppedNotInSource: dropped,
    check: { model: output.model, promptVersion: output.promptVersion, ms: output.ms },
  };
}

/** Kinds map to the track and the resolver of a confirmed claim. */
export function resolverForKind(kind: ClaimKind): { resolver: string | null; version: string | null; track: Track } {
  if (kind === "crypto_price") return { resolver: "coingecko-price", version: "1", track: "prediction" };
  const evidence = getResolver("evidence-quote");
  if (evidence) return { resolver: evidence.id, version: evidence.version, track: "fact" };
  const reviewer = getResolver("reviewer");
  return reviewer ? { resolver: "reviewer", version: reviewer.version, track: "fact" } : { resolver: null, version: null, track: "fact" };
}
