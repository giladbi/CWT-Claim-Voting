import type { Request, Response, NextFunction } from "express";
import rateLimit from "express-rate-limit";
import { DEFAULT_RATE_LIMITS, type RateLimitSettings } from "../config.js";

export interface GuardOptions {
  /** Trust proxy setting for the host (1 behind a reverse proxy). */
  trustProxy?: number | boolean;
}

/**
 * Per IP and per agent key limits. The numbers come from the config (env vars),
 * and the defaults are the original fixed values. These counters live in
 * memory, so a restart resets them; the site-wide daily cap on AI checks is
 * kept in the database instead (see siteCap.ts).
 */
export function rateLimiters(limits: RateLimitSettings = DEFAULT_RATE_LIMITS) {
  const claimChecks = rateLimit({
    windowMs: 24 * 60 * 60 * 1000,
    limit: limits.checksPerDayPerIp,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: (req: Request) => Boolean(req.apiKeyUsed),
    message: { error: { code: "rate_limited", message: "Too many claim checks today. Try again tomorrow." } },
  });
  const claimChecksAgent = rateLimit({
    windowMs: 24 * 60 * 60 * 1000,
    limit: limits.checksPerDayPerAgentKey,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: (req: Request) => !req.apiKeyUsed,
    keyGenerator: (req: Request) => `key:${req.trust?.id ?? "unknown"}`,
    message: { error: { code: "rate_limited", message: "Too many claim checks today." } },
  });
  const votes = rateLimit({
    windowMs: 60 * 1000,
    limit: limits.votesPerMinutePerIp,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: (req: Request) => Boolean(req.apiKeyUsed),
    message: { error: { code: "rate_limited", message: "Too many positions in a minute. Slow down." } },
  });
  const votesAgent = rateLimit({
    windowMs: 24 * 60 * 60 * 1000,
    limit: limits.votesPerDayPerAgentKey,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: (req: Request) => !req.apiKeyUsed,
    keyGenerator: (req: Request) => `key:${req.trust?.id ?? "unknown"}`,
    message: { error: { code: "rate_limited", message: "Too many positions today." } },
  });
  const joins = rateLimit({
    windowMs: 24 * 60 * 60 * 1000,
    limit: limits.joinsPerDayPerIp,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: { code: "rate_limited", message: "Too many new handles from this address today." } },
  });
  const adminLogin = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: "Too many login attempts. Wait 15 minutes.",
  });
  // Google sign in is used by returning people too, so it gets its own budget
  // instead of sharing the per day new handle limit.
  const googleAuth = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: limits.signInPer15MinPerIp,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: { code: "rate_limited", message: "Too many sign in attempts. Wait 15 minutes." } },
  });
  return { claimChecks, claimChecksAgent, votes, votesAgent, joins, adminLogin, googleAuth };
}

/** The hidden trap field must be empty; a filled one drops the request quietly. */
export function trapFieldGuard(field = "website") {
  return (req: Request, res: Response, next: NextFunction): void => {
    const body = req.body as Record<string, unknown> | undefined;
    const value = body && typeof body === "object" ? body[field] : undefined;
    if (typeof value === "string" && value.trim() !== "") {
      res.status(200).json({ ok: true });
      return;
    }
    next();
  };
}
