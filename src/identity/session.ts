import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import type { Db } from "../db/db.js";
import { findTrustByApiKeyHash, findTrustById } from "../db/repo/trustIds.js";
import type { TrustId } from "../core/types.js";

export const COOKIE_NAME = "cwt_tid";

export function signTrustId(trustId: string, secret: string): string {
  const mac = createHmac("sha256", secret).update(trustId).digest("base64url");
  return `${trustId}.${mac}`;
}

export function verifyTrustCookie(value: string | undefined, secret: string): string | null {
  if (!value) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const trustId = value.slice(0, dot);
  const mac = value.slice(dot + 1);
  const expected = createHmac("sha256", secret).update(trustId).digest("base64url");
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return trustId;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

export function setTrustCookie(res: Response, trustId: string, secret: string, secure: boolean): void {
  const value = encodeURIComponent(signTrustId(trustId, secret));
  const parts = [`${COOKIE_NAME}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=31536000"];
  if (secure) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

/** Signs the visitor out: the cookie is replaced by an expired, empty one with the same flags. */
export function clearTrustCookie(res: Response, secure: boolean): void {
  const parts = [`${COOKIE_NAME}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0", "Expires=Thu, 01 Jan 1970 00:00:00 GMT"];
  if (secure) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

export function sha256HexOfKey(key: string): string {
  return createHmac("sha256", "api-key").update(key).digest("hex");
}

export function newApiKey(): string {
  return `cwt_${randomBytes(24).toString("base64url")}`;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      trust: TrustId | null;
      apiKeyUsed?: boolean;
    }
  }
}

/**
 * Attaches the acting Trust ID from the cookie or an agent API key.
 * Nothing is required here; routes that need an identity check req.trust.
 */
export function identityMiddleware(db: Db, secret: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    void (async () => {
      try {
        req.trust = null;
        const auth = req.get("authorization");
        if (auth && auth.toLowerCase().startsWith("bearer ")) {
          const key = auth.slice(7).trim();
          const trust = key ? await findTrustByApiKeyHash(db, sha256HexOfKey(key)) : null;
          if (trust) {
            req.trust = trust;
            req.apiKeyUsed = true;
            next();
            return;
          }
          // A bad key is a hard stop for API clients, so routes can answer 401.
          req.trust = null;
          req.apiKeyUsed = true;
          next();
          return;
        }
        const cookies = parseCookies(req.headers.cookie);
        const trustId = verifyTrustCookie(cookies[COOKIE_NAME], secret);
        req.trust = trustId ? await findTrustById(db, trustId) : null;
        next();
      } catch (error) {
        next(error);
      }
    })();
  };
}
