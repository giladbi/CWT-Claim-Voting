/**
 * Daily usage counters kept in the database, so a cap holds across restarts,
 * across several app processes, and across many IP addresses.
 *
 * One row per budget name and UTC day in `usage_counters`.
 */

import type { Db } from "../db/db.js";
import { utcDay } from "../core/clock.js";

/** Makes sure today's row exists, at 0. Does nothing when it is already there. */
export const ENSURE_ROW_SQL =
  "INSERT INTO usage_counters (name, day, n) VALUES (?, ?, 0) ON CONFLICT (name, day) DO NOTHING";

/** Counts one use with no cap. */
export const TAKE_UNCAPPED_SQL = "UPDATE usage_counters SET n = n + 1 WHERE name = ? AND day = ?";

/**
 * Counts one use only while the count is under the cap (third parameter).
 * One plain UPDATE: the database checks and adds in one step under a row lock,
 * and no changed row means the cap is reached.
 */
export const TAKE_CAPPED_SQL = "UPDATE usage_counters SET n = n + 1 WHERE name = ? AND day = ? AND n < ?";

/** How much of a budget was used on the given UTC day. */
export async function readDailyCount(db: Db, name: string, now: Date): Promise<number> {
  const row = await db.get<{ n: number }>(
    "SELECT n FROM usage_counters WHERE name = ? AND day = ?",
    name,
    utcDay(now),
  );
  return Number(row?.n ?? 0);
}

/**
 * Takes one unit of a daily budget. Returns true when the unit was taken and
 * false when the cap is already reached. The check and the increment are one
 * statement, so two requests at the same moment cannot both take the last unit.
 * A cap of 0 or less means no cap: the use is counted and always allowed.
 */
export async function takeDailyUnit(db: Db, name: string, cap: number, now: Date): Promise<boolean> {
  const day = utcDay(now);
  await db.run(ENSURE_ROW_SQL, name, day);
  if (!(cap > 0)) {
    await db.run(TAKE_UNCAPPED_SQL, name, day);
    return true;
  }
  const result = await db.run(TAKE_CAPPED_SQL, name, day, cap);
  return result.changes > 0;
}
