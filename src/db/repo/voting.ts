import type { Db } from "../db.js";
import type { ScoreEvent, Settlement, Side, Vote } from "../../core/types.js";

interface VoteRow {
  id: number;
  claim_id: string;
  trust_id: string;
  side: Side;
  weight_bp: number;
  share_bp_at_vote: number;
  reason: string | null;
  created_at: string;
}

function rowToVote(row: VoteRow): Vote {
  return {
    id: row.id,
    claimId: row.claim_id,
    trustId: row.trust_id,
    side: row.side,
    weightBp: row.weight_bp,
    shareBpAtVote: row.share_bp_at_vote,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

export async function listVotes(db: Db, claimId: string): Promise<Vote[]> {
  const rows = await db.all<VoteRow>(
    "SELECT * FROM votes WHERE claim_id = ? ORDER BY created_at, id",
    claimId,
  );
  return rows.map(rowToVote);
}

export async function findVote(db: Db, claimId: string, trustId: string): Promise<Vote | null> {
  const row = await db.get<VoteRow>("SELECT * FROM votes WHERE claim_id = ? AND trust_id = ?", claimId, trustId);
  return row ? rowToVote(row) : null;
}

export async function insertVote(
  db: Db,
  v: {
    claimId: string;
    trustId: string;
    side: Side;
    weightBp: number;
    shareBpAtVote: number;
    reason: string | null;
    createdAt: string;
  },
): Promise<Vote> {
  const info = await db.run(
    `INSERT INTO votes (claim_id, trust_id, side, weight_bp, share_bp_at_vote, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    v.claimId,
    v.trustId,
    v.side,
    v.weightBp,
    v.shareBpAtVote,
    v.reason,
    v.createdAt,
  );
  return {
    id: Number(info.lastInsertRowid),
    claimId: v.claimId,
    trustId: v.trustId,
    side: v.side,
    weightBp: v.weightBp,
    shareBpAtVote: v.shareBpAtVote,
    reason: v.reason,
    createdAt: v.createdAt,
  };
}

export async function tally(db: Db, claimId: string): Promise<{ rightVotes: number; wrongVotes: number; rightWeightBp: number; wrongWeightBp: number }> {
  const row = await db.get<{
    right_votes: number | null;
    wrong_votes: number | null;
    right_weight_bp: number | null;
    wrong_weight_bp: number | null;
  }>(
    `SELECT
       SUM(CASE WHEN side = 'right' THEN 1 ELSE 0 END) AS right_votes,
       SUM(CASE WHEN side = 'wrong' THEN 1 ELSE 0 END) AS wrong_votes,
       SUM(CASE WHEN side = 'right' THEN weight_bp ELSE 0 END) AS right_weight_bp,
       SUM(CASE WHEN side = 'wrong' THEN weight_bp ELSE 0 END) AS wrong_weight_bp
     FROM votes WHERE claim_id = ?`,
    claimId,
  );
  return {
    rightVotes: row?.right_votes ?? 0,
    wrongVotes: row?.wrong_votes ?? 0,
    rightWeightBp: row?.right_weight_bp ?? 0,
    wrongWeightBp: row?.wrong_weight_bp ?? 0,
  };
}

interface SettlementRow {
  id: number;
  claim_id: string;
  outcome: "right" | "wrong" | "void";
  decided_at: string;
  decisive_at: string | null;
  resolver: string;
  resolver_version: string;
  evidence_json: string;
  reason: string | null;
  supersedes_id: number | null;
  active: number;
}

function rowToSettlement(row: SettlementRow): Settlement {
  return {
    id: row.id,
    claimId: row.claim_id,
    outcome: row.outcome,
    decidedAt: row.decided_at,
    decisiveAt: row.decisive_at,
    resolver: row.resolver,
    resolverVersion: row.resolver_version,
    evidence: JSON.parse(row.evidence_json) as unknown,
    reason: row.reason,
    supersedesId: row.supersedes_id,
    active: row.active === 1 ? 1 : 0,
  };
}

export async function findActiveSettlement(db: Db, claimId: string): Promise<Settlement | null> {
  const row = await db.get<SettlementRow>(
    "SELECT * FROM settlements WHERE claim_id = ? AND active = 1",
    claimId,
  );
  return row ? rowToSettlement(row) : null;
}

export async function findSettlementById(db: Db, id: number): Promise<Settlement | null> {
  const row = await db.get<SettlementRow>("SELECT * FROM settlements WHERE id = ?", id);
  return row ? rowToSettlement(row) : null;
}

export async function insertSettlement(
  db: Db,
  s: {
    claimId: string;
    outcome: "right" | "wrong" | "void";
    decidedAt: string;
    decisiveAt: string | null;
    resolver: string;
    resolverVersion: string;
    evidence: unknown;
    reason: string | null;
    supersedesId: number | null;
  },
): Promise<Settlement> {
  const info = await db.run(
    `INSERT INTO settlements (claim_id, outcome, decided_at, decisive_at, resolver, resolver_version,
      evidence_json, reason, supersedes_id, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    s.claimId,
    s.outcome,
    s.decidedAt,
    s.decisiveAt,
    s.resolver,
    s.resolverVersion,
    JSON.stringify(s.evidence),
    s.reason,
    s.supersedesId,
  );
  return {
    id: Number(info.lastInsertRowid),
    claimId: s.claimId,
    outcome: s.outcome,
    decidedAt: s.decidedAt,
    decisiveAt: s.decisiveAt,
    resolver: s.resolver,
    resolverVersion: s.resolverVersion,
    evidence: s.evidence,
    reason: s.reason,
    supersedesId: s.supersedesId,
    active: 1,
  };
}

// ---------------------------------------------------------------------------
// Score events
// ---------------------------------------------------------------------------

interface ScoreRow {
  id: number;
  trust_id: string;
  claim_id: string | null;
  settlement_id: number | null;
  kind: ScoreEvent["kind"];
  track: ScoreEvent["track"];
  result: ScoreEvent["result"];
  share_bp: number | null;
  delta_cp: number;
  method: string;
  day: string;
  created_at: string;
}

function rowToScore(row: ScoreRow): ScoreEvent {
  return {
    id: row.id,
    trustId: row.trust_id,
    claimId: row.claim_id,
    settlementId: row.settlement_id,
    kind: row.kind,
    track: row.track,
    result: row.result,
    shareBp: row.share_bp,
    deltaCp: row.delta_cp,
    method: row.method,
    day: row.day,
    createdAt: row.created_at,
  };
}

export async function insertScoreEvents(db: Db, events: ScoreEvent[]): Promise<void> {
  for (const e of events) {
    await db.run(
      `INSERT INTO score_events (trust_id, claim_id, settlement_id, kind, track, result, share_bp, delta_cp,
        method, day, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      e.trustId,
      e.claimId,
      e.settlementId,
      e.kind,
      e.track,
      e.result,
      e.shareBp,
      e.deltaCp,
      e.method,
      e.day,
      e.createdAt,
    );
  }
}

export async function listScoreEvents(db: Db, trustId: string): Promise<ScoreEvent[]> {
  const rows = await db.all<ScoreRow>(
    "SELECT * FROM score_events WHERE trust_id = ? ORDER BY created_at, id",
    trustId,
  );
  return rows.map(rowToScore);
}

export async function listAllScoreEvents(db: Db): Promise<ScoreEvent[]> {
  const rows = await db.all<ScoreRow>("SELECT * FROM score_events ORDER BY id");
  return rows.map(rowToScore);
}

export async function participationToday(db: Db, trustId: string, day: string): Promise<number> {
  const row = await db.get<{ n: number }>(
    `SELECT COALESCE(SUM(delta_cp), 0) AS n FROM score_events
     WHERE trust_id = ? AND day = ? AND kind = 'participation'`,
    trustId,
    day,
  );
  return row?.n ?? 0;
}
