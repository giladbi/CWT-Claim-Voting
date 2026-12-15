import { describe, expect, it } from "vitest";
import request from "supertest";
import { makeHarness, flatSeries } from "../helpers/harness.js";
import { runSettlement } from "../../src/settle/job.js";
import { runAnchorJob } from "../../src/anchor/job.js";
import { findClaim } from "../../src/db/repo/claims.js";
import { findActiveSettlement } from "../../src/db/repo/voting.js";
import { findReceiptByClaim } from "../../src/db/repo/receipts.js";
import { registerResolver } from "../../src/resolvers/resolver.js";
import type { Resolver } from "../../src/core/types.js";

const END = "2026-12-15T14:00:00Z";

async function oneClaim(h: ReturnType<typeof makeHarness>) {
  const trust = await h.makeTrust("maker");
  const res = await request(h.app)
    .post("/api/v1/claims/check")
    .set("Cookie", h.cookie(trust))
    .send({ mode: "own", text: "Solana above 300" });
  const confirm = await request(h.app)
    .post(`/api/v1/drafts/${res.body.draft_id}/confirm`)
    .set("Cookie", h.cookie(trust))
    .send({ token: res.body.draft_token, picks: [{ index: 0 }] });
  return { claimId: confirm.body.claims[0].id as string, maker: trust };
}

describe("A-07 to A-11 settlement and anchoring", () => {
  it("A-09: too little price data settles as Void and moves no score", async () => {
    const h = await makeHarness();
    const { claimId, maker } = await oneClaim(h);
    h.setSeries("solana", [[new Date("2026-12-15T13:00:00Z").getTime(), 250]]);
    h.clock.set("2026-12-15T20:11:00Z");
    const summary = await runSettlement({ db: h.db, clock: h.clock, scoreProvider: h.deps.scoreProvider, cluster: "devnet" });
    expect(summary.settled).toBe(1);
    expect((await findClaim(h.db, claimId))!.status).toBe("void");
    const events = (await h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM score_events WHERE claim_id = ? AND kind != 'participation'", claimId))!;
    expect(events.n).toBe(0);
    expect((await findActiveSettlement(h.db, claimId))!.outcome).toBe("void");
    const page = await request(h.app).get(`/c/${claimId}`);
    expect(page.text).toContain("Void: no score moved");
    void maker;
  });

  it("A-07: at_time stays pending until 10 minutes after the end", async () => {
    const h = await makeHarness();
    const { claimId } = await oneClaim(h);
    h.setSeries("solana", flatSeries(new Date("2026-12-15T12:00:00Z"), new Date(END), 250, 350));
    h.clock.set("2026-12-15T13:30:00Z");
    const early = await runSettlement({ db: h.db, clock: h.clock, scoreProvider: h.deps.scoreProvider, cluster: "devnet" });
    expect(early.settled).toBe(0);
    expect((await findClaim(h.db, claimId))!.status).toBe("open");
  });

  it("A-10: a failed anchor is recorded, and the next run anchors it once", async () => {
    const h = await makeHarness();
    const { claimId } = await oneClaim(h);
    h.setSeries("solana", flatSeries(new Date("2026-12-15T12:00:00Z"), new Date(END), 250, 350));
    h.clock.set("2026-12-15T14:11:00Z");
    await runSettlement({ db: h.db, clock: h.clock, scoreProvider: h.deps.scoreProvider, cluster: "devnet" });
    h.anchor.failNext = true;
    const failed = await runAnchorJob({ db: h.db, clock: h.clock, anchor: h.anchor });
    expect(failed.failed).toBe(1);
    const receipt = (await findReceiptByClaim(h.db, claimId))!;
    expect(receipt.anchorStatus).toBe("failed");
    expect(receipt.attempts).toBe(1);
    expect(receipt.lastError).toBeTruthy();

    const ok = await runAnchorJob({ db: h.db, clock: h.clock, anchor: h.anchor });
    expect(ok.anchored).toBe(1);
    const after = (await findReceiptByClaim(h.db, claimId))!;
    expect(after.anchorStatus).toBe("anchored");
    expect(h.anchor.sent).toHaveLength(1);

    const twice = await runAnchorJob({ db: h.db, clock: h.clock, anchor: h.anchor });
    expect(twice.anchored + twice.recovered).toBe(0);
  });

  it("A-11: a changed record makes the verify page say the hash does not match", async () => {
    const h = await makeHarness();
    const { claimId } = await oneClaim(h);
    h.setSeries("solana", flatSeries(new Date("2026-12-15T12:00:00Z"), new Date(END), 250, 350));
    h.clock.set("2026-12-15T14:11:00Z");
    await runSettlement({ db: h.db, clock: h.clock, scoreProvider: h.deps.scoreProvider, cluster: "devnet" });
    await runAnchorJob({ db: h.db, clock: h.clock, anchor: h.anchor });
    const receipt = (await findReceiptByClaim(h.db, claimId))!;
    const clean = await request(h.app).get(`/verify/${receipt.id}`);
    expect(clean.text).toContain("Hashes match");

    const tampered = receipt.recordJson.replace('"result":"right"', '"result":"wrong"');
    expect(tampered).not.toBe(receipt.recordJson);
    await h.db.run("UPDATE receipts SET record_json = ? WHERE id = ?", tampered, receipt.id);
    const bad = await request(h.app).get(`/verify/${receipt.id}`);
    expect(bad.text).toContain("Hash does not match");
  });

  it("A-22: one failing resolver leaves its claim open and the others settle", async () => {
    const h = await makeHarness();
    const boom: Resolver = {
      id: "boom",
      version: "1",
      kinds: ["crypto_price"],
      validateRule: (r) => r,
      describe: () => "boom",
      resolve: async () => {
        throw new Error("resolver exploded");
      },
    };
    registerResolver(boom);
    const { claimId: okClaim } = await oneClaim(h);
    const broken = await h.makeTrust("broken");
    await h.db.run(
      `INSERT INTO claims (id, status, origin, claimant_trust_id, kind, track, statement, resolver, resolver_version, rule_json, dedupe_key, asserted_at, opens_at, closes_at, end_at, created_at)
       VALUES ('c_broken', 'open', 'own', ?, 'crypto_price', 'prediction', 'broken', 'boom', '1', '{}', 'broken', '2026-12-15T12:00:00Z', '2026-12-15T12:00:00Z', '2026-12-15T13:00:00Z', '2026-12-15T14:00:00Z', '2026-12-15T12:00:00Z')`,
      broken.id,
    );
    h.setSeries("solana", flatSeries(new Date("2026-12-15T12:00:00Z"), new Date(END), 250, 350));
    h.clock.set("2026-12-15T14:11:00Z");
    const summary = await runSettlement({ db: h.db, clock: h.clock, scoreProvider: h.deps.scoreProvider, cluster: "devnet" });
    expect(summary.settled).toBe(1);
    expect(summary.errors).toHaveLength(1);
    expect(summary.errors[0]!.claimId).toBe("c_broken");
    expect((await findClaim(h.db, okClaim))!.status).toBe("settled");
    expect((await findClaim(h.db, "c_broken"))!.status).toBe("open");
  });
});
