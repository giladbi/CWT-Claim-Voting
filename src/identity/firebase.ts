import { createPublicKey, verify as cryptoVerify, type JsonWebKey } from "node:crypto";

/** Google's public keys for Firebase Authentication ID tokens. */
export const FIREBASE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

export const FIREBASE_ISSUER_PREFIX = "https://securetoken.google.com/";

const JWKS_TTL_MS = 60 * 60 * 1000;
const MAX_SUB_LENGTH = 128;

export type FirebaseAuthErrorCode =
  | "invalid_token"
  | "bad_audience"
  | "token_expired"
  | "missing_sub"
  | "email_not_verified"
  | "malformed_response"
  | "network"
  | "firebase_not_configured";

export class FirebaseAuthError extends Error {
  constructor(
    public readonly code: FirebaseAuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "FirebaseAuthError";
  }

  /** HTTP status: 503 when the server has no Firebase project id, 502 when keys could not be fetched, else 401. */
  get status(): number {
    if (this.code === "firebase_not_configured") return 503;
    if (this.code === "network") return 502;
    return 401;
  }
}

export interface FirebaseIdentity {
  sub: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

export interface VerifyFirebaseOptions {
  /** Firebase project id. The token's iss and aud must match it. */
  projectId: string;
  /** Injected in tests so nothing hits the network. */
  fetchImpl?: typeof fetch;
  /** Current time, for the exp, iat and JWKS cache checks. Defaults to new Date(). */
  now?: Date;
}

interface JwksCache {
  keys: Map<string, JsonWebKey>;
  fetchedAt: number;
}

let jwksCache: JwksCache | null = null;

/** Clears the in-memory key cache. Tests call this between cases. */
export function clearFirebaseJwksCache(): void {
  jwksCache = null;
}

function decodeJsonPart(part: string): Record<string, unknown> | null {
  if (!part) return null;
  try {
    const parsed = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * True when the token is a JWT whose payload iss names a Firebase project.
 * The signature is not checked here; this only picks the verifier.
 */
export function isFirebaseIdToken(token: string): boolean {
  if (typeof token !== "string") return false;
  const parts = token.trim().split(".");
  if (parts.length !== 3 || !parts[1]) return false;
  const payload = decodeJsonPart(parts[1]);
  return typeof payload?.iss === "string" && payload.iss.startsWith(FIREBASE_ISSUER_PREFIX);
}

async function getJwks(options: VerifyFirebaseOptions, nowMs: number): Promise<Map<string, JsonWebKey>> {
  if (jwksCache && nowMs >= jwksCache.fetchedAt && nowMs - jwksCache.fetchedAt < JWKS_TTL_MS) {
    return jwksCache.keys;
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(FIREBASE_JWKS_URL, { method: "GET", headers: { accept: "application/json" } });
  } catch {
    throw new FirebaseAuthError("network", "Firebase sign in could not be checked right now. Try again.");
  }
  if (!response.ok) {
    throw new FirebaseAuthError("network", "Firebase sign in could not be checked right now. Try again.");
  }

  let body: unknown;
  try {
    body = (await response.json()) as unknown;
  } catch {
    throw new FirebaseAuthError("malformed_response", "Firebase sent keys that could not be read.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new FirebaseAuthError("malformed_response", "Firebase sent keys that could not be read.");
  }
  const rawKeys = (body as Record<string, unknown>).keys;
  if (!Array.isArray(rawKeys)) {
    throw new FirebaseAuthError("malformed_response", "Firebase sent keys that could not be read.");
  }
  const keys = new Map<string, JsonWebKey>();
  for (const raw of rawKeys) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const kid = (raw as Record<string, unknown>).kid;
    if (typeof kid === "string" && kid) keys.set(kid, raw as JsonWebKey);
  }
  if (keys.size === 0) {
    throw new FirebaseAuthError("malformed_response", "Firebase sent no usable keys.");
  }
  jwksCache = { keys, fetchedAt: nowMs };
  return keys;
}

/**
 * Verifies a Firebase Authentication ID token (RS256 JWT) against Google's
 * public keys. The token itself is never logged or put in an error message.
 */
export async function verifyFirebaseIdToken(
  idToken: string,
  options: VerifyFirebaseOptions,
): Promise<FirebaseIdentity> {
  if (typeof idToken !== "string" || idToken.trim() === "") {
    throw new FirebaseAuthError("invalid_token", "The Firebase token is missing.");
  }
  const token = idToken.trim();
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new FirebaseAuthError("invalid_token", "That Firebase token could not be read.");
  }
  const headerPart = parts[0] ?? "";
  const payloadPart = parts[1] ?? "";
  const signaturePart = parts[2] ?? "";
  if (!headerPart || !payloadPart || !signaturePart) {
    throw new FirebaseAuthError("invalid_token", "That Firebase token could not be read.");
  }

  const header = decodeJsonPart(headerPart);
  const payload = decodeJsonPart(payloadPart);
  if (!header || !payload) {
    throw new FirebaseAuthError("invalid_token", "That Firebase token could not be read.");
  }
  if (header.alg !== "RS256") {
    throw new FirebaseAuthError("invalid_token", "That Firebase token uses an unsupported algorithm.");
  }
  const kid = typeof header.kid === "string" ? header.kid : "";
  if (!kid) {
    throw new FirebaseAuthError("invalid_token", "That Firebase token has no key id.");
  }

  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const keys = await getJwks(options, nowMs);
  const jwk = keys.get(kid);
  if (!jwk) {
    throw new FirebaseAuthError("invalid_token", "That Firebase token was signed with an unknown key.");
  }

  let signatureOk = false;
  try {
    const publicKey = createPublicKey({ key: jwk, format: "jwk" });
    signatureOk = cryptoVerify(
      "RSA-SHA256",
      Buffer.from(`${headerPart}.${payloadPart}`),
      publicKey,
      Buffer.from(signaturePart, "base64url"),
    );
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) {
    throw new FirebaseAuthError("invalid_token", "That Firebase token is not valid.");
  }

  if (payload.iss !== `${FIREBASE_ISSUER_PREFIX}${options.projectId}`) {
    throw new FirebaseAuthError("invalid_token", "That Firebase token was made for a different project.");
  }
  if (payload.aud !== options.projectId) {
    throw new FirebaseAuthError("bad_audience", "That Firebase token was made for a different app.");
  }
  const exp = typeof payload.exp === "number" ? payload.exp : Number.NaN;
  if (!Number.isFinite(exp) || exp * 1000 <= nowMs) {
    throw new FirebaseAuthError("token_expired", "That Firebase sign in has expired. Try again.");
  }
  const iat = typeof payload.iat === "number" ? payload.iat : Number.NaN;
  if (!Number.isFinite(iat) || iat * 1000 > nowMs) {
    throw new FirebaseAuthError("invalid_token", "That Firebase token has an invalid issue time.");
  }

  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!sub || sub.length > MAX_SUB_LENGTH) {
    throw new FirebaseAuthError("missing_sub", "The Firebase token has no account id.");
  }
  const email = typeof payload.email === "string" && payload.email !== "" ? payload.email : null;
  const emailVerified = payload.email_verified === true;
  if (email !== null && !emailVerified) {
    throw new FirebaseAuthError("email_not_verified", "That account has no verified email.");
  }
  const name = typeof payload.name === "string" && payload.name !== "" ? payload.name : null;

  return { sub, email, emailVerified, name };
}
