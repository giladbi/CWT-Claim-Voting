/**
 * Site-wide daily cap on AI claim checks (CHECKS_PER_DAY_TOTAL).
 *
 * The per IP limits in rateLimit.ts live in memory and are per address, so
 * many addresses, or a restart, get round them. This cap is one counter for the
 * whole site per UTC day, kept in the database table `usage_counters`.
 *
 * Two parts:
 * 1. `siteCapPeek`: a fast check before the API route runs, so a request over
 *    the cap is refused before any source is fetched.
 * 2. `withSiteDailyCap`: wraps the checker, so the counter is taken right before
 *    each AI call. This covers the web form and the API alike, and the take is
 *    one atomic statement, so the cap cannot be passed by requests at the same time.
 */

import type { Request, Response, NextFunction } from "express";
import type { Db } from "../db/db.js";
import type { Clock } from "../core/clock.js";
import type { Checker } from "../core/types.js";
import { IntakeError } from "../claims/intake.js";
import { readDailyCount, takeDailyUnit } from "./dailyCounter.js";

export const AI_CHECKS_COUNTER = "ai_checks";

export function siteCapMessage(cap: number): string {
  return `This site has reached its limit of ${cap} AI claim checks for today. Try again after midnight UTC.`;
}

/** Wraps a checker so every AI check takes one unit of the site-wide daily cap first. */
export function withSiteDailyCap(inner: Checker, db: Db, clock: Clock, cap: number): Checker {
  if (!(cap > 0)) return inner;
  return {
    id: inner.id,
    async check(input) {
      const taken = await takeDailyUnit(db, AI_CHECKS_COUNTER, cap, clock.now());
      if (!taken) throw new IntakeError(429, "site_daily_limit", siteCapMessage(cap), { limit: cap });
      return inner.check(input);
    },
  };
}

/** Refuses with 429 when the site-wide cap is already used up for today. */
export function siteCapPeek(db: Db, clock: Clock, cap: number) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    if (!(cap > 0)) {
      next();
      return;
    }
    readDailyCount(db, AI_CHECKS_COUNTER, clock.now())
      .then((used) => {
        if (used >= cap) {
          res.status(429).json({ error: { code: "site_daily_limit", message: siteCapMessage(cap), limit: cap } });
          return;
        }
        next();
      })
      .catch(next);
  };
}
