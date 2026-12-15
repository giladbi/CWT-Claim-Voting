/** Shared domain types and the five plug-in interfaces (PRD section 5). */

export type TrustKind = "person" | "agent" | "source";
export type ClaimOrigin = "own" | "third_party" | "feed";
export type ClaimKind = "crypto_price" | "general_fact";
export type Track = "prediction" | "fact";
export type ClaimStatus = "open" | "settled" | "void" | "hidden";
export type Side = "right" | "wrong";
export type Outcome = "right" | "wrong" | "void";
export type TextOrigin = "post_text" | "pasted" | "typed_by_submitter";
export type Direction = "above" | "below";
export type Comparator = "at_time" | "touch_by";
export type ScoreEventKind = "position" | "claimant" | "participation" | "reversal";
export type ScoreTrack = "prediction" | "fact" | "participation";
export type ScoreResult = "right" | "wrong" | "late";
export type AnchorStatus = "pending" | "anchored" | "failed";

export interface TrustId {
  id: string;
  kind: TrustKind;
  handle: string;
  label: string | null;
  /** Google account subject id. Link field only; Google sign-in is not built. */
  googleSub: string | null;
  claimed: 0 | 1;
  createdAt: string;
}

export interface TrustReceipt {
  id: string;
  trustId: string;
  sha256: string;
  memo: string;
  signature: string | null;
  slot: string | null;
  status: AnchorStatus;
  createdAt: string;
}

export interface Source {
  id: string;
  kind: "pasted" | "telegram" | "x" | "web";
  url: string | null;
  authorHandle: string | null;
  authorTrustId: string | null;
  postedAt: string | null;
  textOrigin: TextOrigin;
  snapshotText: string;
  snapshotSha256: string;
  externalId: string | null;
  fetchedAt: string;
}

export interface AssetRef {
  type: "coingecko_id" | "onchain_token";
  id?: string;
  symbol?: string;
  name?: string;
  network?: string;
  address?: string;
  pool?: string;
}

export interface PriceRule {
  asset: AssetRef;
  direction: Direction;
  comparator: Comparator;
  target_usd: string;
  start_at: string;
  end_at: string;
}

export interface Claim {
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
  quoteVerified: 0 | 1;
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
  indexable: 0 | 1;
  createdAt: string;
  settledAt: string | null;
}

export interface Vote {
  id: number;
  claimId: string;
  trustId: string;
  side: Side;
  weightBp: number;
  shareBpAtVote: number;
  reason: string | null;
  createdAt: string;
}

export interface Settlement {
  id: number;
  claimId: string;
  outcome: Outcome;
  decidedAt: string;
  decisiveAt: string | null;
  resolver: string;
  resolverVersion: string;
  evidence: unknown;
  reason: string | null;
  supersedesId: number | null;
  active: 0 | 1;
}

export interface ScoreEvent {
  id?: number;
  trustId: string;
  claimId: string | null;
  settlementId: number | null;
  kind: ScoreEventKind;
  track: ScoreTrack;
  result: ScoreResult | null;
  shareBp: number | null;
  deltaCp: number;
  method: string;
  day: string;
  createdAt: string;
}

export interface Receipt {
  id: string;
  claimId: string | null;
  kind: "claim_settlement" | "daily_root";
  recordJson: string;
  sha256: string;
  supersedesId: string | null;
  cluster: string;
  anchorStatus: AnchorStatus;
  txSignature: string | null;
  anchoredAt: string | null;
  attempts: number;
  lastError: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Plug-in 1: source adapter
// ---------------------------------------------------------------------------

export interface FollowedSource {
  id: number;
  kind: string;
  handle: string;
  trustId: string;
  lastExternalId: string | null;
  active: 0 | 1;
}

export interface SourcePost {
  externalId: string;
  postedAt: string;
  text: string;
  url: string;
}

export interface SourceAdapter {
  id: string;
  fetchNew(source: FollowedSource, sinceId?: string): Promise<SourcePost[]>;
}

// ---------------------------------------------------------------------------
// Plug-in 2: AI checker
// ---------------------------------------------------------------------------

export interface CheckInput {
  mode: "own" | "third_party";
  now: string;
  text: string;
}

export interface CheckCandidate {
  index: number;
  checkable: boolean;
  kind: ClaimKind | "other";
  statement: string;
  quote: string | null;
  assetQuery: string | null;
  direction: Direction | null;
  comparator: Comparator | null;
  targetUsd: string | null;
  endAt: string | null;
  missing: string[];
  flags: string[];
  confidence: number;
  note: string;
}

export interface CheckOutput {
  candidates: CheckCandidate[];
  model: string;
  promptVersion: string;
  ms: number;
}

export interface Checker {
  id: string;
  check(input: CheckInput): Promise<CheckOutput>;
}

// ---------------------------------------------------------------------------
// Plug-in 3: resolver
// ---------------------------------------------------------------------------

export interface ClaimForResolve {
  id: string;
  kind: ClaimKind;
  rule: unknown;
  opensAt: string;
  closesAt: string;
  endAt: string | null;
}

export type Resolution =
  | { status: "pending" }
  | {
      status: "final";
      outcome: Outcome;
      decidedAt: string;
      decisiveAt?: string;
      evidence: Record<string, unknown>;
      reason?: string;
    };

export interface Resolver {
  id: string;
  version: string;
  kinds: ClaimKind[];
  validateRule(rule: unknown): unknown;
  describe(rule: unknown): string;
  resolve(claim: ClaimForResolve, now: Date): Promise<Resolution>;
}

// ---------------------------------------------------------------------------
// Plug-in 4: identity and score provider
// ---------------------------------------------------------------------------

export interface SettlementInput {
  claimId: string;
  claimantTrustId: string;
  outcome: Outcome;
  track: Track;
  decidedAt: string;
  decisiveAt: string | null;
  shareRightAtCloseBp: number;
  votes: Array<{
    trustId: string;
    side: Side;
    votedAt: string;
    weightBp: number;
    shareBpAtVote: number;
  }>;
  day: string;
}

export interface ScoreView {
  trustId: string;
  displayCp: number;
  n: number;
  ranked: boolean;
  hitRate: number | null;
  range: { low: number; high: number } | null;
  breakdown: { prediction: number; fact: number; participation: number };
}

export interface ScoreProvider {
  id: string;
  onSettlement(input: SettlementInput): ScoreEvent[];
  getScore(trustId: string): Promise<ScoreView>;
  getVoteWeightBp(trustId: string): Promise<number>;
}

// ---------------------------------------------------------------------------
// Plug-in 5: anchor
// ---------------------------------------------------------------------------

export interface Anchor {
  id: string;
  cluster: string;
  send(memo: string): Promise<{ signature: string }>;
  read(signature: string): Promise<{ memo: string | null; slot: number; blockTime: number | null }>;
}
