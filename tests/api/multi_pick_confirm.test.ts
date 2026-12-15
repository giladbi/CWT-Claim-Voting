/**
 * The draft page lets a submitter tick one claim, several, or all of them.
 * This checks the web form route turns every tick into a real claim.
 */

import { describe, expect, it } from "vitest";
import request from "supertest";
import { makeHarness, candidateFor } from "../helpers/harness.js";

async function twoCandidateDraft(h: ReturnType<typeof makeHarness>) {
  h.checkerOutput(() => [
    candidateFor({
      index: 0,
      statement: "Solana will be at or above $300",
      quote: "Solana will be at or above 300",
      assetQuery: "solana",
      direction: "above",
      comparator: "at_time",
      targetUsd: "300",
      endAt: "2026-12-15T14:00:00Z",
    }),
    candidateFor({
      index: 1,
      statement: "Bitcoin will be at or above $100000",
      quote: "Bitcoin will be at or above 100000",
      assetQuery: "bitcoin",
      direction: "above",
      comparator: "at_time",
      targetUsd: "100000",
      endAt: "2026-12-15T14:00:00Z",
    }),
  ]);
  const trust = await h.makeTrust("alice");
  const res = await request(h.app)
    .post("/api/v1/claims/check")
    .set("Cookie", h.cookie(trust))
    .send({
      mode: "own",
      text: "Solana will be at or above 300 and Bitcoin will be at or above 100000 by 14:00",
    });
  expect(res.status).toBe(201);
  return { trust, draftId: res.body.draft_id as string, token: res.body.draft_token as string, res };
}

describe("multi pick confirm", () => {
  it("turns two ticks into two claims", async () => {
    const h = await makeHarness();
    const { trust, draftId, token } = await twoCandidateDraft(h);

    const confirm = await request(h.app)
      .post(`/draft/${draftId}/confirm`)
      .set("Cookie", h.cookie(trust))
      .type("form")
      .send({ token, pick: ["0", "1"] });

    expect(confirm.status).toBe(302);
    const rows = (await h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM claims"))!;
    expect(rows.n).toBe(2);
  });

  it("turns one tick into one claim", async () => {
    const h = await makeHarness();
    const { trust, draftId, token } = await twoCandidateDraft(h);

    const confirm = await request(h.app)
      .post(`/draft/${draftId}/confirm`)
      .set("Cookie", h.cookie(trust))
      .type("form")
      .send({ token, pick: "1" });

    expect(confirm.status).toBe(302);
    const rows = await h.db.all<{ statement: string }>("SELECT statement FROM claims");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.statement).toContain("Bitcoin");
  });

  it("refuses a confirm with nothing ticked", async () => {
    const h = await makeHarness();
    const { trust, draftId, token } = await twoCandidateDraft(h);

    const confirm = await request(h.app)
      .post(`/draft/${draftId}/confirm`)
      .set("Cookie", h.cookie(trust))
      .type("form")
      .send({ token });

    expect(confirm.status).toBe(422);
    expect(confirm.text).toContain("Pick at least one claim");
    const rows = (await h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM claims"))!;
    expect(rows.n).toBe(0);
  });
});
