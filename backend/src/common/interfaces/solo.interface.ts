import type { AnalyticsTags, Difficulty } from './question.interface';

/**
 * A question that has been served to the client but not yet answered, tracked
 * by its own id. Keying served questions by id (instead of a single
 * `currentQuestion` slot) lets the client prefetch the *next* question without
 * destroying the one the user is still answering — which previously caused
 * answers to be scored against the wrong question and follow-up submits to fail
 * with 400 "No active question".
 */
export interface ServedSoloQuestion {
  question: SoloQuestion;
  /** ISO timestamp of when this question was served (stamped server-side). */
  servedAt: string;
}

/**
 * Solo's two modes (Monetization v3 Phase 1):
 *   • normal   — MC-4 options, random picking, ±Score onto the weekly ladder,
 *                powers allowed; never touches ELO or elo_history
 *   • hardcore — the pre-split behavior: free text, ELO-adaptive, zero powers
 * Sessions created before the split carry no mode and are treated as hardcore
 * (they ARE the ELO mode).
 */
export type SoloMode = 'normal' | 'hardcore';

/** One normal-mode answer in the session audit trail, persisted to
 *  solo_normal_sessions.answers at commit (normal answers never write
 *  elo_history, so power_used is audited here instead). */
export interface SoloScoreAnswerAudit {
  question_id: string | null;
  difficulty: string;
  correct: boolean;
  timed_out: boolean;
  score_change: number;
  power_used?: string[];
}

export interface SoloSession {
  id: string;
  userId: string;
  /** Absent on pre-split sessions → hardcore. */
  mode?: SoloMode;
  userElo: number;
  currentElo: number;
  /** Normal mode only: running session Score (floored at 0). */
  sessionScore?: number;
  /** Normal mode only: a fired 2x doubles this session's drip at end. */
  doubleFired?: boolean;
  /** Normal mode only: per-answer audit persisted at session commit. */
  answersAudit?: SoloScoreAnswerAudit[];
  /**
   * Served-but-unanswered questions, keyed by question id. Replaces the old
   * single `currentQuestion`/`servedAt` slot so prefetching the next question
   * cannot clobber the question currently on screen.
   */
  servedQuestions: Record<string, ServedSoloQuestion>;
  /**
   * @deprecated Legacy single-question slot. Retained only so sessions created
   * before the `servedQuestions` migration (and old app versions) keep working;
   * {@link SoloSession.servedQuestions} is the source of truth. Folded into the
   * map on read and no longer written.
   */
  currentQuestion?: SoloQuestion | null;
  /** @deprecated Legacy serve timestamp paired with {@link currentQuestion}. */
  servedAt?: Date | string | null;
  questionsAnswered: number;
  correctAnswers: number;
  consecutiveCorrect: number;
  maxStreak: number;
  profileQuestionsAnswered: number;
  eloChanges: number[];
  drawnQuestionIds: string[];
  createdAt: Date;
}

/** One club spell on a PLAYER_ID career rail, as stored in `question.meta.career`. */
export interface CareerEntry {
  club: string;
  from: string;
  to: string;
  is_loan?: boolean;
}

/** GUESS_SCORE match card — the non-answer half of the row's meta. */
export interface SoloMatchMeta {
  competition: string;
  date: string;
  home_team: string;
  away_team: string;
}

export interface SoloQuestion {
  id: string;
  question_text: string;
  correct_answer: string;
  explanation: string;
  difficulty: Difficulty;
  difficulty_factor: number;
  category: string;
  points: number;
  question_elo?: number | null;
  /** Rated games behind question_elo. Absent on LLM-fallback questions and on
   *  sessions serialized before elo_games rode the draw payload — the read
   *  path treats missing as 0 (full shrink to the band seed). */
  elo_games?: number | null;
  analytics_tags?: AnalyticsTags;
  /** Pool MCQ shape — required for normal mode's 4-option serving. */
  wrong_choices?: string[];
  /** Normal mode: the 4 options as served (correct + wrong, shuffled once at
   *  serve time so re-fetches and grading agree on the same order). */
  options?: string[];
  /** LOGO_QUIZ crest / PLAYER_ID portrait — the pool row's promoted column. */
  image_url?: string | null;
  /**
   * Raw pool `meta` jsonb (PLAYER_ID `career`, GUESS_SCORE match fields, …).
   * Kept whole on the SERVER session only — never returned to the client as
   * is; `SoloService.publicQuestionMeta` whitelists the renderable fields
   * because the raw object also holds answers (GUESS_SCORE home/away_score).
   */
  meta?: Record<string, unknown>;
}

export interface SoloAnswerResult {
  correct: boolean;
  timed_out: boolean;
  correct_answer: string;
  explanation: string;
  elo_before: number;
  elo_after: number;
  elo_change: number;
  questions_answered: number;
  correct_answers: number;
  /** Normal mode: applied Score delta for this answer (post-floor, so a −2 on
   *  a score of 1 reports −1). Doubled gains from a fired 2x are included. */
  score_change?: number;
  /** Normal mode: running session Score after this answer. */
  session_score?: number;
  /** Normal mode: streak bonus included in score_change (+3 at 5, +5 at 10). */
  score_streak_bonus?: number;
  /** Normal mode: true when a previously-armed 2x fired on this answer. */
  double_fired?: boolean;
  xp?: {
    xp_gained: number;
    total_xp: number;
    level: number;
    leveled_up: boolean;
    streak_bonus?: number;
  };
  /**
   * Set true when the server rejected the submission as too-fast (below
   * per-difficulty minimum think time). No ELO change, no question consumption;
   * the client should re-submit at human speed.
   */
  rejected_too_fast?: boolean;
  /**
   * Set true when the submitted question was already answered (or never served
   * to this session) — e.g. a duplicate or stale submit after the question was
   * already scored. No ELO change, no question consumption; the client should
   * treat this as a no-op rather than an error.
   */
  already_answered?: boolean;
}
