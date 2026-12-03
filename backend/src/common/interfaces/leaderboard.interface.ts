export interface SoloLeaderboardEntry {
  id: string;
  username: string;
  elo: number;
  games_played: number;
  questions_answered: number;
  correct_answers: number;
}

export interface SoloLeaderboardEntryWithRank extends SoloLeaderboardEntry {
  rank: number;
}

/** Current-ISO-week solo-normal Score ladder row (solo_weekly_scores). */
export interface SoloWeeklyLeaderboardEntry {
  id: string;
  username: string | null;
  country_code: string | null;
  score: number;
  sessions: number;
  best_session: number;
}

export interface SoloWeeklyLeaderboardEntryWithRank
  extends SoloWeeklyLeaderboardEntry {
  rank: number;
}

export interface DuelLeaderboardEntry {
  user_id: string;
  username: string;
  wins: number;
  losses: number;
  games_played: number;
}

export interface DuelLeaderboardEntryWithRank extends DuelLeaderboardEntry {
  rank: number;
}

export interface MayhemLeaderboardEntry {
  user_id: string;
  username: string;
  current_elo: number;
  max_elo: number;
  games_played: number;
}
