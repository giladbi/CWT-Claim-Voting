import type { Db } from "../db/db.js";
import type { Clock } from "../core/clock.js";
import { iso } from "../core/clock.js";
import { newReceiptId } from "../core/ids.js";
import type { Claim, ScoreEvent, ScoreProvider } from "../core/types.js";
import {
  findActiveSettlement,
  insertScoreEvents,
  insertSettlement,
  listVotes,
  tally,
} from "../db/repo/voting.js";
import { findSource, listOpenClaimsForSettlement, markClaimSettled } from "../db/repo/claims.js";
import { insertReceipt } from "../db/repo/receipts.js";
import { getResolver } from "../resolvers/resolver.js";
import { crowdShareBp } from "../scoring/basicScore.js";
import { buildClaimRecord, receiptHash } from "../receipts/build.js";

export interface SettleDeps {
  db: Db;
  clock: Clock;
  scoreProvider: ScoreProvider;
  cluster: string;
}

export interface SettleSummary {
  settled: number;
  pending: number;
  skipped: number;
  errors: Array<{ claimId: string; message: string }>;
}

export async function runSettlement(deps: SettleDeps): Promise<SettleSummary> {
  const { db, clock, scoreProvider, cluster } = deps;
  const now = clock.now();
  const summary: SettleSummary = { settled: 0, pending: 0, skipped: 0, errors: [] };
  const claims = await listOpenClaimsForSettlement(db, iso(now));

  for (const claim of claims) {
    if (!claim.resolver) continue;
    const resolver = getResolver(claim.resolver);
    if (!resolver) {
      summary.skipped += 1;
      continue;
    }
    let resolution;
    try {
      resolution = await resolver.resolve(
        {
          id: claim.id,
          kind: claim.kind,
          rule: claim.rule,
          opensAt: claim.opensAt,
          closesAt: claim.closesAt,
          endAt: claim.endAt,
        },
        now,
      );
    } catch (error) {
      summary.errors.push({ claimId: claim.id, message: (error as Error).message });
      continue;
    }
    if (resolution.status !== "final") {
      summary.pending += 1;
      continue;
    }
    try {
      const applied = await applySettlement(deps, claim, {
        outcome: resolution.outcome,
        decidedAt: resolution.decidedAt,
        decisiveAt: resolution.decisiveAt ?? null,
        evidence: resolution.evidence,
        reason: resolution.reason ?? null,
      });
      if (applied) summary.settled += 1;
      else summary.skipped += 1;
    } catch (error) {
      summary.errors.push({ claimId: claim.id, message: (error as Error).message });
    }
  }
  return summary;
}

export interface FinalResolutionInput {
  outcome: "right" | "wrong" | "void";
  decidedAt: string;
  decisiveAt: string | null;
  evidence: unknown;
  reason: string | null;
}

/**
 * Applies one final resolution in a single transaction: settlement, claim
 * status, score events, record and pending receipt. Returns false when an
 * active settlement already exists (idempotent).
 */
export async function applySettlement(
  deps: SettleDeps,
  claim: Claim,
  input: FinalResolutionInput,
): Promise<boolean> {
  const { db, scoreProvider, cluster } = deps;
  if (await findActiveSettlement(db, claim.id)) return false;

  await db.transaction(async (tx) => {
    const settlement = await insertSettlement(tx, {
      claimId: claim.id,
      outcome: input.outcome,
      decidedAt: input.decidedAt,
      decisiveAt: input.decisiveAt,
      resolver: claim.resolver ?? "none",
      resolverVersion: claim.resolverVersion ?? "1",
      evidence: input.evidence,
      reason: input.reason,
      supersedesId: null,
    });
    await markClaimSettled(tx, claim.id, input.outcome === "void" ? "void" : "settled", input.decidedAt);

    const votes = await listVotes(tx, claim.id);
    const t = await tally(tx, claim.id);
    const shareRightAtCloseBp = crowdShareBp(t.rightWeightBp, t.wrongWeightBp);

    let events: ScoreEvent[] = [];
    if (input.outcome !== "void") {
      events = scoreProvider.onSettlement({
        claimId: claim.id,
        claimantTrustId: claim.claimantTrustId,
        outcome: input.outcome,
        track: claim.track,
        decidedAt: input.decidedAt,
        decisiveAt: input.decisiveAt,
        shareRightAtCloseBp,
        votes: votes.map((v) => ({
          trustId: v.trustId,
          side: v.side,
          votedAt: v.createdAt,
          weightBp: v.weightBp,
          shareBpAtVote: v.shareBpAtVote,
        })),
        day: input.decidedAt.slice(0, 10),
      });
    }
    const withSettlement = events.map((e) => ({ ...e, settlementId: settlement.id }));
    await insertScoreEvents(tx, withSettlement);

    const positions = votes.map((v) => {
      const event = withSettlement.find((e) => e.kind === "position" && e.trustId === v.trustId);
      return {
        trustId: v.trustId,
        kind: "position",
        side: v.side,
        votedAt: v.createdAt,
        weightBp: v.weightBp,
        shareBpAtVote: v.shareBpAtVote,
        result: (event?.result ?? null) as "right" | "wrong" | "late" | null,
        deltaCp: event?.deltaCp ?? 0,
      };
    });
    const claimantEvent = withSettlement.find((e) => e.kind === "claimant");
    const source = claim.sourceId ? await findSource(tx, claim.sourceId) : null;
    const receiptId = newReceiptId();
    const record = buildClaimRecord({
      receiptId,
      claim: {
        id: claim.id,
        origin: claim.origin,
        kind: claim.kind,
        track: claim.track,
        statement: claim.statement,
        quote: claim.quote,
        claimant: claim.claimantTrustId,
        assertedAt: claim.assertedAt,
        opensAt: claim.opensAt,
        closesAt: claim.closesAt,
        endAt: claim.endAt,
      },
      source: source
        ? { url: source.url, authorHandle: source.authorHandle ?? "", snapshotSha256: source.snapshotSha256 }
        : null,
      rule: { resolver: claim.resolver, resolverVersion: claim.resolverVersion, rule: claim.rule },
      outcome: {
        result: input.outcome,
        decidedAt: input.decidedAt,
        decisiveAt: input.decisiveAt,
        evidence: input.evidence,
      },
      tally: {
        rightVotes: t.rightVotes,
        wrongVotes: t.wrongVotes,
        rightWeightBp: t.rightWeightBp,
        wrongWeightBp: t.wrongWeightBp,
        shareRightAtCloseBp,
      },
      positions,
      claimantChange: claimantEvent
        ? {
            trustId: claim.claimantTrustId,
            shareBp: shareRightAtCloseBp,
            result: input.outcome === "right" ? "right" : "wrong",
            deltaCp: claimantEvent.deltaCp,
          }
        : null,
      supersedes: null,
      issuedAt: input.decidedAt,
    });
    await insertReceipt(tx, {
      id: receiptId,
      claimId: claim.id,
      kind: "claim_settlement",
      recordJson: JSON.stringify(record),
      sha256: receiptHash(record),
      supersedesId: null,
      cluster,
      createdAt: input.decidedAt,
    });
  });
  return true;
}
