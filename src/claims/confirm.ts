import type { Db } from "../db/db.js";
import type { Clock } from "../core/clock.js";
import { iso, utcDay } from "../core/clock.js";
import { newClaimId } from "../core/ids.js";
import type { Claim, ClaimKind, PriceRule, ScoreEvent, TrustId } from "../core/types.js";
import {
  findClaimByDedupe,
  findDraft,
  findSource,
  insertClaim,
  insertEvidence,
  markDraftConfirmed,
} from "../db/repo/claims.js";
import { insertScoreEvents, participationToday } from "../db/repo/voting.js";
import { sha256, closesAtFor, IntakeError, resolverForKind, type CandidateView } from "./intake.js";
import { participationDelta, METHOD } from "../scoring/basicScore.js";
import { getResolver } from "../resolvers/resolver.js";

export interface ConfirmDeps {
  db: Db;
  clock: Clock;
  baseUrl: string;
}

export interface ConfirmResult {
  claims: Array<{ id: string; url: string; existed: boolean }>;
}

async function participationEvent(
  db: Db,
  trustId: string,
  now: Date,
  claimId: string | null,
): Promise<ScoreEvent | null> {
  const day = utcDay(now);
  const delta = participationDelta(await participationToday(db, trustId, day));
  if (delta <= 0) return null;
  return {
    trustId,
    claimId,
    settlementId: null,
    kind: "participation" as const,
    track: "participation" as const,
    result: null,
    shareBp: null,
    deltaCp: delta,
    method: METHOD,
    day,
    createdAt: iso(now),
  };
}

/**
 * How much better ranked the top coin must be than every other match before
 * confirm picks it without asking. CoinGecko market cap rank: 1 is the biggest.
 */
export const DOMINANT_RANK_RATIO = 1000;

/**
 * True when the provisional asset is clearly the coin meant, so confirm can use
 * it without an asset_id. That is when the top option is the rule's asset, it
 * has a market cap rank, and every other option is unranked or ranked at least
 * DOMINANT_RANK_RATIO times lower. Example: Bitcoin (rank 1) against a token
 * whose symbol is also BITCOIN (rank 1219). Closer cases still ask.
 */
export function isDominantAsset(candidate: Pick<CandidateView, "assetOptions" | "rule">): boolean {
  const [top, ...others] = candidate.assetOptions;
  if (!top || others.length === 0) return false;
  const ruleAssetId = (candidate.rule as Partial<PriceRule> | null)?.asset?.id;
  if (!ruleAssetId || top.id !== ruleAssetId) return false;
  const topRank = top.marketCapRank;
  if (topRank === null || topRank === undefined || topRank < 1) return false;
  return others.every((o) => o.marketCapRank === null || o.marketCapRank === undefined || o.marketCapRank >= topRank * DOMINANT_RANK_RATIO);
}

export function dedupeKeyFor(input: {
  origin: "own" | "third_party";
  claimantId: string;
  rule: unknown;
  quote?: string | null;
  snapshotSha?: string | null;
}): string {
  if (input.origin === "own") {
    return sha256(`own|${input.claimantId}|${JSON.stringify(input.rule)}`);
  }
  return sha256(`tp|${input.snapshotSha ?? ""}|${input.quote ?? ""}|${JSON.stringify(input.rule)}`);
}

export async function confirmDraft(
  deps: ConfirmDeps,
  input: { draftId: string; token: string; picks: Array<{ index: number; assetId?: string }>; submitter: TrustId },
): Promise<ConfirmResult> {
  const { db, clock, baseUrl } = deps;
  const draft = await findDraft(db, input.draftId);
  if (!draft) throw new IntakeError(404, "draft_not_found", "That draft does not exist.");
  if (draft.tokenSha256 !== sha256(input.token)) {
    throw new IntakeError(403, "bad_token", "That draft link is not valid.");
  }
  if (draft.submitterTrustId !== input.submitter.id) {
    throw new IntakeError(403, "not_submitter", "Only the person who submitted this draft can confirm it.");
  }
  const now = clock.now();
  if (draft.expiresAt < iso(now)) throw new IntakeError(410, "draft_expired", "This draft expired. Submit again.");

  const candidates = JSON.parse(draft.candidatesJson) as CandidateView[];
  const source = draft.sourceId ? await findSource(db, draft.sourceId) : null;
  const claimantId =
    draft.mode === "own" ? draft.submitterTrustId : (source?.authorTrustId ?? draft.submitterTrustId);

  const out: ConfirmResult = { claims: [] };
  await db.transaction(async (tx) => {
    for (const pick of input.picks) {
      const candidate = candidates.find((c) => c.index === pick.index);
      if (!candidate) throw new IntakeError(422, "bad_pick", `No claim at index ${pick.index}.`);
      if (!candidate.checkable || !candidate.rule) {
        const reason = candidate.reason ?? null;
        throw new IntakeError(
          422,
          "not_confirmable",
          reason ? `That claim cannot be confirmed: ${reason.message}.` : "That claim cannot be confirmed yet.",
          reason ? { reason } : {},
        );
      }
      let rule: unknown = candidate.rule;
      let ruleText = candidate.ruleText;
      const autoPick = !pick.assetId && candidate.kind === "crypto_price" && isDominantAsset(candidate);
      if (candidate.kind === "crypto_price" && candidate.assetOptions.length > 0 && !autoPick) {
        if (!pick.assetId) {
          throw new IntakeError(422, "need_asset_choice", "Choose which coin this claim is about.", {
            assetOptions: candidate.assetOptions,
          });
        }
        const chosen = candidate.assetOptions.find((o) => o.id === pick.assetId);
        if (!chosen) throw new IntakeError(422, "need_asset_choice", "That coin is not one of the options.");
        const base = rule as PriceRule;
        const resolver = getResolver("coingecko-price");
        if (!resolver) throw new IntakeError(500, "resolver_missing", "The price resolver is not registered.");
        const newRule: PriceRule = {
          ...base,
          asset: { type: "coingecko_id", id: chosen.id, symbol: chosen.symbol, name: chosen.name },
        };
        rule = resolver.validateRule(newRule);
        ruleText = resolver.describe(rule);
      }
      const kind = candidate.kind as ClaimKind;
      const endAt = candidate.endAt ?? null;
      const opensAt = iso(now);
      let closesAt: string;
      if (kind === "crypto_price" && endAt) {
        const end = new Date(endAt);
        const windowMinutes = (end.getTime() - now.getTime()) / 60_000;
        if (windowMinutes < 20) throw new IntakeError(422, "window_too_short", "The end time must be at least 20 minutes away.");
        if (windowMinutes > 365 * 24 * 60) throw new IntakeError(422, "window_too_long", "The end time must be within 365 days.");
        closesAt = iso(closesAtFor(now, end));
      } else {
        closesAt = candidate.closesAt ?? iso(new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000));
      }
      const { resolver, version, track } = resolverForKind(kind);
      const dedupeKey = dedupeKeyFor({
        origin: draft.mode,
        claimantId,
        rule,
        quote: candidate.quote,
        snapshotSha: source?.snapshotSha256 ?? null,
      });
      const existing = await findClaimByDedupe(tx, dedupeKey);
      if (existing) {
        out.claims.push({ id: existing.id, url: `${baseUrl}/c/${existing.id}`, existed: true });
        continue;
      }
      const id = newClaimId();
      await insertClaim(tx, {
        id,
        status: "open",
        origin: draft.mode,
        claimantTrustId: claimantId,
        submitterTrustId: draft.submitterTrustId,
        sourceId: draft.sourceId,
        kind,
        track,
        statement: candidate.statement,
        quote: candidate.quote,
        quoteVerified: draft.mode === "third_party" && Boolean(candidate.quote),
        resolver,
        resolverVersion: version,
        rule,
        dedupeKey,
        assertedAt: draft.mode === "third_party" ? (source?.postedAt ?? opensAt) : opensAt,
        opensAt,
        closesAt,
        endAt,
        checkModel: draft.checkModel,
        promptVersion: draft.promptVersion,
        checkConfidence: candidate.confidence,
        createdAt: opensAt,
      });
      const inputJson = JSON.parse(draft.inputJson) as { evidenceUrls?: string[]; sourceUrl?: string | null };
      if (draft.mode === "own" && source?.url) {
        await insertEvidence(tx, { claimId: id, url: source.url, addedBy: draft.submitterTrustId, now: opensAt });
      }
      for (const url of inputJson.evidenceUrls ?? []) {
        if (typeof url === "string" && url.startsWith("https://")) {
          await insertEvidence(tx, { claimId: id, url, addedBy: draft.submitterTrustId, now: opensAt });
        }
      }
      out.claims.push({ id, url: `${baseUrl}/c/${id}`, existed: false });
    }
    await markDraftConfirmed(tx, draft.id, iso(now));
    const part = await participationEvent(tx, draft.submitterTrustId, now, out.claims[0]?.id ?? null);
    if (part) await insertScoreEvents(tx, [part]);
  });
  return out;
}

export function claimIsOpen(claim: Claim, now: Date): boolean {
  return claim.status === "open" && claim.closesAt > iso(now);
}
