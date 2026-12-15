/**
 * SQL compatibility check without a Postgres server: pg-mem (an in-memory
 * Postgres emulator, dev dependency) applies schema.postgres.sql and runs the
 * translated queries. This is not a substitute for a real Postgres run.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { newDb } from "pg-mem";
import { translatePlaceholders, translateSql, withReturningId } from "../../src/db/db.js";
import { ENSURE_ROW_SQL, TAKE_CAPPED_SQL } from "../../src/guard/dailyCounter.js";

const schema = readFileSync(resolve(process.cwd(), "src/db/schema.postgres.sql"), "utf8");

describe("postgres schema and SQL translation (pg-mem)", () => {
  it("translates ? placeholders and COLLATE NOCASE", () => {
    expect(translatePlaceholders("SELECT * FROM t WHERE a = ? AND b = ?")).toBe(
      "SELECT * FROM t WHERE a = $1 AND b = $2",
    );
    expect(translatePlaceholders("SELECT '?' AS q, id FROM t WHERE a = ?")).toBe(
      "SELECT '?' AS q, id FROM t WHERE a = $1",
    );
    expect(translateSql("SELECT * FROM trust_ids WHERE handle = ? COLLATE NOCASE")).toBe(
      "SELECT * FROM trust_ids WHERE lower(handle) = lower($1)",
    );
    expect(withReturningId("INSERT INTO votes (claim_id) VALUES (?)")).toBe(
      "INSERT INTO votes (claim_id) VALUES (?) RETURNING id",
    );
    expect(withReturningId("INSERT INTO cg_calls (day, calls) VALUES (?, 1)")).toBe(
      "INSERT INTO cg_calls (day, calls) VALUES (?, 1)",
    );
  });

  it("applies the schema and runs trust id, vote conflict, upsert and score_events queries", async () => {
    const mem = newDb();
    const { Pool } = mem.adapters.createPg();
    const pool = new Pool();

    await pool.query(schema);

    const now = "2026-12-15T12:00:00Z";
    await pool.query(
      translateSql("INSERT INTO trust_ids (id, kind, handle, label, claimed, created_at) VALUES (?, ?, ?, ?, ?, ?)"),
      ["T1", "person", "Alice", null, 1, now],
    );
    const trust = await pool.query(translateSql("SELECT * FROM trust_ids WHERE handle = ? COLLATE NOCASE"), [
      "alice",
    ]);
    expect(trust.rows[0]?.id).toBe("T1");

    await pool.query(
      translateSql(
        `INSERT INTO claims (id, status, origin, claimant_trust_id, kind, track, statement, dedupe_key, asserted_at, opens_at, closes_at, created_at)
         VALUES (?, 'open', 'own', ?, 'crypto_price', 'prediction', 'x', ?, ?, ?, ?, ?)`,
      ),
      ["C1", "T1", "d1", now, now, now, now],
    );

    const vote = await pool.query(
      withReturningId(
        translateSql(
          `INSERT INTO votes (claim_id, trust_id, side, weight_bp, share_bp_at_vote, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ),
      ),
      ["C1", "T1", "right", 10000, 5000, null, now],
    );
    expect(Number(vote.rows[0]?.id)).toBeGreaterThan(0);

    await expect(
      pool.query(
        translateSql(
          `INSERT INTO votes (claim_id, trust_id, side, weight_bp, share_bp_at_vote, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ),
        ["C1", "T1", "wrong", 10000, 5000, null, now],
      ),
    ).rejects.toThrow();

    await pool.query(
      translateSql(
        "INSERT INTO cg_calls (day, calls) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET calls = cg_calls.calls + 1",
      ),
      ["2026-12-15"],
    );
    await pool.query(
      translateSql(
        "INSERT INTO cg_calls (day, calls) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET calls = cg_calls.calls + 1",
      ),
      ["2026-12-15"],
    );
    const calls = await pool.query(translateSql("SELECT calls FROM cg_calls WHERE day = ?"), ["2026-12-15"]);
    expect(Number(calls.rows[0]?.calls)).toBe(2);

    // pg-mem does not infer parameter types and rejects NULL in CHECK (col IN (...)),
    // which real Postgres accepts; numeric values are inline and result is non-null here.
    await pool.query(
      translateSql(
        `INSERT INTO score_events (trust_id, claim_id, settlement_id, kind, track, result, share_bp, delta_cp, method, day, created_at)
         VALUES (?, ?, NULL, 'position', 'prediction', 'right', NULL, 20, ?, ?, ?)`,
      ),
      ["T1", "C1", "basic-score-v1", "2026-12-15", now],
    );
    await pool.query(
      translateSql(
        `INSERT INTO score_events (trust_id, claim_id, settlement_id, kind, track, result, share_bp, delta_cp, method, day, created_at)
         VALUES (?, ?, NULL, 'participation', 'participation', 'right', NULL, 30, ?, ?, ?)`,
      ),
      ["T1", "C1", "basic-score-v1", "2026-12-15", "2026-12-15T12:05:00Z"],
    );
    const events = await pool.query(
      translateSql("SELECT * FROM score_events WHERE trust_id = ? ORDER BY created_at, id"),
      ["T1"],
    );
    expect(events.rows).toHaveLength(2);
    expect(Number(events.rows[0]?.delta_cp)).toBe(20);

    const sum = await pool.query(
      translateSql(
        `SELECT COALESCE(SUM(delta_cp), 0) AS n FROM score_events
         WHERE trust_id = ? AND day = ? AND kind = 'participation'`,
      ),
      ["T1", "2026-12-15"],
    );
    expect(Number(sum.rows[0]?.n)).toBe(30);

    await pool.end();
  });

  it("usage_counters: the capped take stops at the cap", async () => {
    const mem = newDb();
    const { Pool } = mem.adapters.createPg();
    const pool = new Pool();
    await pool.query(schema);
    const sql = translateSql(TAKE_CAPPED_SQL);
    const changes: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      await pool.query(translateSql(ENSURE_ROW_SQL), ["ai_checks", "2026-12-15"]);
      const res = await pool.query(sql, ["ai_checks", "2026-12-15", 2]);
      changes.push(res.rowCount ?? 0);
    }
    expect(changes).toEqual([1, 1, 0]);
    const row = await pool.query(translateSql("SELECT n FROM usage_counters WHERE name = ? AND day = ?"), [
      "ai_checks",
      "2026-12-15",
    ]);
    expect(Number(row.rows[0]?.n)).toBe(2);
    await pool.end();
  });
});
