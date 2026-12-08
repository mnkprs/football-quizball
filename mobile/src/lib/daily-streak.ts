export const DAY_MS = 86_400_000;

/**
 * The Daily Streak to show. The server only recounts it on the next play, so after missed days the profile
 * still holds the old number. Alive when the last play was today or yesterday (UTC), or two days ago with a
 * Streak Freeze held, which the server spends on the next play. `today` is utcDate(). `freezes` null (unknown)
 * keeps the stored number rather than calling the streak broken.
 */
export function liveDailyStreak(
  profile: { current_daily_streak: number; last_active_date: string | null },
  today: string,
  freezes: number | null,
): number {
  if (!profile.last_active_date) return 0;
  const daysAgo = (Date.parse(today) - Date.parse(profile.last_active_date)) / DAY_MS;
  return daysAgo <= 1 || (daysAgo === 2 && freezes !== 0) ? profile.current_daily_streak : 0;
}

/**
 * DESIGN.md 5.30: the notice under Home's Daily Streak plate. The server (updateDailyStreak) spends a Streak
 * Freeze only on the first play after exactly one missed day: it finds last_active_date two days ago, stores
 * yesterday in last_freeze_used_on, then sets last_active_date to today. Two or more missed days reset the
 * streak and spend nothing. 'play': yesterday was missed and a Streak Freeze is held to cover it.
 * 'used': one covered yesterday, on today's play. Unknown counts and dates give no notice.
 */
export function streakNotice(
  profile: { current_daily_streak: number; last_active_date: string | null },
  today: string,
  freezes: number | null,
  freezeUsedOn: string | null,
): 'play' | 'used' | null {
  if (!profile.last_active_date || profile.current_daily_streak <= 0) return null;
  const daysAgo = (Date.parse(today) - Date.parse(profile.last_active_date)) / DAY_MS;
  if (daysAgo === 2 && freezes !== null && freezes > 0) return 'play';
  if (daysAgo === 0 && freezeUsedOn && Date.parse(today) - Date.parse(freezeUsedOn) === DAY_MS) return 'used';
  return null;
}
