/** Logo Quiz accuracy as a whole percent; null when no crest was answered (the screen shows a dash). */
export function logoAccuracy(named: number, answered: number): number | null {
  if (!(answered > 0)) return null;
  // Capped: some old players' counters were backfilled and could read above 100%.
  return Math.min(100, Math.round((named / answered) * 100));
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * "Playing since December 2026" from a created_at (profiles or the auth user, both sent in UTC); null when it does
 * not start with a year and month. Read from the text, not Date: Postgres sends microseconds, which not every engine parses.
 */
export function playingSince(date: string): string | null {
  const m = /^(\d{4})-(\d{2})/.exec(date);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `Playing since ${month} ${m[1]}` : null;
}
