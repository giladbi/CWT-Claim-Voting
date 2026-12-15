/** Google link field on Trust IDs: POST /api/v1/trust/:id/link-google. */

import { describe, expect, it } from "vitest";
import request from "supertest";
import { makeHarness } from "../helpers/harness.js";
import { findTrustById } from "../../src/db/repo/trustIds.js";

describe("trust link-google", () => {
  it("a signed in Trust ID can set its own google_sub", async () => {
    const h = await makeHarness();
    const alice = await h.makeTrust("alice");
    const res = await request(h.app)
      .post(`/api/v1/trust/${alice.id}/link-google`)
      .set("Cookie", h.cookie(alice))
      .send({ google_sub: "google-alice-1" });
    expect(res.status).toBe(200);
    expect(res.body.google_sub).toBe("google-alice-1");
    expect(res.body.trust_id).toBe(alice.id);
    expect((await findTrustById(h.db, alice.id))?.googleSub).toBe("google-alice-1");
  });

  it("refuses a duplicate google_sub with 409", async () => {
    const h = await makeHarness();
    const alice = await h.makeTrust("alice");
    const bob = await h.makeTrust("bob");
    const first = await request(h.app)
      .post(`/api/v1/trust/${alice.id}/link-google`)
      .set("Cookie", h.cookie(alice))
      .send({ google_sub: "shared-sub" });
    expect(first.status).toBe(200);

    const dup = await request(h.app)
      .post(`/api/v1/trust/${bob.id}/link-google`)
      .set("Cookie", h.cookie(bob))
      .send({ google_sub: "shared-sub" });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("google_sub_taken");
    expect((await findTrustById(h.db, bob.id))?.googleSub).toBeNull();
    expect((await findTrustById(h.db, alice.id))?.googleSub).toBe("shared-sub");
  });

  it("refuses a signed in user linking another Trust ID", async () => {
    const h = await makeHarness();
    const alice = await h.makeTrust("alice");
    const bob = await h.makeTrust("bob");
    const res = await request(h.app)
      .post(`/api/v1/trust/${alice.id}/link-google`)
      .set("Cookie", h.cookie(bob))
      .send({ google_sub: "google-bob-1" });
    expect(res.status).toBe(403);
    expect((await findTrustById(h.db, alice.id))?.googleSub).toBeNull();
    expect((await findTrustById(h.db, bob.id))?.googleSub).toBeNull();
  });

  it("requires a signed in Trust ID or the admin token", async () => {
    const h = await makeHarness();
    const alice = await h.makeTrust("alice");
    const res = await request(h.app)
      .post(`/api/v1/trust/${alice.id}/link-google`)
      .send({ google_sub: "google-alice-1" });
    expect(res.status).toBe(401);
    expect((await findTrustById(h.db, alice.id))?.googleSub).toBeNull();
  });

  it("the admin token can link any Trust ID", async () => {
    const h = await makeHarness();
    const alice = await h.makeTrust("alice");
    const viaHeader = await request(h.app)
      .post(`/api/v1/trust/${alice.id}/link-google`)
      .set("x-admin-token", h.config.adminToken)
      .send({ google_sub: "google-alice-admin" });
    expect(viaHeader.status).toBe(200);
    expect((await findTrustById(h.db, alice.id))?.googleSub).toBe("google-alice-admin");

    const bob = await h.makeTrust("bob");
    const viaCookie = await request(h.app)
      .post(`/api/v1/trust/${bob.id}/link-google`)
      .set("Cookie", `cwt_admin=${encodeURIComponent(h.config.adminToken)}`)
      .send({ google_sub: "google-bob-admin" });
    expect(viaCookie.status).toBe(200);
    expect((await findTrustById(h.db, bob.id))?.googleSub).toBe("google-bob-admin");
  });

  it("rejects an empty google_sub", async () => {
    const h = await makeHarness();
    const alice = await h.makeTrust("alice");
    const res = await request(h.app)
      .post(`/api/v1/trust/${alice.id}/link-google`)
      .set("Cookie", h.cookie(alice))
      .send({ google_sub: "   " });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("bad_google_sub");
  });
});
