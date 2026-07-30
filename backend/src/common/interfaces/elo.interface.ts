export type EloMode = 'solo' | 'logo_quiz' | 'logo_quiz_hardcore' | 'duel_forfeit';

export interface EloHistoryEntry {
  user_id: string;
  elo_before: number;
  elo_after: number;
  elo_change: number;
  question_difficulty: string;
  correct: boolean;
  timed_out: boolean;
  mode: EloMode;
  created_at?: string;
  question_id?: string | null;
  /** Powers applied on this answer (Monetization v2 Phase 4); null = none. */
  power_used?: string[] | null;
}

export interface CommitSoloAnswerParams {
  user_id: string;
  elo_before: number;
  elo_after: number;
  elo_change: number;
  difficulty: string;
  correct: boolean;
  timed_out: boolean;
  question_id?: string | null;
  mode?: 'solo' | 'logo_quiz' | 'logo_quiz_hardcore';
  /** Powers applied on this answer (recorded on the elo_history row). */
  power_used?: string[] | null;
}
