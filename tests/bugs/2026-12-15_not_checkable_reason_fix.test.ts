/**
 * Bug fix test, 2026-12-15 (bug A, found live): a crypto claim ending 15
 * minutes ahead came back as checkable:false, rule:null, with no reason, while
 * the model note said all parts were present. Confirm then gave 422
 * not_confirmable with no reason either.
 *
 * Cause: the server rule (end time at least 20 minutes ahead) failed in
 * validate.ts, and intake.ts dropped check.code and check.message.
 *
 * The fix adds `reason` {code, message} on every not checkable candidate,
 * carries it in the confirm 422, and keeps it in the draft data the
 * /draft/:id page reads.
 */

import { describe, expect, it } from "vitest";
import request from "supertest";

import { makeHarness, candidateFor } from "../helpers/harness.js";
import { findDraft } from "../../src/db/repo/claims.js";

const fifteenMinutesAhead = () =>
  candidateFor({
    statement: "Bitcoin will be above $90,000 at 12:15 UTC",
    assetQuery: "bitcoin",
    direction: "above",
    comparator: "at_time",
    targetUsd: "90000",
    endAt: "2026-12-15T12:15:00Z",
    note: "All parts present: asset, direction, number and time.",
  });

describe("bug A: not checkable candidates carry a reason", () => {
  it("check returns the reason for an end time under 20 minutes", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    h.checkerOutput(() => [fifteenMinutesAhead()]);
    const trust = await h.makeTrust("alice");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "Bitcoin above 90000 at 12:15 UTC" });

    expect(res.status).toBe(201);
    const c = res.body.candidates[0];
    expect(c.checkable).toBe(false);
    expect(c.rule).toBeNull();
    expect(c.reason.code).toBe("bad_rule");
    expect(c.reason.message).toBe(
      "The end time is 15 minutes from now, and it must be at least 20 minutes ahead",
    );

    // The draft the /draft/:id page reads keeps the reason too.
    const draft = await findDraft(h.db, res.body.draft_id as string);
    const stored = JSON.parse(draft!.candidatesJson) as Array<{ reason?: { code: string; message: string } }>;
    expect(stored[0]!.reason?.code).toBe("bad_rule");
    expect(stored[0]!.reason?.message).toContain("at least 20 minutes ahead");
  });

  it("confirm 422 not_confirmable says why", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    h.checkerOutput(() => [fifteenMinutesAhead()]);
    const trust = await h.makeTrust("alice");

    const draft = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "Bitcoin above 90000 at 12:15 UTC" });

    const confirmed = await request(h.app)
      .post(`/api/v1/drafts/${draft.body.draft_id}/confirm`)
      .set("Cookie", h.cookie(trust))
      .send({ token: draft.body.draft_token, picks: [{ index: 0 }] });

    expect(confirmed.status).toBe(422);
    expect(confirmed.body.error.code).toBe("not_confirmable");
    expect(confirmed.body.error.message).toContain("at least 20 minutes ahead");
    expect(confirmed.body.error.reason).toEqual({
      code: "bad_rule",
      message: "The end time is 15 minutes from now, and it must be at least 20 minutes ahead",
    });
  });

  it("a model that marks a claim not checkable also gets a reason", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    h.checkerOutput(() => [
      candidateFor({ statement: "Crypto will moon", checkable: false, missing: ["number", "date"], confidence: 40 }),
    ]);
    const trust = await h.makeTrust("alice");

    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "Crypto will moon" });

    expect(res.status).toBe(201);
    const c = res.body.candidates[0];
    expect(c.checkable).toBe(false);
    expect(c.reason.code).toBe("not_checkable");
    expect(c.reason.message).toContain("Missing number, date");
  });

  it("checkable candidates have no reason field", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    const trust = await h.makeTrust("alice");
    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "Solana above 300 at 14:00" });
    expect(res.body.candidates[0].checkable).toBe(true);
    expect(res.body.candidates[0].reason).toBeUndefined();
  });
});
