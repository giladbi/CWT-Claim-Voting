import { describe, expect, it } from "vitest";
import request from "supertest";
import { makeHarness } from "../helpers/harness.js";
import { signTrustId } from "../../src/identity/session.js";
import { findTrustById } from "../../src/db/repo/trustIds.js";
import { findClaim } from "../../src/db/repo/claims.js";

async function makeOpenClaim(h: ReturnType<typeof makeHarness>, handle = "maker") {
  const trust = await h.makeTrust(handle);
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

describe("A-05 and A-06 position rules", () => {
  it("A-05: no identity 401, own claim 403, duplicate 409", async () => {
    const h = await makeHarness();
    const { claimId, maker } = await makeOpenClaim(h);
    const voter = await h.makeTrust("voter");

    const anon = await request(h.app).post(`/api/v1/claims/${claimId}/votes`).send({ side: "right" });
    expect(anon.status).toBe(401);

    const own = await request(h.app).post(`/api/v1/claims/${claimId}/votes`).set("Cookie", h.cookie(maker)).send({ side: "right" });
    expect(own.status).toBe(403);
    expect(own.body.error.code).toBe("own_claim");

    const first = await request(h.app).post(`/api/v1/claims/${claimId}/votes`).set("Cookie", h.cookie(voter)).send({ side: "right" });
    expect(first.status).toBe(201);

    const dup = await request(h.app).post(`/api/v1/claims/${claimId}/votes`).set("Cookie", h.cookie(voter)).send({ side: "wrong" });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("duplicate_position");
  });

  it("A-05: a hidden claim takes no positions", async () => {
    const h = await makeHarness();
    const { claimId } = await makeOpenClaim(h);
    await h.db.run("UPDATE claims SET status = 'hidden' WHERE id = ?", claimId);
    const voter = await h.makeTrust("voter");
    const res = await request(h.app).post(`/api/v1/claims/${claimId}/votes`).set("Cookie", h.cookie(voter)).send({ side: "right" });
    expect(res.status).toBe(404);
  });
});

describe("A-12 join and identity", () => {
  it("A-12: a new handle creates a Trust ID and sets the cookie; a taken handle is 409", async () => {
    const h = await makeHarness();
    const res = await request(h.app).post("/join").type("form").send({ handle: "newperson", next: "/board" });
    expect(res.status).toBe(302);
    const cookie = String(res.headers["set-cookie"] ?? "");
    expect(cookie).toContain("cwt_tid=");

    const again = await request(h.app).post("/join").type("form").send({ handle: "NewPerson" });
    expect(again.status).toBe(409);

    const bad = await request(h.app).post("/join").type("form").send({ handle: "x" });
    expect(bad.status).toBe(400);
  });

  it("A-12: a forged cookie is treated as no identity", async () => {
    const h = await makeHarness();
    const trust = await h.makeTrust("alice");
    const forged = signTrustId(trust.id, "wrong-secret");
    const res = await request(h.app).get("/api/v1/trust/me").set("Cookie", `cwt_tid=${encodeURIComponent(forged)}`);
    expect(res.status).toBe(404);
    const real = await request(h.app).get(`/api/v1/trust/${trust.id}`).set("Cookie", `cwt_tid=${encodeURIComponent(forged)}`);
    expect(real.status).toBe(200);
    expect(real.body.display_cp).toBe(100000);
    expect(real.body.ranked).toBe(false);
    expect(await findTrustById(h.db, trust.id)).not.toBeNull();
  });
});

describe("A-13 limits and the trap field", () => {
  it("A-13: the 6th claim check in a day from one address is 429", async () => {
    const h = await makeHarness();
    const trust = await h.makeTrust("alice");
    for (let i = 0; i < 5; i += 1) {
      const ok = await request(h.app).post("/api/v1/claims/check").set("Cookie", h.cookie(trust)).send({ mode: "own", text: "Solana above 300" });
      expect(ok.status).toBe(201);
    }
    const blocked = await request(h.app).post("/api/v1/claims/check").set("Cookie", h.cookie(trust)).send({ mode: "own", text: "Solana above 300" });
    expect(blocked.status).toBe(429);
  });

  it("A-13: the 31st position in a minute is 429", async () => {
    const h = await makeHarness();
    const { claimId } = await makeOpenClaim(h);
    for (let i = 0; i < 30; i += 1) {
      const voter = await h.makeTrust(`v${i}`);
      const res = await request(h.app).post(`/api/v1/claims/${claimId}/votes`).set("Cookie", h.cookie(voter)).send({ side: "right" });
      expect(res.status).toBe(201);
    }
    const voter = await h.makeTrust("v30");
    const blocked = await request(h.app).post(`/api/v1/claims/${claimId}/votes`).set("Cookie", h.cookie(voter)).send({ side: "right" });
    expect(blocked.status).toBe(429);
  });

  it("A-13: a filled trap field saves nothing", async () => {
    const h = await makeHarness();
    const trust = await h.makeTrust("alice");
    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "Solana above 300", website: "http://spam.example" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    const count = (await h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM drafts"))!.n;
    expect(count).toBe(0);
  });
});

describe("A-16 and A-17 admin", () => {
  it("A-16: admin needs the token, and hiding a claim removes it", async () => {
    const h = await makeHarness();
    const { claimId } = await makeOpenClaim(h);
    const noToken = await request(h.app).get("/admin");
    expect(noToken.status).toBe(401);

    const login = await request(h.app).post("/admin/login").type("form").send({ token: h.config.adminToken });
    expect(login.status).toBe(302);
    const adminCookie = String(login.headers["set-cookie"] ?? "").split(";")[0]!;

    const hide = await request(h.app).post(`/admin/claims/${claimId}/hide`).set("Cookie", adminCookie);
    expect(hide.status).toBe(302);
    const page = await request(h.app).get(`/c/${claimId}`);
    expect(page.status).toBe(404);
    expect((await findClaim(h.db, claimId))!.status).toBe("hidden");
  });

  it("A-17: the 21st indexable claim is refused", async () => {
    const h = await makeHarness();
    const { claimId } = await makeOpenClaim(h);
    await h.db.run("UPDATE claims SET indexable = 0");
    for (let i = 0; i < 20; i += 1) {
      await h.db.run(
        `INSERT INTO claims (id, status, origin, claimant_trust_id, kind, track, statement, dedupe_key, asserted_at, opens_at, closes_at, indexable, created_at)
         VALUES (?, 'open', 'own', (SELECT id FROM trust_ids LIMIT 1), 'crypto_price', 'prediction', 'x', ?, '2026-12-15T12:00:00Z', '2026-12-15T12:00:00Z', '2026-12-15T13:00:00Z', 1, '2026-12-15T12:00:00Z')`,
        `c_pad${i}`,
        `pad${i}`,
      );
    }
    const login = await request(h.app).post("/admin/login").type("form").send({ token: h.config.adminToken });
    const adminCookie = String(login.headers["set-cookie"] ?? "").split(";")[0]!;
    const res = await request(h.app).post(`/admin/claims/${claimId}/indexable`).set("Cookie", adminCookie);
    expect(res.status).toBe(409);
  });
});

describe("A-20 and A-23 board and stats", () => {
  it("A-20: a fresh Trust ID is unranked on the board", async () => {
    const h = await makeHarness();
    await h.makeTrust("someone");
    const res = await request(h.app).get("/api/v1/board");
    expect(res.status).toBe(200);
    expect(res.body.ranked).toHaveLength(0);
    expect(res.body.unranked).toHaveLength(1);
  });

  it("A-23: stats equal row counts", async () => {
    const h = await makeHarness();
    await makeOpenClaim(h);
    const res = await request(h.app).get("/api/v1/stats");
    expect(res.body.claims).toBe(1);
    expect(res.body.openClaims).toBe(1);
    expect(res.body.trustIds).toBe(1);
    expect(res.body.agents).toBe(0);
  });
});
