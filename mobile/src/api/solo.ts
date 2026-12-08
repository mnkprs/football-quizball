import { api } from '../lib/supabase';

/** Normal mode only rolls these three. */
export type SoloDifficulty = 'EASY' | 'MEDIUM' | 'HARD';

/** POST /api/solo/session with mode 'normal'. */
export type SoloRun = {
  session_id: string;
  user_elo: number;
  mode: 'normal';
  /** A 2x Power bought in an earlier run is still armed. */
  double_armed?: boolean;
};

/** GET /api/solo/session/:id/next in normal mode. */
export type SoloQuestion = {
  question_id: string;
  question_text: string;
  category: string;
  difficulty: SoloDifficulty;
  points: number;
  /** Seconds; the server grades a late answer as a timeout. */
  time_limit: number;
  questions_answered: number;
  current_elo: number;
  /** The 4 shuffled options; submit one of them verbatim. */
  options: string[];
  /** Score so far this run. */
  session_score: number;
  image_url?: string;
  career_path?: { club: string; from: string; to: string; is_loan?: boolean }[];
  match_meta?: { competition: string; date: string; home_team: string; away_team: string };
};

export type XpAward = {
  xp_gained: number;
  total_xp: number;
  level: number;
  leveled_up: boolean;
  streak_bonus?: number;
};

/** POST /api/solo/session/:id/answer. */
export type SoloAnswerResult = {
  correct: boolean;
  timed_out: boolean;
  /** Empty when `rejected_too_fast` or `already_answered`. */
  correct_answer: string;
  explanation: string;
  /** Normal mode never moves ELO. */
  elo_before: number;
  elo_after: number;
  elo_change: number;
  questions_answered: number;
  correct_answers: number;
  /** Applied Score delta (floored at 0, so may be smaller than -2). */
  score_change?: number;
  session_score?: number;
  /** Bonus included in score_change: +3 at 5 in a row, +5 at 10. */
  score_streak_bonus?: number;
  double_fired?: boolean;
  xp?: XpAward;
  /** Too soon after the question was served: nothing was graded, resubmit. */
  rejected_too_fast?: boolean;
  /** This question was already graded: ignore. */
  already_answered?: boolean;
};

/** POST /api/solo/session/:id/end. */
export type SoloRunEndResult = {
  questions_answered: number;
  correct_answers: number;
  elo_start: number;
  elo_end: number;
  elo_delta: number;
  newly_unlocked: { id: string; name: string; description: string; icon: string; category: string }[];
  mode: 'normal';
  session_score: number;
  /** This week's Score; absent if the weekly commit failed. */
  week_score?: number;
};

/** Mode must be sent: the server defaults a missing mode to hardcore. */
export function startSoloRun(): Promise<SoloRun> {
  return api('/api/solo/session', { body: { mode: 'normal' } });
}

export function getSoloQuestion(sessionId: string): Promise<SoloQuestion> {
  return api(`/api/solo/session/${encodeURIComponent(sessionId)}/next`, { deadline: false });
}

/** `answer` is one of the options verbatim, or 'TIMEOUT'. */
export function submitSoloAnswer(sessionId: string, questionId: string, answer: string): Promise<SoloAnswerResult> {
  return api(`/api/solo/session/${encodeURIComponent(sessionId)}/answer`, {
    body: { question_id: questionId, answer },
  });
}

/**
 * Commits the Score to the weekly ladder and deletes the run: a repeat after it finished gets a 404,
 * and two concurrent calls both count the games played, so call it once.
 */
export function endSoloRun(sessionId: string): Promise<SoloRunEndResult> {
  return api(`/api/solo/session/${encodeURIComponent(sessionId)}/end`, { method: 'POST' });
}
