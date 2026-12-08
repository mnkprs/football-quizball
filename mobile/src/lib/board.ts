import type { BoardRow, MyScore } from '../api/board';
import { ApiError } from './api';
import { num } from './format';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The line under the Board's title. Under a minute left reads as "soon": "Resets in 0m" would be odd. */
export function resetWords(resetsAt: string, now: number): string {
  const ms = Date.parse(resetsAt) - now;
  if (!(ms >= MINUTE_MS)) return 'Resets soon';
  const d = Math.floor(ms / DAY_MS);
  const h = Math.floor((ms % DAY_MS) / HOUR_MS);
  const m = Math.floor((ms % HOUR_MS) / MINUTE_MS);
  if (d > 0) return `Resets in ${d}d ${h}h`;
  if (h > 0) return `Resets in ${h}h ${m}m`;
  return `Resets in ${m}m`;
}

/** The next Monday 00:00 UTC after `now` (ISO): the server's `soloWeeklyResetsAt`, known before any read. */
export function nextReset(now: number): string {
  const d = new Date(now);
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - sinceMonday + 7)).toISOString();
}

/** "1st", "2nd", "3rd", "11th", "22nd": places in VoiceOver labels. */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

/** The "Your place" block (KEEP-SPEC 2). */
export type YourPlace =
  /** Something is still loading. */
  | { kind: 'unknown' }
  /** Joined and on the Board: "#{place}" with the Score. `place` null: the server could not count it this time. */
  | { kind: 'placed'; place: number | null; score: number }
  /** Joined, no Solo run this week. */
  | { kind: 'noRun' }
  /** Not joined, has a Score: the Score, never a place. */
  | { kind: 'join'; score: number }
  /** Not joined, no Score. */
  | { kind: 'noScore' };

/**
 * `null` inputs are not loaded yet. A player who has not joined never gets a place: the server's `rank` for them is
 * where they would stand, a number someone on the Board holds. A run with a Score of 0 still counts as a Score.
 */
export function yourPlace(p: {
  joined: boolean | null;
  mine: MyScore | null;
  rows: BoardRow[] | null;
  userId: string | null;
}): YourPlace {
  if (p.joined === null) return { kind: 'unknown' };
  const row = p.userId === null ? undefined : p.rows?.find((r) => r.id === p.userId);
  if (p.joined) {
    // The player's own read is fresh; the Board is up to a minute old on the server (and can still be last week's
    // just after Monday 00:00 UTC). Its row only stands in while the own read loads, or for a place not counted.
    if (p.mine) {
      return p.mine.sessions > 0 ? { kind: 'placed', place: p.mine.rank ?? row?.place ?? null, score: p.mine.week_score } : { kind: 'noRun' };
    }
    return row ? { kind: 'placed', place: row.place, score: row.score } : { kind: 'unknown' };
  }
  if (!p.mine) return { kind: 'unknown' };
  return p.mine.sessions > 0 ? { kind: 'join', score: p.mine.week_score } : { kind: 'noScore' };
}

/** A row's second line: "3 runs · best 120". */
export const runsWords = (sessions: number, best: number) => `${sessions} ${sessions === 1 ? 'run' : 'runs'} · best ${num(best)}`;

/** The name field's hint, and its error when the name does not fit. */
export const NAME_HINT = '3 to 20 letters, numbers or underscores';

/** null when the trimmed name fits the server's rule (3 to 20 letters, numbers or underscores); else the hint. */
export const nameProblem = (text: string): string | null => (/^[A-Za-z0-9_]{3,20}$/.test(text.trim()) ? null : NAME_HINT);

export type NameError = { kind: 'taken' | 'refused' | 'tooMany' | 'failed'; words: string };

/** Sorts a failed joinBoard or rename. */
export function nameError(e: unknown): NameError {
  if (e instanceof ApiError) {
    if (e.status === 409) return { kind: 'taken', words: 'That name is taken. Try another.' };
    if (e.status === 429) return { kind: 'tooMany', words: 'Too many tries. Try again in an hour.' };
    // Every 400 about the name says "username" (reserved, refused, length, characters); a bio or country 400 does not.
    if (e.status === 400 && /username/i.test(e.message)) return { kind: 'refused', words: 'Choose a different name.' };
  }
  return { kind: 'failed', words: 'That did not go through. Try again.' };
}
