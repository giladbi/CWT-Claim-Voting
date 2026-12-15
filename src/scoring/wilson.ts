/**
 * Wilson score interval (PRD 7.4). Display only: floats are allowed here,
 * nothing from this module is stored or used for money-like arithmetic.
 */

export const WILSON_Z = 1.96;

/**
 * Lower and upper bounds of the Wilson score interval for `successes` out of
 * `total` (z = 1.96, 95 percent). Returns null when there is no sample.
 * Bounds are clamped to [0, 1].
 */
export function wilson(
  successes: number,
  total: number,
): { low: number; high: number } | null {
  if (total <= 0) return null;
  const n = total;
  const p = successes / n;
  const z2 = WILSON_Z * WILSON_Z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (WILSON_Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return {
    low: Math.max(0, center - half),
    high: Math.min(1, center + half),
  };
}
