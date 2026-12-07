import type { Difficulty } from '../common/interfaces/question.interface';

/**
 * Full logo question as loaded from the pool. Kept server-side only.
 * DO NOT return this shape over the wire — it contains the answer
 * (team_name, slug, original_image_url, league, country all disclose the team).
 */
export interface LogoQuestion {
  id: string;
  team_name: string;
  slug: string;
  league: string;
  country: string;
  difficulty: Difficulty;
  image_url: string;
  original_image_url: string;
  question_elo?: number;
}

/**
 * Public shape of a logo question served BEFORE the user answers.
 * Only fields that are safe to send to an untrusted client are included:
 * the obscured image, difficulty, and the ID used to correlate the POST.
 * Everything that would reveal the answer (team_name, slug, league,
 * country, original_image_url) is deliberately omitted and returned
 * only by POST /answer on the reveal response.
 */
export interface LogoQuestionPublic {
  id: string;
  difficulty: Difficulty;
  image_url: string;
  question_elo?: number;
}

export interface LogoQuizAnswerResult {
  correct: boolean;
  timed_out: boolean;
  correct_answer: string;
  /** Revealed only after submission so cheaters can't read it pre-answer. */
  original_image_url?: string;
  /** Revealed only after submission (reveal screen / leaderboard profile). */
  team_metadata?: {
    slug: string;
    league: string;
    country: string;
  };
  /** Solo logo quiz is unrated: elo_after === elo_before and elo_change is 0.
   *  Kept so old clients still parse the response. */
  elo_before: number;
  elo_after: number;
  elo_change: number;
  /** Server streak after this answer (0 without a session_id). */
  streak: number;
  /** Saved best streak for this mode after this answer. */
  best_streak: number;
  /** Streak-bonus XP paid for this answer, 0 when none. */
  streak_bonus_xp: number;
  /** Present only on a qualifying break: normal mode, lost streak >= 5, no save used yet this session. */
  streak_save?: {
    lost_streak: number;
    cost: number;
    beats_percent: number | null;
    /** ISO UTC time the parked streak stops being buyable. */
    expires_at: string;
  };
  /** @deprecated Always undefined since 0.10.0.83 — free-tier ELO is no longer clamped. */
  elo_capped?: boolean;
  /** Set true when submission was rejected as too-fast (anti-robot). */
  rejected_too_fast?: boolean;
}
