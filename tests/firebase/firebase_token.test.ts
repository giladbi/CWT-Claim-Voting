/** verifyFirebaseIdToken against locally generated RSA keys and a fake JWKS fetch. */

import { beforeEach, describe, expect, it } from "vitest";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import {
  FIREBASE_JWKS_URL,
  FirebaseAuthError,
  clearFirebaseJwksCache,
  isFirebaseIdToken,
  verifyFirebaseIdToken,
} from "../../src/identity/firebase.js";

const PROJECT_ID = "cw-trust-test";
const NOW = new Date("2026-12-15T12:00:00Z");
const NOW_S = Math.floor(NOW.getTime() / 1000);

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const { privateKey: otherPrivateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

const PUBLIC_JWK = { ...publicKey.export({ format: "jwk" }), kid: "kid-1", alg: "RS256", use: "sig" };

function claims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: "firebase-uid-1",
    iat: NOW_S - 60,
    exp: NOW_S + 3600,
    email: "alice@example.com",
    email_verified: true,
    name: "Alice",
    ...overrides,
  };
}

function b64(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signToken(
  payload: Record<string, unknown>,
  options: { header?: Record<string, unknown>; key?: typeof privateKey } = {},
): string {
  const header = { alg: "RS256", kid: "kid-1", typ: "JWT", ...(options.header ?? {}) };
  const unsigned = `${b64(header)}.${b64(payload)}`;
  const signature = cryptoSign("RSA-SHA256", Buffer.from(unsigned), options.key ?? privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
}

function jwksFetch(body: unknown = { keys: [PUBLIC_JWK] }, status = 200): { fetchImpl: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, urls };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FirebaseAuthError);
    return (error as FirebaseAuthError).code;
  }
  throw new Error("expected a FirebaseAuthError");
}

beforeEach(() => {
  clearFirebaseJwksCache();
});

describe("verifyFirebaseIdToken", () => {
  it("accepts a valid token and fetches the JWKS once", async () => {
    const { fetchImpl, urls } = jwksFetch();
    const token = signToken(claims());
    const first = await verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW });
    expect(first).toEqual({ sub: "firebase-uid-1", email: "alice@example.com", emailVerified: true, name: "Alice" });
    const second = await verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW });
    expect(second.sub).toBe("firebase-uid-1");
    expect(urls).toEqual([FIREBASE_JWKS_URL]);
  });

  it("accepts a token with no email and no name", async () => {
    const { fetchImpl } = jwksFetch();
    const payload = claims();
    delete payload.email;
    delete payload.email_verified;
    delete payload.name;
    const identity = await verifyFirebaseIdToken(signToken(payload), { projectId: PROJECT_ID, fetchImpl, now: NOW });
    expect(identity).toEqual({ sub: "firebase-uid-1", email: null, emailVerified: false, name: null });
  });

  it("rejects a token from another project (wrong iss)", async () => {
    const { fetchImpl } = jwksFetch();
    const token = signToken(claims({ iss: "https://securetoken.google.com/other-project" }));
    expect(await codeOf(verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW }))).toBe(
      "invalid_token",
    );
  });

  it("rejects a token for another audience (wrong aud)", async () => {
    const { fetchImpl } = jwksFetch();
    const token = signToken(claims({ aud: "other-project" }));
    expect(await codeOf(verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW }))).toBe(
      "bad_audience",
    );
  });

  it("rejects an expired token", async () => {
    const { fetchImpl } = jwksFetch();
    const token = signToken(claims({ exp: NOW_S - 1 }));
    expect(await codeOf(verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW }))).toBe(
      "token_expired",
    );
  });

  it("rejects a token issued in the future", async () => {
    const { fetchImpl } = jwksFetch();
    const token = signToken(claims({ iat: NOW_S + 60 }));
    expect(await codeOf(verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW }))).toBe(
      "invalid_token",
    );
  });

  it("rejects a missing sub", async () => {
    const { fetchImpl } = jwksFetch();
    const payload = claims();
    delete payload.sub;
    const token = signToken(payload);
    expect(await codeOf(verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW }))).toBe(
      "missing_sub",
    );
  });

  it("rejects a sub longer than 128 characters", async () => {
    const { fetchImpl } = jwksFetch();
    const token = signToken(claims({ sub: "a".repeat(129) }));
    expect(await codeOf(verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW }))).toBe(
      "missing_sub",
    );
  });

  it("rejects an unverified email", async () => {
    const { fetchImpl } = jwksFetch();
    const token = signToken(claims({ email_verified: false }));
    expect(await codeOf(verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW }))).toBe(
      "email_not_verified",
    );
  });

  it("rejects a bad signature", async () => {
    const { fetchImpl } = jwksFetch();
    const token = signToken(claims(), { key: otherPrivateKey });
    expect(await codeOf(verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW }))).toBe(
      "invalid_token",
    );
  });

  it("rejects a tampered payload", async () => {
    const { fetchImpl } = jwksFetch();
    const token = signToken(claims());
    const parts = token.split(".");
    const tampered = `${parts[0]}.${b64(claims({ sub: "someone-else" }))}.${parts[2]}`;
    expect(await codeOf(verifyFirebaseIdToken(tampered, { projectId: PROJECT_ID, fetchImpl, now: NOW }))).toBe(
      "invalid_token",
    );
  });

  it("rejects an unknown kid", async () => {
    const { fetchImpl } = jwksFetch();
    const token = signToken(claims(), { header: { kid: "kid-unknown" } });
    expect(await codeOf(verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW }))).toBe(
      "invalid_token",
    );
  });

  it("rejects a non RS256 algorithm", async () => {
    const { fetchImpl } = jwksFetch();
    const token = signToken(claims(), { header: { alg: "HS256" } });
    expect(await codeOf(verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW }))).toBe(
      "invalid_token",
    );
  });

  it("rejects malformed tokens", async () => {
    const { fetchImpl } = jwksFetch();
    for (const token of ["", "not-a-jwt", "a.b", "a.b.c", "!!!.@@@.###"]) {
      expect(await codeOf(verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW }))).toBe(
        "invalid_token",
      );
    }
  });

  it("reports malformed_response for bad JWKS JSON", async () => {
    const fetchImpl = (async () => new Response("{not json", { status: 200 })) as typeof fetch;
    const token = signToken(claims());
    expect(await codeOf(verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW }))).toBe(
      "malformed_response",
    );
  });

  it("reports network when the JWKS fetch fails, without the token in the message", async () => {
    const fetchImpl = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    const token = signToken(claims());
    try {
      await verifyFirebaseIdToken(token, { projectId: PROJECT_ID, fetchImpl, now: NOW });
      throw new Error("expected a failure");
    } catch (error) {
      expect((error as FirebaseAuthError).code).toBe("network");
      expect((error as Error).message).not.toContain(token);
    }
  });
});

describe("isFirebaseIdToken", () => {
  it("spots a Firebase issuer and ignores other strings", () => {
    expect(isFirebaseIdToken(signToken(claims()))).toBe(true);
    expect(isFirebaseIdToken("tok-abc")).toBe(false);
    expect(isFirebaseIdToken("")).toBe(false);
    expect(isFirebaseIdToken(`${b64({ alg: "RS256" })}.${b64({ iss: "https://accounts.google.com" })}.sig`)).toBe(false);
  });
});
