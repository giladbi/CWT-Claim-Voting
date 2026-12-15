/** Sign in with Google: POST /api/v1/auth/google, POST /auth/google-web and the /join block. */

import { describe, expect, it } from "vitest";
import request from "supertest";
import { makeHarness } from "../helpers/harness.js";
import { findTrustByGoogleSub, findTrustById, listTrustIds } from "../../src/db/repo/trustIds.js";
import { verifyTrustCookie } from "../../src/identity/session.js";

const CLIENT_ID = "client-123.apps.googleusercontent.com";
const EXP = String(Math.floor(Date.parse("2026-12-15T12:00:00Z") / 1000) + 3600);

/** Fake tokeninfo: each token string maps to a Google account. Unknown tokens get a 400. */
function fakeTokeninfo(accounts: Record<string, { sub: string; email: string }>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const token = new URL(String(input)).searchParams.get("id_token") ?? "";
    const account = accounts[token];
    if (!account) {
      return new Response(JSON.stringify({ error: "invalid_token" }), { status: 400 });
    }
    return new Response(
      JSON.stringify({ ...account, email_verified: "true", aud: CLIENT_ID, exp: EXP }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

const ACCOUNTS = {
  "tok-alice": { sub: "g-alice", email: "alice@example.com" },
  "tok-alice-work": { sub: "g-alice-work", email: "alice@work.example" },
};

async function harness() {
  return makeHarness(undefined, { googleFetch: fakeTokeninfo(ACCOUNTS), config: { googleClientId: CLIENT_ID } });
}

function trustCookieFrom(res: request.Response, secret: string): string | null {
  const raw = res.headers["set-cookie"] as unknown as string[] | undefined;
  const cookie = (raw ?? []).find((c) => c.startsWith("cwt_tid="));
  if (!cookie) return null;
  const value = decodeURIComponent(cookie.split(";")[0]!.slice("cwt_tid=".length));
  return verifyTrustCookie(value, secret);
}

describe("POST /api/v1/auth/google", () => {
  it("first sign in creates a Trust ID with google_sub and sets the cookie", async () => {
    const h = await harness();
    const res = await request(h.app).post("/api/v1/auth/google").send({ id_token: "tok-alice" });
    expect(res.status).toBe(200);
    expect(res.body.trust.handle).toBe("alice");
    expect(res.body.trust.kind).toBe("person");
    expect(res.body.trust.google_sub).toBe("g-alice");
    expect(trustCookieFrom(res, h.config.sessionSecret)).toBe(res.body.trust.id);
    const stored = await findTrustById(h.db, res.body.trust.id);
    expect(stored?.googleSub).toBe("g-alice");
    expect(stored?.label).toBeNull();
  });

  it("second sign in with the same sub reuses the same Trust ID", async () => {
    const h = await harness();
    const first = await request(h.app).post("/api/v1/auth/google").send({ id_token: "tok-alice" });
    const second = await request(h.app).post("/api/v1/auth/google").send({ id_token: "tok-alice" });
    expect(second.status).toBe(200);
    expect(second.body.trust.id).toBe(first.body.trust.id);
    expect(trustCookieFrom(second, h.config.sessionSecret)).toBe(first.body.trust.id);
    expect((await listTrustIds(h.db, "person")).length).toBe(1);
  });

  it("two emails with the same local part get different handles", async () => {
    const h = await harness();
    const a = await request(h.app).post("/api/v1/auth/google").send({ id_token: "tok-alice" });
    const b = await request(h.app).post("/api/v1/auth/google").send({ id_token: "tok-alice-work" });
    expect(a.body.trust.handle).toBe("alice");
    expect(b.status).toBe(200);
    expect(b.body.trust.handle).toBe("alice2");
    expect(b.body.trust.id).not.toBe(a.body.trust.id);
  });

  it("a handle already taken by the handle form gets a suffix", async () => {
    const h = await harness();
    await h.makeTrust("alice");
    const res = await request(h.app).post("/api/v1/auth/google").send({ id_token: "tok-alice" });
    expect(res.body.trust.handle).toBe("alice2");
  });

  it("a bad token is 401 with the verifier code and sets no cookie", async () => {
    const h = await harness();
    const res = await request(h.app).post("/api/v1/auth/google").send({ id_token: "tok-nobody" });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("invalid_token");
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(await listTrustIds(h.db)).toHaveLength(0);
  });

  it("a missing id_token is 400", async () => {
    const h = await harness();
    const res = await request(h.app).post("/api/v1/auth/google").send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("missing_id_token");
    expect(res.headers["set-cookie"]).toBeUndefined();
  });
});

describe("web Google sign in", () => {
  it("/join renders the Google button when a client id is set, and keeps the handle form", async () => {
    const h = await harness();
    const res = await request(h.app).get("/join?next=%2Fboard");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Continue with Google");
    expect(res.text).toContain("https://accounts.google.com/gsi/client");
    expect(res.text).toContain(`data-client_id="${CLIENT_ID}"`);
    expect(res.text).toContain('action="/join"');
    expect(res.text).toContain('name="handle"');
  });

  it("/join shows a note when Google is not configured", async () => {
    const h = await makeHarness();
    const res = await request(h.app).get("/join");
    expect(res.text).toContain("Google sign in is not configured on this server");
    expect(res.text).not.toContain("accounts.google.com/gsi/client");
    expect(res.text).toContain('name="handle"');
  });

  it("POST /auth/google-web signs in and redirects to next", async () => {
    const h = await harness();
    const res = await request(h.app)
      .post("/auth/google-web")
      .type("form")
      .send({ credential: "tok-alice", next: "/board" });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/board");
    const trustId = trustCookieFrom(res, h.config.sessionSecret);
    expect(trustId).toBeTruthy();
    expect((await findTrustByGoogleSub(h.db, "g-alice"))?.id).toBe(trustId);
  });

  it("POST /auth/google-web refuses an outside redirect", async () => {
    const h = await harness();
    const res = await request(h.app)
      .post("/auth/google-web")
      .type("form")
      .send({ credential: "tok-alice", next: "//evil.example" });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/");
  });

  it("POST /auth/google-web with a bad token shows the join page with no cookie", async () => {
    const h = await harness();
    const res = await request(h.app).post("/auth/google-web").type("form").send({ credential: "tok-nobody" });
    expect(res.status).toBe(401);
    expect(res.text).toContain("Google did not accept that sign in.");
    expect(res.headers["set-cookie"]).toBeUndefined();
  });
});
