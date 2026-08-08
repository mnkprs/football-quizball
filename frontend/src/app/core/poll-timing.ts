/**
 * Poll-cadence jitter (scaling plan W2-B, 2026-08-06).
 *
 * Every polling loop in the app schedules its next tick through this helper.
 * A fixed setInterval synchronizes clients: a launch spike where thousands of
 * users queue at once produces aligned request waves (~5,000 req/s projected
 * at 10k concurrent on the 2s matchmaking poll alone). Uniform ±20% jitter on
 * EVERY tick de-correlates the fleet, flattening those waves into a steady
 * average without changing the perceived responsiveness of any single client.
 */

/** Default jitter spread — ±20% around the base. */
export const POLL_JITTER_SPREAD = 0.2;

/**
 * Returns `baseMs` jittered uniformly into [base·(1−spread), base·(1+spread)],
 * rounded to whole ms. Call once per tick (self-scheduling setTimeout), never
 * once per loop — per-loop jitter would just phase-shift the herd.
 */
export function jitteredDelay(baseMs: number, spread = POLL_JITTER_SPREAD): number {
  return Math.round(baseMs * (1 + (Math.random() * 2 - 1) * spread));
}
