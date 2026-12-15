import type { Db } from "../db.js";
import type {
  Claim,
  ClaimKind,
  ClaimOrigin,
  ClaimStatus,
  Source,
  TextOrigin,
  Track,
} from "../../core/types.js";

interface ClaimRow {
  id: string;
  status: ClaimStatus;
  origin: ClaimOrigin;
  claimant_trust_id: string;
  submitter_trust_id: string | null;
  source_id: string | null;
  kind: ClaimKind;
  track: Track;
  statement: string;
  quote: string | null;
  quote_verified: number;
  resolver: string | null;
  resolver_version: string | null;
  rule_json: string | null;
  dedupe_key: string;
  asserted_at: string;
  opens_at: string;
  closes_at: string;
  end_at: string | null;
  check_model: string | null;
  prompt_version: string | null;
  check_confidence: number | null;
  indexable: number;
  created_at: string;
  settled_at: string | null;
}

function rowToClaim(row: ClaimRow): Claim {
  return {
    id: row.id,
    status: row.status,
    origin: row.origin,
    claimantTrustId: row.claimant_trust_id,
    submitterTrustId: row.submitter_trust_id,
    sourceId: row.source_id,
    kind: row.kind,
    track: row.track,
    statement: row.statement,
    quote: row.quote,
    quoteVerified: row.quote_verified === 1 ? 1 : 0,
    resolver: row.resolver,
    resolverVersion: row.resolver_version,
    rule: row.rule_json ? (JSON.parse(row.rule_json) as unknown) : null,
    dedupeKey: row.dedupe_key,
    assertedAt: row.asserted_at,
    opensAt: row.opens_at,
    closesAt: row.closes_at,
    endAt: row.end_at,
    checkModel: row.check_model,
    promptVersion: row.prompt_version,
    checkConfidence: row.check_confidence,
    indexable: row.indexable === 1 ? 1 : 0,
    createdAt: row.created_at,
    settledAt: row.settled_at,
  };
}

export interface InsertClaim {
  id: string;
  status: ClaimStatus;
  origin: ClaimOrigin;
  claimantTrustId: string;
  submitterTrustId: string | null;
  sourceId: string | null;
  kind: ClaimKind;
  track: Track;
  statement: string;
  quote: string | null;
  quoteVerified: boolean;
  resolver: string | null;
  resolverVersion: string | null;
  rule: unknown;
  dedupeKey: string;
  assertedAt: string;
  opensAt: string;
  closesAt: string;
  endAt: string | null;
  checkModel: string | null;
  promptVersion: string | null;
  checkConfidence: number | null;
  createdAt: string;
}

export async function insertClaim(db: Db, c: InsertClaim): Promise<void> {
  await db.run(
    `INSERT INTO claims (id, status, origin, claimant_trust_id, submitter_trust_id, source_id, kind, track,
      statement, quote, quote_verified, resolver, resolver_version, rule_json, dedupe_key, asserted_at,
      opens_at, closes_at, end_at, check_model, prompt_version, check_confidence, indexable, created_at, settled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL)`,
    c.id,
    c.status,
    c.origin,
    c.claimantTrustId,
    c.submitterTrustId,
    c.sourceId,
    c.kind,
    c.track,
    c.statement,
    c.quote,
    c.quoteVerified ? 1 : 0,
    c.resolver,
    c.resolverVersion,
    c.rule === null ? null : JSON.stringify(c.rule),
    c.dedupeKey,
    c.assertedAt,
    c.opensAt,
    c.closesAt,
    c.endAt,
    c.checkModel,
    c.promptVersion,
    c.checkConfidence,
    c.createdAt,
  );
}

export async function findClaim(db: Db, id: string): Promise<Claim | null> {
  const row = await db.get<ClaimRow>("SELECT * FROM claims WHERE id = ?", id);
  return row ? rowToClaim(row) : null;
}

export async function findClaimByDedupe(db: Db, dedupeKey: string): Promise<Claim | null> {
  const row = await db.get<ClaimRow>("SELECT * FROM claims WHERE dedupe_key = ?", dedupeKey);
  return row ? rowToClaim(row) : null;
}

export async function listClaims(
  db: Db,
  filter: { status?: ClaimStatus | ClaimStatus[]; limit?: number } = {},
): Promise<Claim[]> {
  const statuses = filter.status
    ? Array.isArray(filter.status)
      ? filter.status
      : [filter.status]
    : null;
  const limit = filter.limit ?? 50;
  const rows = statuses
    ? await db.all<ClaimRow>(
        `SELECT * FROM claims WHERE status IN (${statuses.map(() => "?").join(",")})
         ORDER BY created_at DESC LIMIT ?`,
        ...statuses,
        limit,
      )
    : await db.all<ClaimRow>("SELECT * FROM claims ORDER BY created_at DESC LIMIT ?", limit);
  return rows.map(rowToClaim);
}

export async function listOpenClaimsForSettlement(db: Db, now: string): Promise<Claim[]> {
  const rows = await db.all<ClaimRow>(
    `SELECT * FROM claims WHERE status = 'open' AND resolver IS NOT NULL AND closes_at <= ?
     ORDER BY closes_at`,
    now,
  );
  return rows.map(rowToClaim);
}

export async function markClaimSettled(db: Db, id: string, status: "settled" | "void", at: string): Promise<void> {
  await db.run("UPDATE claims SET status = ?, settled_at = ? WHERE id = ?", status, at, id);
}

export async function hideClaim(db: Db, id: string): Promise<void> {
  await db.run("UPDATE claims SET status = 'hidden' WHERE id = ?", id);
}

export async function setClaimIndexable(db: Db, id: string, value: boolean): Promise<void> {
  await db.run("UPDATE claims SET indexable = ? WHERE id = ?", value ? 1 : 0, id);
}

export async function countIndexable(db: Db): Promise<number> {
  const row = await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM claims WHERE indexable = 1");
  return row?.n ?? 0;
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

interface SourceRow {
  id: string;
  kind: "pasted" | "telegram" | "x" | "web";
  url: string | null;
  author_handle: string | null;
  author_trust_id: string | null;
  posted_at: string | null;
  text_origin: TextOrigin;
  snapshot_text: string;
  snapshot_sha256: string;
  external_id: string | null;
  fetched_at: string;
}

function rowToSource(row: SourceRow): Source {
  return {
    id: row.id,
    kind: row.kind,
    url: row.url,
    authorHandle: row.author_handle,
    authorTrustId: row.author_trust_id,
    postedAt: row.posted_at,
    textOrigin: row.text_origin,
    snapshotText: row.snapshot_text,
    snapshotSha256: row.snapshot_sha256,
    externalId: row.external_id,
    fetchedAt: row.fetched_at,
  };
}

export async function insertSource(db: Db, s: Source): Promise<void> {
  await db.run(
    `INSERT INTO sources (id, kind, url, author_handle, author_trust_id, posted_at, text_origin,
      snapshot_text, snapshot_sha256, external_id, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    s.id,
    s.kind,
    s.url,
    s.authorHandle,
    s.authorTrustId,
    s.postedAt,
    s.textOrigin,
    s.snapshotText,
    s.snapshotSha256,
    s.externalId,
    s.fetchedAt,
  );
}

export async function findSource(db: Db, id: string): Promise<Source | null> {
  const row = await db.get<SourceRow>("SELECT * FROM sources WHERE id = ?", id);
  return row ? rowToSource(row) : null;
}

export async function findSourceByExternal(db: Db, kind: string, externalId: string): Promise<Source | null> {
  const row = await db.get<SourceRow>("SELECT * FROM sources WHERE kind = ? AND external_id = ?", kind, externalId);
  return row ? rowToSource(row) : null;
}

// ---------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------

export async function insertEvidence(
  db: Db,
  e: { claimId: string; url: string; note?: string | null; addedBy?: string | null; now: string },
): Promise<void> {
  await db.run(
    `INSERT INTO evidence (claim_id, url, note, verdict, added_by, created_at)
     VALUES (?, ?, ?, 'not_checked', ?, ?)`,
    e.claimId,
    e.url,
    e.note ?? null,
    e.addedBy ?? null,
    e.now,
  );
}

export interface EvidenceRow {
  id: number;
  url: string;
  note: string | null;
  verdict: string;
}

export async function listEvidence(db: Db, claimId: string): Promise<EvidenceRow[]> {
  return db.all<EvidenceRow>(
    "SELECT id, url, note, verdict FROM evidence WHERE claim_id = ? ORDER BY id",
    claimId,
  );
}

// ---------------------------------------------------------------------------
// Drafts
// ---------------------------------------------------------------------------

export interface Draft {
  id: string;
  tokenSha256: string;
  mode: "own" | "third_party";
  submitterTrustId: string;
  sourceId: string | null;
  inputJson: string;
  candidatesJson: string;
  checkModel: string | null;
  promptVersion: string | null;
  checkMs: number | null;
  createdAt: string;
  confirmedAt: string | null;
  expiresAt: string;
}

interface DraftRow {
  id: string;
  token_sha256: string;
  mode: "own" | "third_party";
  submitter_trust_id: string;
  source_id: string | null;
  input_json: string;
  candidates_json: string;
  check_model: string | null;
  prompt_version: string | null;
  check_ms: number | null;
  created_at: string;
  confirmed_at: string | null;
  expires_at: string;
}

function rowToDraft(row: DraftRow): Draft {
  return {
    id: row.id,
    tokenSha256: row.token_sha256,
    mode: row.mode,
    submitterTrustId: row.submitter_trust_id,
    sourceId: row.source_id,
    inputJson: row.input_json,
    candidatesJson: row.candidates_json,
    checkModel: row.check_model,
    promptVersion: row.prompt_version,
    checkMs: row.check_ms,
    createdAt: row.created_at,
    confirmedAt: row.confirmed_at,
    expiresAt: row.expires_at,
  };
}

export async function insertDraft(db: Db, d: Draft): Promise<void> {
  await db.run(
    `INSERT INTO drafts (id, token_sha256, mode, submitter_trust_id, source_id, input_json, candidates_json,
      check_model, prompt_version, check_ms, created_at, confirmed_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    d.id,
    d.tokenSha256,
    d.mode,
    d.submitterTrustId,
    d.sourceId,
    d.inputJson,
    d.candidatesJson,
    d.checkModel,
    d.promptVersion,
    d.checkMs,
    d.createdAt,
    d.expiresAt,
  );
}

export async function findDraft(db: Db, id: string): Promise<Draft | null> {
  const row = await db.get<DraftRow>("SELECT * FROM drafts WHERE id = ?", id);
  return row ? rowToDraft(row) : null;
}

export async function markDraftConfirmed(db: Db, id: string, at: string): Promise<void> {
  await db.run("UPDATE drafts SET confirmed_at = ? WHERE id = ?", at, id);
}
