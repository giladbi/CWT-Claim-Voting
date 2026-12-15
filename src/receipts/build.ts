/** Builds the claim settlement record of PRD section 7.8 and its hash. */

import { canonicalJson, sha256Hex } from "./hash.js";

export type RecordOutcome = "right" | "wrong" | "void";
export type RecordSide = "right" | "wrong";
export type RecordPositionResult = "right" | "wrong" | "late" | null;

export interface ClaimRecordInput {
  receiptId: string;
  claim: {
    id: string;
    origin: string;
    kind: string;
    track: string;
    statement: string;
    quote: string | null;
    claimant: string;
    assertedAt: string;
    opensAt: string;
    closesAt: string;
    endAt: string | null;
  };
  source: {
    url: string | null;
    authorHandle: string;
    snapshotSha256: string;
  } | null;
  rule: {
    resolver: string | null;
    resolverVersion: string | null;
    rule: unknown;
  };
  outcome: {
    result: RecordOutcome;
    decidedAt: string;
    decisiveAt: string | null;
    evidence: unknown;
  };
  tally: {
    rightVotes: number;
    wrongVotes: number;
    rightWeightBp: number;
    wrongWeightBp: number;
    shareRightAtCloseBp: number;
  };
  positions: Array<{
    trustId: string;
    kind: string;
    side: RecordSide;
    votedAt: string;
    weightBp: number;
    shareBpAtVote: number;
    result: RecordPositionResult;
    deltaCp: number;
  }>;
  claimantChange: {
    trustId: string;
    shareBp: number;
    result: RecordSide;
    deltaCp: number;
  } | null;
  supersedes: string | null;
  issuedAt: string;
}

/** Builds the exact record of PRD 7.8: snake_case keys, integers only. */
export function buildClaimRecord(input: ClaimRecordInput): Record<string, unknown> {
  const positions = input.positions
    .map((position) => ({
      trust_id: position.trustId,
      kind: position.kind,
      side: position.side,
      voted_at: position.votedAt,
      weight_bp: position.weightBp,
      share_bp_at_vote: position.shareBpAtVote,
      result: position.result,
      delta_cp: position.deltaCp,
    }))
    .sort((a, b) => {
      if (a.voted_at < b.voted_at) return -1;
      if (a.voted_at > b.voted_at) return 1;
      if (a.trust_id < b.trust_id) return -1;
      if (a.trust_id > b.trust_id) return 1;
      return 0;
    });

  const source = input.source
    ? {
        url: input.source.url,
        author_handle: input.source.authorHandle,
        snapshot_sha256: input.source.snapshotSha256,
      }
    : null;

  const claimantChange = input.claimantChange
    ? {
        trust_id: input.claimantChange.trustId,
        share_bp: input.claimantChange.shareBp,
        result: input.claimantChange.result,
        delta_cp: input.claimantChange.deltaCp,
      }
    : null;

  return {
    v: 1,
    kind: "claim_settlement",
    id: input.receiptId,
    claim: {
      id: input.claim.id,
      origin: input.claim.origin,
      kind: input.claim.kind,
      track: input.claim.track,
      statement: input.claim.statement,
      quote: input.claim.quote,
      claimant: input.claim.claimant,
      source,
      asserted_at: input.claim.assertedAt,
      opens_at: input.claim.opensAt,
      closes_at: input.claim.closesAt,
      end_at: input.claim.endAt,
    },
    rule: {
      resolver: input.rule.resolver,
      resolver_version: input.rule.resolverVersion,
      rule: input.rule.rule,
    },
    outcome: {
      result: input.outcome.result,
      decided_at: input.outcome.decidedAt,
      decisive_at: input.outcome.decisiveAt,
      evidence: input.outcome.evidence,
    },
    tally: {
      right_votes: input.tally.rightVotes,
      wrong_votes: input.tally.wrongVotes,
      right_weight_bp: input.tally.rightWeightBp,
      wrong_weight_bp: input.tally.wrongWeightBp,
      share_right_at_close_bp: input.tally.shareRightAtCloseBp,
    },
    positions,
    claimant_change: claimantChange,
    method: { score: "basic-score-v1", k_cp: 2000, prior_bp: 20000 },
    supersedes: input.supersedes,
    issued_at: input.issuedAt,
  };
}

/** SHA-256 hex of the canonical JSON of a record. */
export function receiptHash(record: Record<string, unknown>): string {
  return sha256Hex(canonicalJson(record));
}
