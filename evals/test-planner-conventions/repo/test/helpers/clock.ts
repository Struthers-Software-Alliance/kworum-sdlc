import type { Clock } from "../../src/clock.js";

/** A clock the test moves by hand: fakeClock("2026-01-01T09:00:00Z"), then clock.advance(hours). */
export function fakeClock(start: string): Clock & { advance(hours: number): void } {
  let t = Date.parse(start);
  return { now: () => t, advance: (hours) => { t += hours * 3_600_000; } };
}
