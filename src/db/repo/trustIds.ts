import type { Db } from "../db.js";
import type { TrustId, TrustKind } from "../../core/types.js";
import { newTrustId } from "../../core/ids.js";

interface TrustRow {
  id: string;
  kind: TrustKind;
  handle: string;
  label: string | null;
  google_sub: string | null;
  claimed: number;
  created_at: string;
}

export function rowToTrust(row: TrustRow): TrustId {
  return {
    id: row.id,
    kind: row.kind,
    handle: row.handle,
    label: row.label,
    googleSub: row.google_sub ?? null,
    claimed: row.claimed === 1 ? 1 : 0,
    createdAt: row.created_at,
  };
}

export async function createTrustId(
  db: Db,
  input: {
    kind: TrustKind;
    handle: string;
    label?: string | null;
    googleSub?: string | null;
    solanaAddress?: string | null;
    claimed?: boolean;
    now: string;
  },
): Promise<TrustId> {
  const id = newTrustId();
  const googleSub = input.googleSub ?? null;
  await db.run(
    `INSERT INTO trust_ids (id, kind, handle, label, google_sub, solana_address, claimed, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.kind,
    input.handle,
    input.label ?? null,
    googleSub,
    input.solanaAddress ?? null,
    input.claimed === false ? 0 : 1,
    input.now,
  );
  return {
    id,
    kind: input.kind,
    handle: input.handle,
    label: input.label ?? null,
    googleSub,
    claimed: input.claimed === false ? 0 : 1,
    createdAt: input.now,
  };
}

export async function findTrustById(db: Db, id: string): Promise<TrustId | null> {
  const row = await db.get<TrustRow>("SELECT * FROM trust_ids WHERE id = ?", id);
  return row ? rowToTrust(row) : null;
}

export async function findTrustByHandle(db: Db, handle: string): Promise<TrustId | null> {
  const row = await db.get<TrustRow>("SELECT * FROM trust_ids WHERE handle = ? COLLATE NOCASE", handle);
  return row ? rowToTrust(row) : null;
}

export async function findTrustByGoogleSub(db: Db, googleSub: string): Promise<TrustId | null> {
  const row = await db.get<TrustRow>("SELECT * FROM trust_ids WHERE google_sub = ?", googleSub);
  return row ? rowToTrust(row) : null;
}

export async function findTrustBySolanaAddress(db: Db, address: string): Promise<TrustId | null> {
  const row = await db.get<TrustRow>("SELECT * FROM trust_ids WHERE solana_address = ?", address);
  return row ? rowToTrust(row) : null;
}

/**
 * Sets the google_sub link field on a Trust ID. Throws when another Trust ID
 * already holds the same google_sub (the partial unique index also enforces it).
 */
export async function setTrustGoogleSub(db: Db, trustId: string, googleSub: string): Promise<void> {
  await db.run("UPDATE trust_ids SET google_sub = ? WHERE id = ?", googleSub, trustId);
}

/** Returns the existing Trust ID for a handle or creates it. Used for sources. */
export async function ensureSourceTrustId(db: Db, handle: string, now: string): Promise<TrustId> {
  const existing = await findTrustByHandle(db, handle);
  if (existing) return existing;
  return createTrustId(db, { kind: "source", handle, claimed: false, now });
}

export async function createApiKey(db: Db, trustId: string, keySha256: string, now: string): Promise<void> {
  await db.run("INSERT INTO api_keys (trust_id, key_sha256, created_at) VALUES (?, ?, ?)", trustId, keySha256, now);
}

export async function findTrustByApiKeyHash(db: Db, keySha256: string): Promise<TrustId | null> {
  const row = await db.get<TrustRow>(
    `SELECT t.* FROM api_keys k JOIN trust_ids t ON t.id = k.trust_id
     WHERE k.key_sha256 = ? AND k.revoked_at IS NULL`,
    keySha256,
  );
  return row ? rowToTrust(row) : null;
}

export async function listTrustIds(db: Db, kind?: TrustKind): Promise<TrustId[]> {
  const rows = kind
    ? await db.all<TrustRow>("SELECT * FROM trust_ids WHERE kind = ? ORDER BY created_at", kind)
    : await db.all<TrustRow>("SELECT * FROM trust_ids ORDER BY created_at");
  return rows.map(rowToTrust);
}
