import type { Db } from "../db/db.js";

export interface Stats {
  claims: number;
  openClaims: number;
  positions: number;
  settled: number;
  anchored: number;
  pending: number;
  trustIds: number;
  people: number;
  agents: number;
  sources: number;
}

export async function getStats(db: Db): Promise<Stats> {
  const one = async (sql: string): Promise<number> => (await db.get<{ n: number }>(sql))?.n ?? 0;
  return {
    claims: await one("SELECT COUNT(*) AS n FROM claims WHERE status != 'hidden'"),
    openClaims: await one("SELECT COUNT(*) AS n FROM claims WHERE status = 'open'"),
    positions: await one("SELECT COUNT(*) AS n FROM votes"),
    settled: await one("SELECT COUNT(*) AS n FROM claims WHERE status IN ('settled','void')"),
    anchored: await one("SELECT COUNT(*) AS n FROM receipts WHERE anchor_status = 'anchored'"),
    pending: await one("SELECT COUNT(*) AS n FROM receipts WHERE anchor_status IN ('pending','failed')"),
    trustIds: await one("SELECT COUNT(*) AS n FROM trust_ids"),
    people: await one("SELECT COUNT(*) AS n FROM trust_ids WHERE kind = 'person'"),
    agents: await one("SELECT COUNT(*) AS n FROM trust_ids WHERE kind = 'agent'"),
    sources: await one("SELECT COUNT(*) AS n FROM trust_ids WHERE kind = 'source'"),
  };
}
