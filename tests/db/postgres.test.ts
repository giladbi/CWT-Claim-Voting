/**
 * Postgres driver checks. They run only when TEST_DATABASE_URL points at a
 * Postgres database, and skip cleanly otherwise.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { openDb, type Db } from "../../src/db/db.js";
import { createTrustId, findTrustByHandle, findTrustById } from "../../src/db/repo/trustIds.js";
import { findClaim, insertClaim } from "../../src/db/repo/claims.js";
import { findVote, insertScoreEvents, insertVote, listScoreEvents, participationToday } from "../../src/db/repo/voting.js";

const url = (process.env.TEST_DATABASE_URL ?? "").trim();
const maybe = url ? describe : describe.skip;
const suffix = randomBytes(6).toString("hex");
const now = "2026-12-15T12:00:00Z";

maybe("postgres driver", () => {
  let db: Db;
  const createdTrusts: string[] = [];
  const createdClaims: string[] = [];

  beforeAll(async () => {
    db = await openDb({ client: "postgres", url });
  });

  afterAll(async () => {
    if (!db) return;
    try {
      for (const claimId of createdClaims) {
        await db.run("DELETE FROM score_events WHERE claim_id = ?", claimId);
        await db.run("DELETE FROM votes WHERE claim_id = ?", claimId);
        await db.run("DELETE FROM claims WHERE id = ?", claimId);
      }
      for (const trustId of createdTrusts) {
        // score_events and trust_receipts reference the Trust ID, so clear them before the row.
        await db.run("DELETE FROM trust_receipts WHERE trust_id = ?", trustId);
        await db.run("DELETE FROM score_events WHERE trust_id = ?", trustId);
        await db.run("DELETE FROM trust_ids WHERE id = ?", trustId);
      }
    } finally {
      await db.close();
    }
  });

  it("applies the schema and inserts and reads a Trust ID", async () => {
    const handle = `pg_${suffix}`;
    const trust = await createTrustId(db, { kind: "person", handle, now });
    createdTrusts.push(trust.id);

    const byId = await findTrustById(db, trust.id);
    expect(byId?.handle).toBe(handle);
    expect(byId?.kind).toBe("person");

    // handle lookup is case-insensitive, like the SQLite COLLATE NOCASE rule.
    const byHandle = await findTrustByHandle(db, handle.toUpperCase());
    expect(byHandle?.id).toBe(trust.id);
  });

  it("inserts a vote and rejects a conflicting vote for the same claim and Trust ID", async () => {
    const trust = await createTrustId(db, { kind: "person", handle: `pgv_${suffix}`, now });
    createdTrusts.push(trust.id);
    const claimId = `c_pg_${suffix}`;
    await insertClaim(db, {
      id: claimId,
      status: "open",
      origin: "own",
      claimantTrustId: trust.id,
      submitterTrustId: trust.id,
      sourceId: null,
      kind: "crypto_price",
      track: "prediction",
      statement: "Solana above 300",
      quote: null,
      quoteVerified: false,
      resolver: "coingecko-price",
      resolverVersion: "1",
      rule: { asset: { type: "coingecko_id", id: "solana" }, direction: "above", comparator: "at_time", target_usd: "300", start_at: now, end_at: "2026-12-15T14:00:00Z" },
      dedupeKey: `pg_dedupe_${suffix}`,
      assertedAt: now,
      opensAt: now,
      closesAt: "2026-12-15T13:00:00Z",
      endAt: "2026-12-15T14:00:00Z",
      checkModel: null,
      promptVersion: null,
      checkConfidence: null,
      createdAt: now,
    });
    createdClaims.push(claimId);
    expect((await findClaim(db, claimId))?.statement).toBe("Solana above 300");

    const vote = await insertVote(db, {
      claimId,
      trustId: trust.id,
      side: "right",
      weightBp: 10000,
      shareBpAtVote: 5000,
      reason: "because",
      createdAt: now,
    });
    expect(vote.id).toBeGreaterThan(0);
    expect((await findVote(db, claimId, trust.id))?.side).toBe("right");

    await expect(
      insertVote(db, {
        claimId,
        trustId: trust.id,
        side: "wrong",
        weightBp: 10000,
        shareBpAtVote: 5000,
        reason: "again",
        createdAt: now,
      }),
    ).rejects.toThrow();
    expect((await findVote(db, claimId, trust.id))?.side).toBe("right");
  });

  it("inserts and queries score_events", async () => {
    const trust = await createTrustId(db, { kind: "person", handle: `pgs_${suffix}`, now });
    createdTrusts.push(trust.id);
    await insertScoreEvents(db, [
      {
        trustId: trust.id,
        claimId: null,
        settlementId: null,
        kind: "participation",
        track: "participation",
        result: null,
        shareBp: null,
        deltaCp: 20,
        method: "basic-score-v1",
        day: "2026-12-15",
        createdAt: now,
      },
      {
        trustId: trust.id,
        claimId: null,
        settlementId: null,
        kind: "participation",
        track: "participation",
        result: null,
        shareBp: null,
        deltaCp: 30,
        method: "basic-score-v1",
        day: "2026-12-15",
        createdAt: "2026-12-15T12:05:00Z",
      },
    ]);

    const events = await listScoreEvents(db, trust.id);
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.deltaCp)).toEqual([20, 30]);
    expect(await participationToday(db, trust.id, "2026-12-15")).toBe(50);
  });
});
