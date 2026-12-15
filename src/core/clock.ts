/** All time goes through a Clock so tests can fake it. */
export interface Clock {
  now(): Date;
}

export const realClock: Clock = {
  now: () => new Date(),
};

export interface FakeClock extends Clock {
  set(iso: string | Date): void;
  advanceMs(ms: number): void;
}

export function fakeClock(start: string | Date = "2026-12-15T12:00:00Z"): FakeClock {
  let current = new Date(start);
  return {
    now: () => new Date(current.getTime()),
    set(iso: string | Date) {
      current = new Date(iso);
    },
    advanceMs(ms: number) {
      current = new Date(current.getTime() + ms);
    },
  };
}

/** ISO 8601 in UTC, whole seconds. */
export function iso(date: Date): string {
  return new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString().replace(".000Z", "Z");
}

export function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

export function minutesBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / 60_000);
}
