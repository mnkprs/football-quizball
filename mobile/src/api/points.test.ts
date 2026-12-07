import { ApiError } from '../lib/api';
import { api } from '../lib/supabase';
import { earningsWords, findRunEarnings, getLedger, insufficientPoints, runEarnings, type LedgerEntry } from './points';

jest.mock('../lib/supabase', () => ({ api: jest.fn() }));
const mockApi = api as jest.Mock;

const since = Date.parse('2026-12-06T10:00:00Z');
const entry = (reason: string, delta: number, created_at: string, ref_id: string | null = null): LedgerEntry => ({
  id: 1,
  delta,
  balance_after: 0,
  reason,
  ref_id,
  created_at,
});

test('reads the ledger', async () => {
  mockApi.mockResolvedValueOnce({ balance: 5, entries: [] });
  await expect(getLedger(1)).resolves.toEqual({ balance: 5, entries: [] });
  expect(mockApi).toHaveBeenCalledWith('/api/points/ledger?limit=1');
});

test("picks this run's drip by run id and today's reward by time", () => {
  const entries = [
    entry('quiz_drip', 10, '2026-12-06T10:05:00.123456+00:00', 'run2'),
    entry('quiz_drip', 5, '2026-12-06T10:00:01+00:00', 'run1'), // the previous run's drip, written late
    entry('power_recharge', -40, '2026-12-06T10:03:00+00:00'),
    entry('streak_claim', 10, '2026-12-06T10:05:00.5+00:00'),
  ];
  expect(runEarnings({ balance: 125, entries }, since, 'run2')).toEqual({ drip: 10, streak: 10, balance: 125, doubled: true });
  expect(runEarnings({ balance: 125, entries }, since)).toEqual({ drip: 0, streak: 10, balance: 125, doubled: false });
});

test("a Pro player's bonus rows count with the reward they belong to, so the total matches the balance change", () => {
  const entries = [
    entry('pro_bonus', 3, '2026-12-06T10:05:00Z', 'run2'),
    entry('quiz_drip', 5, '2026-12-06T10:05:00Z', 'run2'),
    entry('pro_bonus', 10, '2026-12-06T10:04:00Z', 'ad-tx'), // a rewarded ad's bonus, not this run's
    entry('pro_bonus', 5, '2026-12-06T10:01:00Z'),
    entry('streak_claim', 10, '2026-12-06T10:01:00Z'),
  ];
  const earned = runEarnings({ balance: 143, entries }, since, 'run2');
  expect(earned).toEqual({ drip: 8, streak: 15, balance: 143, doubled: false });
  expect(earningsWords(earned!).label).toBe(
    'Stepover Points. Earned 23: 15 for your first play today, 8 for finishing the run. Balance 143, was 120',
  );
  const doubled = [entry('pro_bonus', 5, '2026-12-06T10:05:00Z', 'run2'), entry('quiz_drip', 10, '2026-12-06T10:05:00Z', 'run2')];
  expect(runEarnings({ balance: 135, entries: doubled }, since, 'run2')).toEqual({ drip: 15, streak: 0, balance: 135, doubled: true });
});

test('nothing earned is null; a reward from an earlier run today does not count', () => {
  const entries = [entry('streak_claim', 10, '2026-12-06T09:59:59.999999+00:00'), entry('streak_save', -30, '2026-12-06T10:01:00Z')];
  expect(runEarnings({ balance: 80, entries }, since, 'run2')).toBeNull();
});

test('keeps reading until the drip lands, then gives up after a few tries', async () => {
  jest.useFakeTimers();
  const empty = { balance: 100, entries: [] };
  const paid = { balance: 115, entries: [entry('quiz_drip', 5, '2026-12-06T10:05:00Z', 'run2'), entry('streak_claim', 10, '2026-12-06T10:05:00Z')] };

  mockApi.mockReset().mockResolvedValueOnce(empty).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(paid);
  const found = findRunEarnings(since, 'run2');
  await jest.advanceTimersByTimeAsync(5000);
  await expect(found).resolves.toEqual({ drip: 5, streak: 10, balance: 115, doubled: false });
  expect(mockApi).toHaveBeenCalledTimes(3);

  mockApi.mockReset().mockResolvedValue(empty);
  const none = findRunEarnings(since, 'run3');
  await jest.advanceTimersByTimeAsync(5000);
  await expect(none).resolves.toBeNull();
  expect(mockApi).toHaveBeenCalledTimes(4);
  jest.useRealTimers();
});

test('reads the shortfall from an insufficient_points 409', () => {
  const short = new ApiError(409, 'insufficient_points', 'x', { error: 'insufficient_points', available: 12, required: 40 });
  expect(insufficientPoints(short)).toEqual({ error: 'insufficient_points', available: 12, required: 40 });
  expect(insufficientPoints(new ApiError(409, 'insufficient_points', 'x', { error: 'insufficient_points' }))).toBeNull();
  expect(insufficientPoints(new ApiError(409, 'no_charges', 'x'))).toBeNull();
  expect(insufficientPoints(new Error('x'))).toBeNull();
});

test('the result row names each reward, two lines when the run earned both', () => {
  expect(earningsWords({ drip: 5, streak: 0, balance: 125, doubled: false }).note).toBe('Earned for finishing the run');
  expect(earningsWords({ drip: 10, streak: 0, balance: 130, doubled: true }).note).toBe('Finishing the run, doubled by 2×');
  expect(earningsWords({ drip: 0, streak: 10, balance: 130, doubled: false }).note).toBe('Earned for your first play today');
  expect(earningsWords({ drip: 5, streak: 10, balance: 135, doubled: false })).toEqual({
    note: 'First play today +10\nFinishing the run +5',
    label: 'Stepover Points. Earned 15: 10 for your first play today, 5 for finishing the run. Balance 135, was 120',
  });
  expect(earningsWords({ drip: 10, streak: 10, balance: 140, doubled: true }).note).toBe('First play today +10\nFinishing the run, 2× +10');
  expect(earningsWords({ drip: 5, streak: 1000, balance: 2805, doubled: false }).label).toBe(
    'Stepover Points. Earned 1,005: 1,000 for your first play today, 5 for finishing the run. Balance 2,805, was 1,800',
  );
});
