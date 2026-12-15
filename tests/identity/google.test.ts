/** verifyGoogleIdToken against a fake tokeninfo fetch. */

import { describe, expect, it } from "vitest";
import { GoogleAuthError, handleBaseFromEmail, verifyGoogleIdToken } from "../../src/identity/google.js";

const NOW_MS = Date.parse("2026-12-15T12:00:00Z");
const CLIENT_ID = "client-123.apps.googleusercontent.com";

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sub: "1234567890",
    email: "alice@example.com",
    email_verified: "true",
    name: "Alice",
    aud: CLIENT_ID,
    exp: String(Math.floor(NOW_MS / 1000) + 3600),
    ...overrides,
  };
}

function fakeFetch(body: unknown, status = 200, raw?: string): { fetchImpl: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return new Response(raw ?? JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, urls };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(GoogleAuthError);
    return (error as GoogleAuthError).code;
  }
  throw new Error("expected a GoogleAuthError");
}

describe("verifyGoogleIdToken", () => {
  it("accepts a valid token and calls tokeninfo with it", async () => {
    const { fetchImpl, urls } = fakeFetch(payload());
    const identity = await verifyGoogleIdToken("tok-abc", { clientId: CLIENT_ID, fetchImpl, nowMs: NOW_MS });
    expect(identity).toEqual({ sub: "1234567890", email: "alice@example.com", emailVerified: true, name: "Alice" });
    expect(urls).toEqual(["https://oauth2.googleapis.com/tokeninfo?id_token=tok-abc"]);
  });

  it("accepts a boolean email_verified and skips aud when no client id is set", async () => {
    const { fetchImpl } = fakeFetch(payload({ email_verified: true, aud: "someone-else" }));
    const identity = await verifyGoogleIdToken("tok", { fetchImpl, nowMs: NOW_MS });
    expect(identity.sub).toBe("1234567890");
  });

  it("rejects a token for a different client id", async () => {
    const { fetchImpl } = fakeFetch(payload({ aud: "other-client" }));
    expect(await codeOf(verifyGoogleIdToken("tok", { clientId: CLIENT_ID, fetchImpl, nowMs: NOW_MS }))).toBe(
      "bad_audience",
    );
  });

  it("rejects an unverified email", async () => {
    const { fetchImpl } = fakeFetch(payload({ email_verified: "false" }));
    expect(await codeOf(verifyGoogleIdToken("tok", { clientId: CLIENT_ID, fetchImpl, nowMs: NOW_MS }))).toBe(
      "email_not_verified",
    );
  });

  it("rejects an expired token", async () => {
    const { fetchImpl } = fakeFetch(payload({ exp: String(Math.floor(NOW_MS / 1000) - 1) }));
    expect(await codeOf(verifyGoogleIdToken("tok", { clientId: CLIENT_ID, fetchImpl, nowMs: NOW_MS }))).toBe(
      "token_expired",
    );
  });

  it("rejects a missing sub", async () => {
    const body = payload();
    delete body.sub;
    const { fetchImpl } = fakeFetch(body);
    expect(await codeOf(verifyGoogleIdToken("tok", { clientId: CLIENT_ID, fetchImpl, nowMs: NOW_MS }))).toBe(
      "missing_sub",
    );
  });

  it("rejects malformed JSON", async () => {
    const { fetchImpl } = fakeFetch(null, 200, "{not json");
    expect(await codeOf(verifyGoogleIdToken("tok", { clientId: CLIENT_ID, fetchImpl, nowMs: NOW_MS }))).toBe(
      "malformed_response",
    );
  });

  it("rejects a token Google refuses (400 from tokeninfo)", async () => {
    const { fetchImpl } = fakeFetch({ error: "invalid_token" }, 400);
    expect(await codeOf(verifyGoogleIdToken("tok", { clientId: CLIENT_ID, fetchImpl, nowMs: NOW_MS }))).toBe(
      "invalid_token",
    );
  });

  it("reports google_unavailable when fetch throws, without the token in the message", async () => {
    const fetchImpl = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    try {
      await verifyGoogleIdToken("secret-token-value", { fetchImpl, nowMs: NOW_MS });
      throw new Error("expected a failure");
    } catch (error) {
      expect((error as GoogleAuthError).code).toBe("google_unavailable");
      expect((error as Error).message).not.toContain("secret-token-value");
    }
  });
});

describe("handleBaseFromEmail", () => {
  it("lowercases, strips other characters and keeps 3 to 20 chars", () => {
    expect(handleBaseFromEmail("Alice.Smith+x@example.com")).toBe("alicesmithx");
    expect(handleBaseFromEmail("a@example.com")).toBe("auser");
    expect(handleBaseFromEmail("averyveryverylongemailname@example.com")).toBe("averyveryverylongema");
    expect(handleBaseFromEmail(null)).toBe("user");
  });
});
