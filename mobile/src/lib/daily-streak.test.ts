import { liveDailyStreak, streakNotice } from './daily-streak';

const played = (last_active_date: string | null) => ({ current_daily_streak: 7, last_active_date });

test('alive when the last play was today or yesterday', () => {
  expect(liveDailyStreak(played('2026-12-06'), '2026-12-06', 0)).toBe(7);
  expect(liveDailyStreak(played('2026-12-05'), '2026-12-06', 0)).toBe(7);
  expect(liveDailyStreak(played('2026-11-30'), '2026-12-01', 0)).toBe(7);
});

test('one missed day is covered only by a held Streak Freeze', () => {
  expect(liveDailyStreak(played('2026-12-04'), '2026-12-06', 1)).toBe(7);
  expect(liveDailyStreak(played('2026-12-04'), '2026-12-06', 0)).toBe(0);
  // Freezes not known yet: not shown as broken.
  expect(liveDailyStreak(played('2026-12-04'), '2026-12-06', null)).toBe(7);
  expect(liveDailyStreak(played('2026-12-03'), '2026-12-06', null)).toBe(0);
});

test('broken after two missed days, or never played', () => {
  expect(liveDailyStreak(played('2026-12-03'), '2026-12-06', 2)).toBe(0);
  expect(liveDailyStreak(played(null), '2026-12-06', 2)).toBe(0);
});

describe('streakNotice', () => {
  const today = '2026-12-06';

  test('play: yesterday missed, not played today, a Streak Freeze held', () => {
    expect(streakNotice(played('2026-12-04'), today, 1, null)).toBe('play');
    expect(streakNotice(played('2026-12-04'), today, 2, '2026-11-20')).toBe('play');
    expect(streakNotice(played('2026-11-30'), '2026-12-02', 1, null)).toBe('play');
  });

  test('no notice when the count is unknown or none is held', () => {
    expect(streakNotice(played('2026-12-04'), today, null, null)).toBeNull();
    expect(streakNotice(played('2026-12-04'), today, 0, null)).toBeNull();
  });

  test('no notice after two missed days: the server resets, even with two held', () => {
    expect(streakNotice(played('2026-12-03'), today, 2, null)).toBeNull();
    expect(streakNotice(played('2026-12-03'), today, 2, '2026-12-05')).toBeNull();
  });

  test('used: played today and the Streak Freeze covered yesterday, whatever is held now', () => {
    expect(streakNotice(played(today), today, 0, '2026-12-05')).toBe('used');
    expect(streakNotice(played(today), today, null, '2026-12-05')).toBe('used');
    expect(streakNotice(played('2026-12-01'), '2026-12-01', 1, '2026-11-30')).toBe('used');
  });

  test('no notice when played today without a Streak Freeze, or one was used on an older date', () => {
    expect(streakNotice(played(today), today, 1, null)).toBeNull();
    expect(streakNotice(played(today), today, 1, '2026-12-04')).toBeNull();
    expect(streakNotice(played(today), today, 1, '2026-11-01')).toBeNull();
  });

  test('gone the day after', () => {
    expect(streakNotice(played('2026-12-05'), today, 1, '2026-12-04')).toBeNull();
  });

  test('no notice with no play yet or no streak to keep', () => {
    expect(streakNotice(played(null), today, 2, null)).toBeNull();
    expect(streakNotice({ current_daily_streak: 0, last_active_date: '2026-12-04' }, today, 2, null)).toBeNull();
  });
});
