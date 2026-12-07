import type { SignInResult, SwitchResult } from '@/lib/sign-in';

import { guestStreak, offline, runSignIn, type SignInSteps } from './sign-in-block';

// Only the flow is tested here: the native parts are stood in for.
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'View' }, css: { keyframes: () => ({}) } }));
jest.mock('@/lib/supabase',() => ({ api: jest.fn(), supabase: { auth: {} } }));
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

const steps = (signIn: SignInResult, switched: SwitchResult = { kind: 'switched' }, answer = true) => {
  const s = {
    signIn: jest.fn(async () => signIn),
    switchAccount: jest.fn(async () => switched),
    holdings: jest.fn(async () => ({ points: 120, score: 0, streak: 0, freezes: 0 })),
    ask: jest.fn(async () => answer),
  };
  return s satisfies SignInSteps;
};
const conflict = { kind: 'conflict', provider: 'apple', token: 't1' } as const;

test('linked and cancelled show nothing; failed shows the line', async () => {
  expect(await runSignIn('apple', null, steps({ kind: 'linked' }))).toEqual({ failed: false, retry: null });
  expect(await runSignIn('apple', null, steps({ kind: 'cancelled' }))).toEqual({ failed: false, retry: null });
  expect(await runSignIn('google', null, steps({ kind: 'failed' }))).toEqual({ failed: true, retry: null });
});

test('a conflict asks with what stays behind, then switches with the same token', async () => {
  const s = steps(conflict);
  expect(await runSignIn('apple', null, s)).toEqual({ failed: false, retry: null });
  expect(s.ask).toHaveBeenCalledWith(
    'Switch to it? What you earned as a Guest on this phone stays behind: 120 Stepover Points.',
  );
  expect(s.switchAccount).toHaveBeenCalledWith('apple', 't1');
});

test('a Guest with nothing switches without asking', async () => {
  const s = steps(conflict);
  s.holdings.mockResolvedValue({ points: 0, score: 0, streak: 0, freezes: 0 });
  await runSignIn('apple', null, s);
  expect(s.ask).not.toHaveBeenCalled();
  expect(s.switchAccount).toHaveBeenCalledWith('apple', 't1');
});

test('Stay as Guest shows nothing and does not switch', async () => {
  const s = steps(conflict, undefined, false);
  expect(await runSignIn('apple', null, s)).toEqual({ failed: false, retry: null });
  expect(s.switchAccount).not.toHaveBeenCalled();
});

test('a failed switch keeps a good token for the next tap on that button, and drops a refused one', async () => {
  const kept = await runSignIn('apple', null, steps(conflict, { kind: 'failed', tokenRefused: false }));
  expect(kept).toEqual({ failed: true, retry: { provider: 'apple', token: 't1' } });
  expect(await runSignIn('apple', null, steps(conflict, { kind: 'failed', tokenRefused: true }))).toEqual({
    failed: true,
    retry: null,
  });

  // Try again on Apple: the same token goes straight to the switch, no new dialog and no second question.
  const again = steps(conflict);
  expect(await runSignIn('apple', kept.retry, again)).toEqual({ failed: false, retry: null });
  expect(again.signIn).not.toHaveBeenCalled();
  expect(again.ask).not.toHaveBeenCalled();
  expect(again.switchAccount).toHaveBeenCalledWith('apple', 't1');

  // Google instead starts over.
  const other = steps({ kind: 'linked' });
  expect(await runSignIn('google', kept.retry, other)).toEqual({ failed: false, retry: null });
  expect(other.signIn).toHaveBeenCalledWith('google');
  expect(other.switchAccount).not.toHaveBeenCalled();
});

test('only a known lost connection disables sign-in; an unknown state counts as connected', () => {
  expect(offline({ isConnected: false })).toBe(true);
  expect(offline({ isConnected: true })).toBe(false);
  expect(offline({})).toBe(false);
});

test('a Daily Streak that hangs on a Streak Freeze is unknown while the Streak Freezes are', () => {
  const p = { current_daily_streak: 6, last_active_date: '2026-12-05' } as Parameters<typeof guestStreak>[0];
  expect(guestStreak(p, null, '2026-12-07')).toBeNull();
  expect(guestStreak(p, 1, '2026-12-07')).toBe(6);
  expect(guestStreak(p, 0, '2026-12-07')).toBe(0);
  // Played yesterday: no Streak Freeze needed, so the count is known without them.
  expect(guestStreak(p, null, '2026-12-06')).toBe(6);
});
