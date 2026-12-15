-- Postgres schema for Community Claim Voting (PRD section 6), translated from schema.sql.

CREATE TABLE IF NOT EXISTS trust_ids (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('person','agent','source')),
  handle TEXT NOT NULL UNIQUE,
  label TEXT,
  google_sub TEXT,
  solana_address TEXT,
  claimed INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

-- SQLite used UNIQUE COLLATE NOCASE on handle; this index keeps that rule.
CREATE UNIQUE INDEX IF NOT EXISTS trust_ids_handle_nocase ON trust_ids (lower(handle));
CREATE UNIQUE INDEX IF NOT EXISTS trust_ids_google_sub ON trust_ids (google_sub) WHERE google_sub IS NOT NULL;
-- solana_address: added in place on older databases by applySchema (db.ts), its unique index is created there too.

CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trust_id TEXT NOT NULL REFERENCES trust_ids(id),
  key_sha256 TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('pasted','telegram','x','web')),
  url TEXT,
  author_handle TEXT,
  author_trust_id TEXT REFERENCES trust_ids(id),
  posted_at TEXT,
  text_origin TEXT NOT NULL CHECK (text_origin IN ('post_text','pasted','typed_by_submitter')),
  snapshot_text TEXT NOT NULL,
  snapshot_sha256 TEXT NOT NULL,
  external_id TEXT,
  fetched_at TEXT NOT NULL,
  UNIQUE (kind, external_id)
);

CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  token_sha256 TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('own','third_party')),
  submitter_trust_id TEXT NOT NULL REFERENCES trust_ids(id),
  source_id TEXT REFERENCES sources(id),
  input_json TEXT NOT NULL,
  candidates_json TEXT NOT NULL,
  check_model TEXT,
  prompt_version TEXT,
  check_ms INTEGER,
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('open','settled','void','hidden')),
  origin TEXT NOT NULL CHECK (origin IN ('own','third_party','feed')),
  claimant_trust_id TEXT NOT NULL REFERENCES trust_ids(id),
  submitter_trust_id TEXT REFERENCES trust_ids(id),
  source_id TEXT REFERENCES sources(id),
  kind TEXT NOT NULL CHECK (kind IN ('crypto_price','general_fact')),
  track TEXT NOT NULL CHECK (track IN ('prediction','fact')),
  statement TEXT NOT NULL,
  quote TEXT,
  quote_verified INTEGER NOT NULL DEFAULT 0,
  resolver TEXT,
  resolver_version TEXT,
  rule_json TEXT,
  dedupe_key TEXT NOT NULL UNIQUE,
  asserted_at TEXT NOT NULL,
  opens_at TEXT NOT NULL,
  closes_at TEXT NOT NULL,
  end_at TEXT,
  check_model TEXT,
  prompt_version TEXT,
  check_confidence INTEGER,
  indexable INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  settled_at TEXT
);

CREATE TABLE IF NOT EXISTS evidence (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  claim_id TEXT NOT NULL REFERENCES claims(id),
  url TEXT NOT NULL,
  note TEXT,
  verdict TEXT NOT NULL DEFAULT 'not_checked'
    CHECK (verdict IN ('supports','contradicts','not_mentioned','not_checked')),
  added_by TEXT REFERENCES trust_ids(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS votes (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  claim_id TEXT NOT NULL REFERENCES claims(id),
  trust_id TEXT NOT NULL REFERENCES trust_ids(id),
  side TEXT NOT NULL CHECK (side IN ('right','wrong')),
  weight_bp INTEGER NOT NULL,
  share_bp_at_vote INTEGER NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (claim_id, trust_id)
);

CREATE TABLE IF NOT EXISTS settlements (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  claim_id TEXT NOT NULL REFERENCES claims(id),
  outcome TEXT NOT NULL CHECK (outcome IN ('right','wrong','void')),
  decided_at TEXT NOT NULL,
  decisive_at TEXT,
  resolver TEXT NOT NULL,
  resolver_version TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  reason TEXT,
  supersedes_id INTEGER REFERENCES settlements(id),
  active INTEGER NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX IF NOT EXISTS one_active_settlement ON settlements(claim_id) WHERE active = 1;

CREATE TABLE IF NOT EXISTS score_events (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trust_id TEXT NOT NULL REFERENCES trust_ids(id),
  claim_id TEXT REFERENCES claims(id),
  settlement_id INTEGER REFERENCES settlements(id),
  kind TEXT NOT NULL CHECK (kind IN ('position','claimant','participation','reversal')),
  track TEXT NOT NULL CHECK (track IN ('prediction','fact','participation')),
  result TEXT CHECK (result IN ('right','wrong','late')),
  share_bp INTEGER,
  delta_cp INTEGER NOT NULL,
  method TEXT NOT NULL,
  day TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS score_events_trust ON score_events(trust_id);

CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  claim_id TEXT REFERENCES claims(id),
  kind TEXT NOT NULL CHECK (kind IN ('claim_settlement','daily_root')),
  record_json TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  supersedes_id TEXT REFERENCES receipts(id),
  cluster TEXT NOT NULL,
  anchor_status TEXT NOT NULL CHECK (anchor_status IN ('pending','anchored','failed')),
  tx_signature TEXT,
  anchored_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trust_receipts (
  id TEXT PRIMARY KEY,
  trust_id TEXT NOT NULL REFERENCES trust_ids(id),
  sha256 TEXT NOT NULL,
  memo TEXT NOT NULL,
  signature TEXT,
  slot TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','anchored','failed')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS trust_receipts_trust ON trust_receipts(trust_id);

CREATE TABLE IF NOT EXISTS cg_cache (
  key TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cg_calls (
  day TEXT PRIMARY KEY,
  calls INTEGER NOT NULL
);

-- Daily usage counters shared by every process and kept across restarts.
-- name is the budget (for example 'ai_checks' or 'apify_yt'), day is the UTC day.
CREATE TABLE IF NOT EXISTS usage_counters (
  name TEXT NOT NULL,
  day TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (name, day)
);

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  claim_id TEXT NOT NULL REFERENCES claims(id),
  proposed_outcome TEXT NOT NULL,
  evidence_url TEXT NOT NULL,
  note TEXT,
  proposed_at TEXT NOT NULL,
  appeal_ends_at TEXT NOT NULL,
  appeal_by TEXT REFERENCES trust_ids(id),
  appeal_url TEXT,
  appeal_note TEXT,
  appealed_at TEXT,
  final_outcome TEXT,
  final_note TEXT,
  finalized_at TEXT
);

CREATE TABLE IF NOT EXISTS followed_sources (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind TEXT NOT NULL,
  handle TEXT NOT NULL,
  trust_id TEXT NOT NULL REFERENCES trust_ids(id),
  last_external_id TEXT,
  last_polled_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (kind, handle)
);
