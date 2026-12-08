import { api } from '../lib/supabase';

/** One player on this week's Board. `place` is the row's position (the server sends none). */
export type BoardRow = {
  id: string;
  /** Never null in practice (profiles.username is NOT NULL), but the server types it nullable. */
  username: string | null;
  score: number;
  /** Solo runs this week. */
  sessions: number;
  best_session: number;
  place: number;
};

/** `resetsAt`: ISO time of the next Monday 00:00 UTC, when a new week starts empty. */
export type Board = { rows: BoardRow[]; resetsAt: string };

/**
 * GET /api/solo/score/me. All zero and `rank` null when the player has no run this week. `rank` is also sent for a
 * player who has not joined the Board, where it is someone else's place: read it through `yourPlace` only.
 */
export type MyScore = { week_score: number; sessions: number; best_session: number; rank: number | null };

type LeaderboardReply = {
  soloWeekly?: Omit<BoardRow, 'place'>[];
  soloWeeklyResetsAt: string;
  failedBoards?: string[];
};

/**
 * This week's Solo Score Board, at most 10 rows in order. Throws when the server could not read it: the server
 * then sends an empty list, which must never be shown as an empty Board.
 */
export async function getBoard(): Promise<Board> {
  // A fresh URL each time: the healthy reply says max-age=60, and iOS's URL cache would otherwise answer a reload
  // with the list from before the player's own run. The server ignores the query.
  const r = await api<LeaderboardReply>(`/api/leaderboard?at=${Date.now()}`);
  if (!Array.isArray(r.soloWeekly) || r.failedBoards?.includes('soloWeekly')) throw new Error('The Board did not load');
  return {
    rows: r.soloWeekly.map(({ id, username, score, sessions, best_session }, i) => ({
      id,
      username,
      score,
      sessions,
      best_session,
      place: i + 1,
    })),
    resetsAt: r.soloWeeklyResetsAt,
  };
}

export function getMyScore(): Promise<MyScore> {
  return api('/api/solo/score/me');
}
