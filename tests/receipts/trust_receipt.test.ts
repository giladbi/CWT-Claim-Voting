/** Per Trust ID score receipt: record, hash, memo, anchoring and routes. */

import { describe, expect, it } from "vitest";
import request from "supertest";
import { makeHarness } from "../helpers/harness.js";
import { insertScoreEvents } from "../../src/db/repo/voting.js";
import { findTrustById } from "../../src/db/repo/trustIds.js";
import { findLatestTrustReceipt } from "../../src/db/repo/trustReceipts.js";
import {
  anchorTrustReceipt,
  buildTrustMemo,
  buildTrustRecord,
} from "../../src/receipts/trustReceipt.js";
import { sha256Hex } from "../../src/receipts/hash.js";
import type { Anchor, ScoreEvent } from "../../src/core/types.js";

const NOW = "2026-12-15T12:00:00Z";

function participation(trustId: string, deltaCp: number, createdAt = NOW, day = "2026-12-15"): ScoreEvent {
  return {
    trustId,
    claimId: null,
    settlementId: null,
    kind: "participation",
    track: "participation",
    result: null,
    shareBp: null,
    deltaCp,
    method: "basic-score-v1",
    day,
    createdAt,
  };
}

describe("trust score receipt", () => {
  it("buildTrustRecord is deterministic and changes when a score event is added", async () => {
    const h = await makeHarness();
    const trust = await h.makeTrust("alice");
    await insertScoreEvents(h.db, [participation(trust.id, 20)]);

    const first = await buildTrustRecord(h.db, trust.id, NOW);
    const second = await buildTrustRecord(h.db, trust.id, NOW);
    expect(first).toBe(second);

    const record = JSON.parse(first) as {
      v: number;
      trust_id: string;
      handle: string;
      kind: string;
      google_sub: string | null;
      score: { facts_cp: number; prediction_cp: number; participation_cp: number };
      events: Array<Record<string, unknown>>;
    };
    expect(record.v).toBe(1);
    expect(record.trust_id).toBe(trust.id);
    expect(record.handle).toBe("alice");
    expect(record.kind).toBe("person");
    expect(record.google_sub).toBeNull();
    expect(record.score).toEqual({ facts_cp: 0, prediction_cp: 0, participation_cp: 20 });
    expect(record.events).toEqual([
      { kind: "participation", track: "participation", result: null, delta_cp: 20, claim_id: null, day: "2026-12-15" },
    ]);

    await insertScoreEvents(h.db, [participation(trust.id, 20, "2026-12-15T12:05:00Z")]);
    const after = await buildTrustRecord(h.db, trust.id, NOW);
    expect(after).not.toBe(first);
    const recordAfter = JSON.parse(after) as typeof record;
    expect(recordAfter.events).toHaveLength(2);
    expect(recordAfter.score.participation_cp).toBe(40);
  });

  it("anchorTrustReceipt stores pending then anchored with FakeAnchor and the memo format", async () => {
    const h = await makeHarness();
    const trust = await h.makeTrust("bob");
    await insertScoreEvents(h.db, [participation(trust.id, 20)]);
    const recordJson = await buildTrustRecord(h.db, trust.id, NOW);
    const expectedSha = sha256Hex(recordJson);

    let statusDuringSend: string | null = null;
    const spyAnchor: Anchor = {
      id: "fake",
      cluster: "fake",
      async send(memo: string) {
        const row = await findLatestTrustReceipt(h.db, trust.id);
        statusDuringSend = row?.status ?? null;
        return h.anchor.send(memo);
      },
      read: (signature) => h.anchor.read(signature),
    };

    const receipt = await anchorTrustReceipt(h.db, spyAnchor, trust.id, NOW);
    expect(statusDuringSend).toBe("pending");
    expect(receipt.status).toBe("anchored");
    expect(receipt.signature).toBe("FakeSig1");
    expect(receipt.slot).toBe("1");
    expect(receipt.sha256).toBe(expectedSha);
    const expectedMemo = `cwt-trust:id:v1:${trust.id}:${expectedSha}`;
    expect(receipt.memo).toBe(expectedMemo);
    expect(buildTrustMemo(trust.id, expectedSha)).toBe(expectedMemo);
    expect(h.anchor.sent).toEqual([expectedMemo]);

    const stored = await findLatestTrustReceipt(h.db, trust.id);
    expect(stored?.status).toBe("anchored");
    expect(stored?.id).toBe(receipt.id);
  });

  it("refuses with 422 no_events when the Trust ID has no score events", async () => {
    const h = await makeHarness();
    const trust = await h.makeTrust("empty");
    await expect(buildTrustRecord(h.db, trust.id, NOW)).rejects.toMatchObject({
      status: 422,
      code: "no_events",
    });
    await expect(anchorTrustReceipt(h.db, h.anchor, trust.id, NOW)).rejects.toMatchObject({
      status: 422,
      code: "no_events",
    });
    expect(await findLatestTrustReceipt(h.db, trust.id)).toBeNull();
    expect(h.anchor.sent).toHaveLength(0);
  });

  it("anchor failure sets status failed with signature null and keeps the memo", async () => {
    const h = await makeHarness();
    const trust = await h.makeTrust("carol");
    await insertScoreEvents(h.db, [participation(trust.id, 20)]);
    h.anchor.failNext = true;

    const receipt = await anchorTrustReceipt(h.db, h.anchor, trust.id, NOW);
    expect(receipt.status).toBe("failed");
    expect(receipt.signature).toBeNull();
    expect(receipt.slot).toBeNull();
    expect(receipt.memo).toBe(`cwt-trust:id:v1:${trust.id}:${receipt.sha256}`);
    expect(h.anchor.sent).toHaveLength(0);
  });

  it("anchor route needs the admin token and the receipt route reports matches", async () => {
    const h = await makeHarness();
    const trust = await h.makeTrust("dave");
    await insertScoreEvents(h.db, [participation(trust.id, 20)]);

    const denied = await request(h.app).post(`/api/v1/trust/${trust.id}/anchor`);
    expect(denied.status).toBe(401);

    const before = await request(h.app).get(`/api/v1/trust/${trust.id}/receipt`);
    expect(before.status).toBe(404);

    const anchored = await request(h.app)
      .post(`/api/v1/trust/${trust.id}/anchor`)
      .set("x-admin-token", h.config.adminToken);
    expect(anchored.status).toBe(201);
    expect(anchored.body.status).toBe("anchored");
    expect(anchored.body.trust_id).toBe(trust.id);
    expect(anchored.body.memo).toMatch(new RegExp(`^cwt-trust:id:v1:${trust.id}:[0-9a-f]{64}$`));

    const fresh = await request(h.app).get(`/api/v1/trust/${trust.id}/receipt`);
    expect(fresh.status).toBe(200);
    expect(fresh.body.matches).toBe(true);
    expect(fresh.body.id).toBe(anchored.body.id);

    // A new score event makes the stored receipt no longer match the current record.
    await insertScoreEvents(h.db, [participation(trust.id, 20, "2026-12-15T12:05:00Z")]);
    const stale = await request(h.app).get(`/api/v1/trust/${trust.id}/receipt`);
    expect(stale.status).toBe(200);
    expect(stale.body.matches).toBe(false);
  });

  it("stores google_sub in the record when the Trust ID is linked", async () => {
    const h = await makeHarness();
    const trust = await h.makeTrust("erin");
    await insertScoreEvents(h.db, [participation(trust.id, 20)]);
    await h.db.run("UPDATE trust_ids SET google_sub = ? WHERE id = ?", "google-123", trust.id);
    expect((await findTrustById(h.db, trust.id))?.googleSub).toBe("google-123");
    const record = JSON.parse(await buildTrustRecord(h.db, trust.id, NOW)) as { google_sub: string | null };
    expect(record.google_sub).toBe("google-123");
  });
});
