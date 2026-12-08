import { api } from '../lib/supabase';

/** Server difficulty label of a crest (question_pool.difficulty). */
export type CrestDifficulty = 'EASY' | 'MEDIUM' | 'HARD';

/** GET /api/logo-quiz/question. Carries nothing that reveals the club. */
export type LogoQuestion = {
  id: string;
  difficulty: CrestDifficulty;
  /** Obscured crest, an absolute URL. */
  image_url: string;
  question_elo?: number;
};

/** Offered on the answer that broke a Run Streak of 5 or more, once per run. */
export type StreakSaverOffer = {
  lost_streak: number;
  /** Stepover Points price. */
  cost: number;
  /** Real percentile, or null when too few players have a streak: never invent one. */
  beats_percent: number | null;
  /** When the parked streak expires (ISO, UTC); absent on an older server. */
  expires_at?: string;
};

/** POST /api/logo-quiz/answer. */
export type LogoAnswerResult = {
  correct: boolean;
  timed_out: boolean;
  /** Empty when `rejected_too_fast`. */
  correct_answer: string;
  /** Unobscured crest; absent when `rejected_too_fast`. */
  original_image_url?: string;
  team_metadata?: { slug: string; league: string; country: string };
  /** Unrated: always equal, change always 0. */
  elo_before: number;
  elo_after: number;
  elo_change: number;
  /** Run Streak after this answer (0 without a session_id). */
  streak: number;
  best_streak: number;
  streak_bonus_xp: number;
  streak_save?: StreakSaverOffer;
  /** Answered too soon after the crest was served: nothing was graded, resubmit. */
  rejected_too_fast?: boolean;
};

/** POST /api/logo-quiz/streak/save. */
export type StreakSaverResult = {
  streak: number;
  points_balance: number;
};

/** POST /api/logo-quiz/check-achievements. */
export type LogoRunEndResult = {
  newly_unlocked: { id: string; name: string; description: string; icon: string; category: string }[];
};

/**
 * The client names the run. The server needs 8-64 chars of [A-Za-z0-9_-] and silently drops anything else
 * (no Run Streak then). Unique per player is enough: every server key also carries the user id.
 */
export function newLogoQuizRunId(): string {
  return `lq${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function getLogoQuestion(runId: string): Promise<LogoQuestion> {
  return api(`/api/logo-quiz/question?session_id=${encodeURIComponent(runId)}`, { deadline: false });
}

/** Every club name, sorted; the typed-answer suggestions. Public. */
export function getClubNames(): Promise<string[]> {
  return api('/api/logo-quiz/teams');
}

/** `answer` is the typed club name, or 'TIMEOUT' when the clock ran out. */
export function submitLogoAnswer(
  runId: string,
  questionId: string,
  answer: string,
  timedOut = false,
): Promise<LogoAnswerResult> {
  return api('/api/logo-quiz/answer', {
    body: { question_id: questionId, answer, timed_out: timedOut, session_id: runId },
  });
}

/**
 * Spends the Streak Saver price. 409 codes: `insufficient_points`, `no_streak_to_save`. A `streak` of 0 restored
 * nothing (an older server, at the end of the 10 minutes).
 */
export function saveRunStreak(runId: string): Promise<StreakSaverResult> {
  return api('/api/logo-quiz/streak/save', { body: { session_id: runId } });
}

/** Ends the run: Points drip (5+ answered), Daily Streak, achievements. */
export function endLogoQuizRun(runId: string, correct: number, answered: number): Promise<LogoRunEndResult> {
  return api('/api/logo-quiz/check-achievements', {
    body: { session_correct: correct, session_answered: answered, session_id: runId },
  });
}
