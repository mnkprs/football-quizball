import { ApiError } from '../lib/api';
import { num } from '../lib/format';
import { api } from '../lib/supabase';

/** One points_ledger row. `delta` is signed; `ref_id` is the run id on a quiz_drip row. */
export type LedgerEntry = {
  id: number;
  delta: number;
  balance_after: number;
  reason: string;
  ref_id: string | null;
  created_at: string;
};

/** GET /api/points/ledger: the balance and the newest entries first. A failed history read comes back as []. */
export type Ledger = { balance: number; entries: LedgerEntry[] };

/** `limit` is clamped to 1-200 by the server. */
export function getLedger(limit: number): Promise<Ledger> {
  return api(`/api/points/ledger?limit=${limit}`);
}

/** The 409 a spend answers when the balance is short (Power recharge, Streak Freeze). */
export type InsufficientPoints = { error: 'insufficient_points'; available: number; required: number };

/** The 409 body when a spend failed for lack of Stepover Points and the server said how many; otherwise null. */
export function insufficientPoints(e: unknown): InsufficientPoints | null {
  if (!(e instanceof ApiError) || e.code !== 'insufficient_points') return null;
  const body = e.body as Partial<InsufficientPoints> | null;
  return typeof body?.available === 'number' && typeof body.required === 'number'
    ? { error: 'insufficient_points', available: body.available, required: body.required }
    : null;
}

/**
 * What one run paid: `drip` for finishing it, `streak` for the first play of the day (each with its Pro bonus row,
 * so they add up to the balance change), the balance after, and whether 2x doubled the drip.
 */
export type RunEarnings = { drip: number; streak: number; balance: number; doubled: boolean };

// Postgres sends microseconds, which not every JS engine parses; milliseconds are enough here.
const time = (iso: string) => Date.parse(iso.replace(/(\.\d{3})\d+/, '$1'));

/** QUIZ_DRIP_POINTS in the backend: finishing a run pays 5, or 10 when 2x doubled it (a Pro bonus is its own row). */
export const DRIP_POINTS = 5;

/**
 * The run's credits in a ledger read, or null when there are none. The drip is matched on the run id
 * (a late drip from the previous run can land after this one started); the daily reward has no run id,
 * so it counts when it was written after `since` (ms, when the run started). A Pro player's `pro_bonus`
 * row carries its base row's ref_id: the run id for the drip, none for the daily reward (an ad's has its transaction id).
 */
export function runEarnings({ balance, entries }: Ledger, since: number, runId?: string): RunEarnings | null {
  const paid = entries.filter((e) => e.delta > 0);
  const sum = (match: (e: LedgerEntry) => boolean) => paid.filter(match).reduce((total, e) => total + e.delta, 0);
  const ofRun = (e: LedgerEntry) => runId !== undefined && e.ref_id === runId;
  const ofToday = (e: LedgerEntry) => e.ref_id === null && time(e.created_at) >= since;
  const drip = sum((e) => ofRun(e) && (e.reason === 'quiz_drip' || e.reason === 'pro_bonus'));
  const streak = sum((e) => ofToday(e) && (e.reason === 'streak_claim' || e.reason === 'pro_bonus'));
  const doubled = paid.some((e) => ofRun(e) && e.reason === 'quiz_drip' && e.delta > DRIP_POINTS);
  return drip || streak ? { drip, streak, balance, doubled } : null;
}

/**
 * The result screen's Stepover Points row (DESIGN.md 5.20): its note, two lines joined by "\n" when the run
 * earned both rewards, and the row's accessibility label.
 */
export function earningsWords({ drip, streak, balance, doubled }: RunEarnings): { note: string; label: string } {
  const total = drip + streak;
  const note =
    drip && streak
      ? `First play today +${num(streak)}\nFinishing the run${doubled ? ', 2×' : ''} +${num(drip)}`
      : drip
        ? doubled
          ? 'Finishing the run, doubled by 2×'
          : 'Earned for finishing the run'
        : 'Earned for your first play today';
  const parts = [
    streak ? `${num(streak)} for your first play today` : '',
    drip ? `${num(drip)} for finishing the run${doubled ? ', doubled by 2x' : ''}` : '',
  ].filter(Boolean);
  return { note, label: `Stepover Points. Earned ${num(total)}: ${parts.join(', ')}. Balance ${num(balance)}, was ${num(balance - total)}` };
}

const ATTEMPTS = 4;
const GAP_MS = 1000;

/**
 * Finds what a run earned. The server writes these after it has replied, so this reads the ledger a few
 * times, a second apart, then gives up with null. Pass `runId` for Solo (session_id) and Logo Quiz (the run
 * id); Daily has no finishing drip. Solo and Logo Quiz write the daily reward before their end reply, so a
 * read that has the drip has everything; without a drip it keeps looking until the last attempt.
 */
export async function findRunEarnings(since: number, runId?: string): Promise<RunEarnings | null> {
  let found: RunEarnings | null = null;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, GAP_MS));
    found = await getLedger(20).then((ledger) => runEarnings(ledger, since, runId), () => found);
    if (found && (found.drip > 0 || (!runId && found.streak > 0))) break;
  }
  return found;
}
