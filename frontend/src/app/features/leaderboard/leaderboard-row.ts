/**
 * Normalized row shape for the leaderboard list.
 *
 * Backend returns different entry shapes per board (ELO boards, the weekly
 * solo-normal Score ladder, and W/L duel boards). This module collapses them
 * into a single render-ready row so the templates can stay dumb.
 */

import type { EloTierId } from '../../core/elo-tier';
import { getEloTier } from '../../core/elo-tier';
import type {
  LeaderboardEntry,
  SoloWeeklyLeaderboardEntry,
  LogoQuizLeaderboardEntry,
  LogoQuizHardcoreLeaderboardEntry,
  DuelLeaderboardEntry,
} from '../../core/leaderboard-api.service';

export type LeaderboardSource = 'solo' | 'soloWeekly' | 'logoQuiz' | 'logoQuizHardcore' | 'duel';

export interface LeaderboardRow {
  /** Profile id — used for routerLink to /profile/:id */
  id: string;
  rank: number;
  username: string;
  /** Numeric primary stat (elo, weekly pts, win %) — used for tier math. */
  score: number;
  /** Formatted primary stat for display ("1,240", "71%"). */
  scoreDisplay: string;
  /** Label under the score (e.g. "ELO", "PTS", "Win %"). */
  scoreLabel: string;
  /** Secondary stat line shown under the name. */
  meta: string;
  /** Tier id for avatar ring + row accent. Undefined means "no tier shown". */
  tier?: EloTierId;
  /** True when this row represents the currently logged-in user. */
  isMe: boolean;
}

const pct = (num: number, den: number): number => (den ? Math.round((num / den) * 100) : 0);
const fmt = (n: number): string => n.toLocaleString('en-US');

function baseRow(
  id: string,
  rank: number,
  username: string,
  currentUserId: string | null,
): Pick<LeaderboardRow, 'id' | 'rank' | 'username' | 'isMe'> {
  return { id, rank, username, isMe: currentUserId === id };
}

/** All-time trivia ELO — the post-split Solo Hardcore board. */
export function soloRow(e: LeaderboardEntry, rank: number, currentUserId: string | null): LeaderboardRow {
  return {
    ...baseRow(e.id, rank, e.username, currentUserId),
    score: e.elo,
    scoreDisplay: fmt(e.elo),
    scoreLabel: 'ELO',
    meta: `${e.questions_answered} questions · ${pct(e.correct_answers, e.questions_answered)}% accuracy`,
    tier: getEloTier(e.elo).tier,
  };
}

/** Current-week solo-normal Score ladder — resets every UTC Monday, no tier. */
export function soloWeeklyRow(e: SoloWeeklyLeaderboardEntry, rank: number, currentUserId: string | null): LeaderboardRow {
  return {
    ...baseRow(e.id, rank, e.username ?? '—', currentUserId),
    score: e.score,
    scoreDisplay: fmt(e.score),
    scoreLabel: 'PTS',
    meta: `${e.sessions} ${e.sessions === 1 ? 'game' : 'games'} this week · best ${fmt(e.best_session)}`,
    tier: undefined,
  };
}

export function logoQuizRow(e: LogoQuizLeaderboardEntry, rank: number, currentUserId: string | null): LeaderboardRow {
  return {
    ...baseRow(e.id, rank, e.username, currentUserId),
    score: e.logo_quiz_elo,
    scoreDisplay: fmt(e.logo_quiz_elo),
    scoreLabel: 'ELO',
    meta: `${e.logo_quiz_games_played} games played`,
    tier: getEloTier(e.logo_quiz_elo).tier,
  };
}

export function logoQuizHardcoreRow(e: LogoQuizHardcoreLeaderboardEntry, rank: number, currentUserId: string | null): LeaderboardRow {
  return {
    ...baseRow(e.id, rank, e.username, currentUserId),
    score: e.logo_quiz_hardcore_elo,
    scoreDisplay: fmt(e.logo_quiz_hardcore_elo),
    scoreLabel: 'ELO',
    meta: `${e.logo_quiz_hardcore_games_played} games played`,
    tier: getEloTier(e.logo_quiz_hardcore_elo).tier,
  };
}

/**
 * W/L duel boards (trivia duel + logo duel). Win % is both the displayed
 * score AND the server's ranking (win%-ladder, migration 20260810000000):
 * eligibility ≥ 3 games, ties broken by wins DESC → losses ASC → username.
 * Rows arrive in ladder order, so the index-based rank matches the RPC.
 */
export function duelRow(e: DuelLeaderboardEntry, rank: number, currentUserId: string | null): LeaderboardRow {
  const winRate = pct(e.wins, e.games_played);
  return {
    ...baseRow(e.user_id, rank, e.username, currentUserId),
    score: winRate,
    scoreDisplay: `${winRate}%`,
    scoreLabel: 'Win %',
    meta: `${e.wins}W · ${e.losses}L`,
    // Duel has no ELO — keep tier undefined so the row skips the ring + accent.
    tier: undefined,
  };
}

type WithRank<T> = T & { rank: number };

export const toRows = {
  solo: (entries: readonly LeaderboardEntry[], uid: string | null): LeaderboardRow[] =>
    entries.map((e, i) => soloRow(e, i + 1, uid)),
  soloWeekly: (entries: readonly SoloWeeklyLeaderboardEntry[], uid: string | null): LeaderboardRow[] =>
    entries.map((e, i) => soloWeeklyRow(e, i + 1, uid)),
  logoQuiz: (entries: readonly LogoQuizLeaderboardEntry[], uid: string | null): LeaderboardRow[] =>
    entries.map((e, i) => logoQuizRow(e, i + 1, uid)),
  logoQuizHardcore: (entries: readonly LogoQuizHardcoreLeaderboardEntry[], uid: string | null): LeaderboardRow[] =>
    entries.map((e, i) => logoQuizHardcoreRow(e, i + 1, uid)),
  duel: (entries: readonly DuelLeaderboardEntry[], uid: string | null): LeaderboardRow[] =>
    entries.map((e, i) => duelRow(e, i + 1, uid)),
};

export const meToRow = {
  solo: (e: WithRank<LeaderboardEntry> | null, uid: string | null): LeaderboardRow | null =>
    e ? soloRow(e, e.rank, uid) : null,
  soloWeekly: (e: WithRank<SoloWeeklyLeaderboardEntry> | null, uid: string | null): LeaderboardRow | null =>
    e ? soloWeeklyRow(e, e.rank, uid) : null,
  logoQuiz: (e: WithRank<LogoQuizLeaderboardEntry> | null, uid: string | null): LeaderboardRow | null =>
    e ? logoQuizRow(e, e.rank, uid) : null,
  logoQuizHardcore: (e: WithRank<LogoQuizHardcoreLeaderboardEntry> | null, uid: string | null): LeaderboardRow | null =>
    e ? logoQuizHardcoreRow(e, e.rank, uid) : null,
  // rank 0 = the backend's "unranked" sentinel (fewer than the win%-ladder's
  // minimum 3 games) — hide those users so they don't see "#0" in the me-bar.
  // The profile Ratings card uses a different code path that surfaces the
  // full record either way.
  duel: (e: WithRank<DuelLeaderboardEntry> | null, uid: string | null): LeaderboardRow | null =>
    e && e.rank > 0 ? duelRow(e, e.rank, uid) : null,
};
