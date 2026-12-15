/** Sign in with Firebase ID tokens on the Google sign in routes. */

import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { makeHarness } from "../helpers/harness.js";
import { findTrustByGoogleSub, findTrustById, listTrustIds } from "../../src/db/repo/trustIds.js";
import { verifyTrustCookie } from "../../src/identity/session.js";
import { FIREBASE_JWKS_URL, clearFirebaseJwksCache } from "../../src/identity/firebase.js";

const PROJECT_ID = "cw-trust-test";
const CLIENT_ID = "client-123.apps.googleusercontent.com";
const NOW_S = Math.floor(Date.parse("2026-12-15T12:00:00Z") / 1000);
const EXP = String(NOW_S + 3600);

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PUBLIC_JWK = { ...publicKey.export({ format: "jwk" }), kid: "kid-1", alg: "RS256", use: "sig" };

function b64(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function firebaseToken(overrides: Record<string, unknown> = {}): string {
  const header = { alg: "RS256", kid: "kid-1", typ: "JWT" };
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: "firebase-alice",
    iat: NOW_S - 60,
    exp: NOW_S + 3600,
    email: "alice@example.com",
    email_verified: true,
    name: "Alice",
    ...overrides,
  };
  const unsigned = `${b64(header)}.${b64(payload)}`;
  const signature = cryptoSign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
}

/** Fake fetch for both the Firebase JWKS endpoint and Google tokeninfo. */
function fakeFetch(): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === FIREBASE_JWKS_URL) {
      return new Response(JSON.stringify({ keys: [PUBLIC_JWK] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    const token = new URL(url).searchParams.get("id_token") ?? "";
    if (token !== "tok-alice") {
      return new Response(JSON.stringify({ error: "invalid_token" }), { status: 400 });
    }
    return new Response(
      JSON.stringify({
        sub: "g-alice",
        email: "alice@example.com",
        email_verified: "true",
        aud: CLIENT_ID,
        exp: EXP,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

async function harness(firebaseProjectId = PROJECT_ID) {
  return makeHarness(undefined, {
    googleFetch: fakeFetch(),
    config: { googleClientId: CLIENT_ID, firebaseProjectId },
  });
}

function trustCookieFrom(res: request.Response, secret: string): string | null {
  const raw = res.headers["set-cookie"] as unknown as string[] | undefined;
  const cookie = (raw ?? []).find((c) => c.startsWith("cwt_tid="));
  if (!cookie) return null;
  const value = decodeURIComponent(cookie.split(";")[0]!.slice("cwt_tid=".length));
  return verifyTrustCookie(value, secret);
}

beforeEach(() => {
  clearFirebaseJwksCache();
});

describe("Firebase sign in: POST /api/v1/auth/google", () => {
  it("first sign in creates a Trust ID with google_sub and sets the cookie", async () => {
    const h = await harness();
    const res = await request(h.app).post("/api/v1/auth/google").send({ id_token: firebaseToken() });
    expect(res.status).toBe(200);
    expect(res.body.trust.handle).toBe("alice");
    expect(res.body.trust.kind).toBe("person");
    expect(res.body.trust.google_sub).toBe("firebase-alice");
    expect(trustCookieFrom(res, h.config.sessionSecret)).toBe(res.body.trust.id);
    const stored = await findTrustById(h.db, res.body.trust.id);
    expect(stored?.googleSub).toBe("firebase-alice");
  });

  it("second sign in with the same sub reuses the same Trust ID", async () => {
    const h = await harness();
    const first = await request(h.app).post("/api/v1/auth/google").send({ id_token: firebaseToken() });
    const second = await request(h.app).post("/api/v1/auth/google").send({ id_token: firebaseToken() });
    expect(second.status).toBe(200);
    expect(second.body.trust.id).toBe(first.body.trust.id);
    expect(trustCookieFrom(second, h.config.sessionSecret)).toBe(first.body.trust.id);
    expect((await listTrustIds(h.db, "person")).length).toBe(1);
  });

  it("a token with iss of a different project is rejected 401", async () => {
    const h = await harness();
    const token = firebaseToken({ iss: "https://securetoken.google.com/other-project", aud: "other-project" });
    const res = await request(h.app).post("/api/v1/auth/google").send({ id_token: token });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("invalid_token");
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(await listTrustIds(h.db)).toHaveLength(0);
  });

  it("rejects a Firebase token with 503 firebase_not_configured when FIREBASE_PROJECT_ID is empty", async () => {
    const h = await harness("");
    const res = await request(h.app).post("/api/v1/auth/google").send({ id_token: firebaseToken() });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("firebase_not_configured");
    expect(res.body.error.message).toContain("Firebase sign in is not configured");
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(await listTrustIds(h.db)).toHaveLength(0);
  });

  it("Google ID tokens still sign in when Firebase is configured", async () => {
    const h = await harness();
    const res = await request(h.app).post("/api/v1/auth/google").send({ id_token: "tok-alice" });
    expect(res.status).toBe(200);
    expect(res.body.trust.google_sub).toBe("g-alice");
  });

  it("a bad Firebase signature is 401 and creates nothing", async () => {
    const h = await harness();
    const token = firebaseToken();
    const parts = token.split(".");
    const bad = `${parts[0]}.${parts[1]}.${parts[2]!.slice(0, -4)}AAAA`;
    const res = await request(h.app).post("/api/v1/auth/google").send({ id_token: bad });
    expect(res.status).toBe(401);
    expect(await listTrustIds(h.db)).toHaveLength(0);
  });
});

describe("Firebase sign in: POST /auth/google-web and /join", () => {
  it("POST /auth/google-web signs in with a Firebase token and redirects to next", async () => {
    const h = await harness();
    const res = await request(h.app)
      .post("/auth/google-web")
      .type("form")
      .send({ credential: firebaseToken(), next: "/board" });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/board");
    const trustId = trustCookieFrom(res, h.config.sessionSecret);
    expect(trustId).toBeTruthy();
    expect((await findTrustByGoogleSub(h.db, "firebase-alice"))?.id).toBe(trustId);
  });

  it("POST /auth/google-web shows a clear message for a Firebase token when Firebase is not configured", async () => {
    const h = await harness("");
    const res = await request(h.app).post("/auth/google-web").type("form").send({ credential: firebaseToken() });
    expect(res.status).toBe(503);
    expect(res.text).toContain("Firebase sign in is not configured");
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("/join still renders the Google button and handle form when FIREBASE_PROJECT_ID is set", async () => {
    const h = await harness();
    const res = await request(h.app).get("/join");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Continue with Google");
    expect(res.text).toContain("accounts.google.com/gsi/client");
    expect(res.text).toContain('action="/join"');
  });
});
