import type { Db } from "../db/db.js";
import type { TrustId } from "../core/types.js";
import { createTrustId, findTrustByGoogleSub, findTrustByHandle } from "../db/repo/trustIds.js";
import { isValidHandle } from "../core/ids.js";

export const GOOGLE_TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo";

export type GoogleAuthErrorCode =
  | "invalid_token"
  | "google_unavailable"
  | "malformed_response"
  | "missing_sub"
  | "email_not_verified"
  | "token_expired"
  | "bad_audience";

export class GoogleAuthError extends Error {
  constructor(
    public readonly code: GoogleAuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "GoogleAuthError";
  }

  /** HTTP status for this error: 502 when Google could not be reached, else 401. */
  get status(): number {
    return this.code === "google_unavailable" ? 502 : 401;
  }
}

export interface GoogleIdentity {
  sub: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

export interface VerifyGoogleOptions {
  /** When set, the token's aud must equal it. */
  clientId?: string;
  /** Injected in tests so nothing hits the network. */
  fetchImpl?: typeof fetch;
  /** Current time in ms, for the exp check. Defaults to Date.now(). */
  nowMs?: number;
}

/**
 * Verifies a Google ID token with the tokeninfo endpoint. The token itself is
 * never logged or put in an error message.
 */
export async function verifyGoogleIdToken(idToken: string, options: VerifyGoogleOptions = {}): Promise<GoogleIdentity> {
  if (typeof idToken !== "string" || idToken.trim() === "") {
    throw new GoogleAuthError("invalid_token", "The Google token is missing.");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${GOOGLE_TOKENINFO_URL}?id_token=${encodeURIComponent(idToken.trim())}`;

  let response: Response;
  try {
    response = await fetchImpl(url, { method: "GET", headers: { accept: "application/json" } });
  } catch {
    throw new GoogleAuthError("google_unavailable", "Google could not be reached. Try again.");
  }
  if (response.status >= 500) {
    throw new GoogleAuthError("google_unavailable", "Google could not be reached. Try again.");
  }
  if (!response.ok) {
    throw new GoogleAuthError("invalid_token", "Google did not accept that sign in.");
  }

  let data: Record<string, unknown>;
  try {
    const parsed = (await response.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    data = parsed as Record<string, unknown>;
  } catch {
    throw new GoogleAuthError("malformed_response", "Google sent an answer that could not be read.");
  }

  const sub = typeof data.sub === "string" ? data.sub.trim() : "";
  if (!sub) {
    throw new GoogleAuthError("missing_sub", "The Google token has no account id.");
  }
  const emailVerified = data.email_verified === true || data.email_verified === "true";
  if (!emailVerified) {
    throw new GoogleAuthError("email_not_verified", "That Google account has no verified email.");
  }
  const exp = Number(data.exp);
  const nowMs = options.nowMs ?? Date.now();
  if (!Number.isFinite(exp) || exp * 1000 <= nowMs) {
    throw new GoogleAuthError("token_expired", "That Google sign in has expired. Try again.");
  }
  if (options.clientId && data.aud !== options.clientId) {
    throw new GoogleAuthError("bad_audience", "That Google token was made for a different app.");
  }

  return {
    sub,
    email: typeof data.email === "string" ? data.email : null,
    emailVerified,
    name: typeof data.name === "string" ? data.name : null,
  };
}

/** Handle base from an email local part: lowercase letters, numbers, underscore, 3 to 20 chars. */
export function handleBaseFromEmail(email: string | null): string {
  const local = (email ?? "").split("@")[0] ?? "";
  let base = local.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 20);
  if (base.length < 3) base = `${base}user`.slice(0, 20);
  return base;
}

function withSuffix(base: string, suffix: number): string {
  const tail = String(suffix);
  return `${base.slice(0, 20 - tail.length)}${tail}`;
}

async function freeHandle(db: Db, base: string): Promise<string> {
  if (isValidHandle(base) && !(await findTrustByHandle(db, base))) return base;
  for (let n = 2; n < 100; n += 1) {
    const candidate = withSuffix(base, n);
    if (!(await findTrustByHandle(db, candidate))) return candidate;
  }
  for (let i = 0; i < 20; i += 1) {
    const candidate = withSuffix(base, 1000 + Math.floor(Math.random() * 9000));
    if (!(await findTrustByHandle(db, candidate))) return candidate;
  }
  throw new Error("Could not find a free handle.");
}

/**
 * Returns the Trust ID linked to this google_sub, creating a person Trust ID
 * when there is none. Only google_sub and the handle are stored.
 */
export async function signInWithGoogle(
  db: Db,
  identity: Pick<GoogleIdentity, "sub" | "email">,
  now: string,
): Promise<{ trust: TrustId; created: boolean }> {
  const existing = await findTrustByGoogleSub(db, identity.sub);
  if (existing) return { trust: existing, created: false };

  const base = handleBaseFromEmail(identity.email);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const handle = await freeHandle(db, base);
    try {
      const trust = await createTrustId(db, { kind: "person", handle, googleSub: identity.sub, now });
      return { trust, created: true };
    } catch (error) {
      if (!/unique|duplicate/i.test((error as Error).message ?? "")) throw error;
      // A parallel sign in may have linked the same sub, or taken the handle.
      const raced = await findTrustByGoogleSub(db, identity.sub);
      if (raced) return { trust: raced, created: false };
    }
  }
  throw new Error("Could not create a Trust ID for that Google account.");
}
