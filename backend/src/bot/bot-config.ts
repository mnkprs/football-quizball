// backend/src/bot/bot-config.ts

/** Parse an env var as integer with a default fallback. */
function envInt(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const parsed = parseInt(raw, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

// ── Intervals (milliseconds) ────────────────────────────────────────────────

/** Matchmaker polling interval. */
export const BOT_MATCHMAKER_INTERVAL_MS = envInt('BOT_MATCHMAKER_INTERVAL_SEC', 5) * 1000;

/** Online game runner polling interval. */
export const BOT_ONLINE_RUNNER_INTERVAL_MS = envInt('BOT_ONLINE_RUNNER_INTERVAL_SEC', 30) * 1000;

/** Stale BR room cleanup interval (fixed 60s). */
export const BOT_STALE_CLEANUP_INTERVAL_MS = 60_000;

// ── Cross-process lock TTLs ─────────────────────────────────────────────────
// @Interval fires in every cluster worker (and every replica once we scale
// out), so each bot loop takes a Redis token lock per tick. TTLs sit at 2×
// the interval (adversarial-sweep fix, PR #374 finding 7): the old ~80%
// lease EXPIRED BEFORE the cycle it protected whenever a tick ran long
// (several queries + sequential per-game mutations), letting a second worker
// overlap the still-running holder — the exact overfill/duplicate-room
// hazard the lock exists to prevent, and the BR paths downstream are not
// CAS-safe. The trade: a crashed holder now wedges the schedule for at most
// one extra tick (release is token-fenced, so slow holders still can't
// delete a successor's lease).

function lockTtlFor(intervalMs: number): number {
  return Math.max(4, Math.ceil((intervalMs / 1000) * 2));
}

export const BOT_MATCHMAKER_LOCK_TTL_SEC = lockTtlFor(BOT_MATCHMAKER_INTERVAL_MS);
export const BOT_ONLINE_RUNNER_LOCK_TTL_SEC = lockTtlFor(BOT_ONLINE_RUNNER_INTERVAL_MS);
export const BOT_STALE_CLEANUP_LOCK_TTL_SEC = lockTtlFor(BOT_STALE_CLEANUP_INTERVAL_MS);

// ── Timeouts ────────────────────────────────────────────────────────────────

/** Seconds a game must be waiting before a bot is injected. */
export const QUEUE_TIMEOUT_SECONDS = envInt('BOT_QUEUE_TIMEOUT_SEC', 30);

// ── Battle Royale ───────────────────────────────────────────────────────────

/** Minimum bots to fill into a BR room. */
export const BR_BOT_MIN = envInt('BOT_BR_MIN_BOTS', 3);

/** Maximum bots to fill into a BR room. */
export const BR_BOT_MAX = envInt('BOT_BR_MAX_BOTS', 7);

/** Minimum number of public waiting BR rooms the matchmaker will maintain. */
export const BR_MIN_WAITING_ROOMS = envInt('BOT_BR_MIN_WAITING_ROOMS', 2);

/** Number of seed bots when creating a new bot-hosted room. */
export const BR_SEED_BOT_COUNT = 3;

/** Minutes a BR room can stay in 'waiting' before being deleted as stale. */
export const STALE_BR_ROOM_MINUTES = envInt('BOT_STALE_ROOM_MINUTES', 10);

// ── Online Game Runner ──────────────────────────────────────────────────────

/** Minimum seconds a bot waits before taking its online game turn. */
export const BOT_TURN_MIN_WAIT_SECONDS = 45;
