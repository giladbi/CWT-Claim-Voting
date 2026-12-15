import { describe, expect, it } from "vitest";
import request from "supertest";
import { makeHarness, flatSeries } from "../helpers/harness.js";
import { runSettlement } from "../../src/settle/job.js";
import { runAnchorJob } from "../../src/anchor/job.js";
import { findClaim } from "../../src/db/repo/claims.js";
import { findActiveSettlement, listVotes } from "../../src/db/repo/voting.js";
import { findReceiptByClaim } from "../../src/db/repo/receipts.js";
import { scoreView } from "../../src/scoring/basicScore.js";
import { listScoreEvents } from "../../src/db/repo/voting.js";

const END_AT = "2026-12-15T14:00:00Z";

describe("E-01 the whole loop on fakes", () => {
  it("runs claim, positions, settlement, score, record, anchor and verify", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    const maker = await h.makeTrust("qa_maker");
    const a = await h.makeTrust("voter_a");
    const b = await h.makeTrust("voter_b");
    const c = await h.makeTrust("voter_c");
    const d = await h.makeTrust("voter_d");

    // 1. Intake A
    const check = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(maker))
      .send({ mode: "own", text: "Solana will be above $300 at 14:00 UTC today" });
    expect(check.status).toBe(201);
    expect(check.body.candidates[0].ruleText).toContain("Solana");
    const draftId = check.body.draft_id as string;
    const token = check.body.draft_token as string;

    // 2. Confirm
    const confirm = await request(h.app)
      .post(`/api/v1/drafts/${draftId}/confirm`)
      .set("Cookie", h.cookie(maker))
      .send({ token, picks: [{ index: 0 }] });
    expect(confirm.status).toBe(201);
    const claimId = confirm.body.claims[0].id as string;

    // 3. Four positions in the order of PRD 7.5
    for (const [trust, side] of [
      [a, "right"],
      [b, "right"],
      [c, "wrong"],
      [d, "right"],
    ] as const) {
      const vote = await request(h.app)
        .post(`/api/v1/claims/${claimId}/votes`)
        .set("Cookie", h.cookie(trust))
        .send({ side, reason: "because" });
      expect(vote.status).toBe(201);
    }
    const shares = (await listVotes(h.db, claimId)).map((v) => v.shareBpAtVote);
    expect(shares).toEqual([5000, 6000, 3333, 5714]);

    // 4. A late position is refused after the close time (13:00)
    h.clock.set("2026-12-15T13:00:00Z");
    const late = await request(h.app)
      .post(`/api/v1/claims/${claimId}/votes`)
      .set("Cookie", h.cookie(await h.makeTrust("voter_late")))
      .send({ side: "right" });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe("positions_closed");

    // 5. Price data: 5-minute points, last one 350 (above the 300 target)
    const from = new Date("2026-12-15T12:00:00Z");
    const to = new Date(END_AT);
    h.setSeries("solana", flatSeries(from, to, 260, 350));

    // 6. Settle after end + 10 minutes
    h.clock.set("2026-12-15T14:11:00Z");
    const summary = await runSettlement({
      db: h.db,
      clock: h.clock,
      scoreProvider: h.deps.scoreProvider,
      cluster: "devnet",
    });
    expect(summary.settled).toBe(1);
    const claim = (await findClaim(h.db, claimId))!;
    expect(claim.status).toBe("settled");
    const settlement = (await findActiveSettlement(h.db, claimId))!;
    expect(settlement.outcome).toBe("right");

    // 7. Score events match PRD 7.3 and 7.5
    const deltas = (await listScoreEvents(h.db, a.id)).filter((e) => e.kind === "position").map((e) => e.deltaCp);
    expect(deltas).toEqual([1000]);
    expect((await listScoreEvents(h.db, b.id)).filter((e) => e.kind === "position")[0]!.deltaCp).toBe(800);
    expect((await listScoreEvents(h.db, c.id)).filter((e) => e.kind === "position")[0]!.deltaCp).toBe(-667);
    expect((await listScoreEvents(h.db, d.id)).filter((e) => e.kind === "position")[0]!.deltaCp).toBe(857);
    expect((await listScoreEvents(h.db, maker.id)).filter((e) => e.kind === "claimant")[0]!.deltaCp).toBe(750);

    // 8. Voter A's displayed score: 100000 + trunc(1000/6) + 20 = 100186
    const view = scoreView(a.id, await listScoreEvents(h.db, a.id));
    expect(view.displayCp).toBe(100186);
    expect(view.n).toBe(1);
    expect(view.ranked).toBe(false);

    // 9. Record and anchor
    const receipt = (await findReceiptByClaim(h.db, claimId))!;
    expect(receipt.anchorStatus).toBe("pending");
    const anchored = await runAnchorJob({ db: h.db, clock: h.clock, anchor: h.anchor });
    expect(anchored.anchored).toBe(1);
    const after = (await findReceiptByClaim(h.db, claimId))!;
    expect(after.anchorStatus).toBe("anchored");

    // 10. Verify page and API
    const verify = await request(h.app).get(`/verify/${receipt.id}`);
    expect(verify.status).toBe(200);
    expect(verify.text).toContain("Hashes match");
    const api = await request(h.app).get(`/api/v1/receipts/${receipt.id}`);
    expect(api.status).toBe(200);
    expect(api.body.memo).toBe(`cwt-trust:v1:${receipt.id}:${receipt.sha256}`);

    // 11. Profile page shows the change
    const profile = await request(h.app).get(`/u/${a.id}`);
    expect(profile.status).toBe(200);
    expect(profile.text).toContain("1,002");
    expect(profile.text).toContain("Unranked: 1 of 10 settled claims");

    // 12. Settling twice changes nothing
    const again = await runSettlement({
      db: h.db,
      clock: h.clock,
      scoreProvider: h.deps.scoreProvider,
      cluster: "devnet",
    });
    expect(again.settled).toBe(0);
  });
});
