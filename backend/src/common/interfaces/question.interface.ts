/** Categories that have a pool of questions and appear on the game board. */
export type BoardCategory =
  | 'HISTORY'
  | 'PLAYER_ID'
  | 'HIGHER_OR_LOWER'
  | 'GUESS_SCORE'
  | 'TOP_5'
  | 'CLUB_COMBO'
  | 'LOGO_QUIZ';

/**
 * All question categories, including standalone modes that don't use the shared pool.
 * GEOGRAPHY is retired from the board (replaced by CLUB_COMBO, see category.config.ts)
 * but kept here — existing question_pool rows and CATEGORY_LABELS/CATEGORY_MODIFIERS
 * entries still reference it. Mirrors GOSSIP's retirement from BoardCategory.
 */
export type QuestionCategory =
  | BoardCategory
  | 'NEWS'
  | 'MAYHEM'
  | 'GOSSIP'
  | 'GEOGRAPHY';

export type Difficulty = 'EASY' | 'MEDIUM' | 'HARD' | 'EXPERT';

/** @deprecated Use string for free-form answer types. Kept for backward compatibility. */
export type AnswerType =
  | 'name'
  | 'team'
  | 'number'
  | 'score'
  | 'year'
  | 'country';

export interface DifficultyFactors {
  event_year: number;
  competition: string;
  fame_score: number | null;
  category: QuestionCategory;
  answer_type: string;
  specificity_score: number;
  /** 1-10: how much the question requires combining dimensions and reasoning across facts. 1 = simple recall, 10 = multi-dimensional reasoning. */
  combinational_thinking_score?: number;
}

export interface GeneratedQuestion {
  id: string;
  category: QuestionCategory;
  difficulty: Difficulty;
  allowedDifficulties?: Difficulty[];
  /**
   * The question_pool row's own `difficulty` column, when it differs from the
   * board slot's requested `difficulty` above. Every draw RPC (draw_board,
   * draw_duel_board, draw_questions) matches `allowed_difficulties` and
   * returns the SLOT's difficulty as `difficulty` — by design, so a row can
   * satisfy more than one slot — which means a slot can silently serve a
   * question whose real difficulty differs from its label/points. Populated
   * only where the caller looked it up (currently: local 2-player drawBoard);
   * undefined elsewhere means "not checked", not "matches".
   */
  actual_difficulty?: Difficulty;
  points: number;
  raw_score?: number;
  question_elo?: number | null;
  /** Rated games behind question_elo — the read path shrinks immature
   *  learned ratings toward the band seed (shrinkProvisionalQuestionElo). */
  elo_games?: number | null;
  question_text: string;
  correct_answer: string;
  /**
   * For multi-answer categories (CLUB_COMBO): every player name that should
   * validate as correct. correct_answer stays the primary/display answer
   * (explanation, 50-50 baseline); AnswerValidator checks submissions against
   * this whole list. Absent/empty for single-answer categories.
   */
  valid_answers?: string[];
  wrong_choices?: string[];
  fifty_fifty_hint: string | null;
  fifty_fifty_applicable: boolean;
  explanation: string;
  image_url: string | null;
  /** URL to verify the answer (e.g. Wikipedia, Transfermarkt, official stats). */
  source_url?: string | null;
  meta?: Record<string, unknown>;
  source_question_text?: string;
  source_explanation?: string;
  difficulty_factors?: DifficultyFactors;
  analytics_tags?: AnalyticsTags;
}

export type LeagueTier = 1 | 2 | 3 | 4 | 5;
export type CompetitionType =
  | 'domestic_league'
  | 'domestic_cup'
  | 'continental_club'
  | 'international_national'
  | 'youth'
  | 'friendly'
  | 'other';
export type Era = 'pre_1990' | '1990s' | '2000s' | '2010s' | '2020s';

export interface AnalyticsTags {
  league_tier?: LeagueTier;
  competition_type?: CompetitionType;
  era?: Era;
  event_year?: number;
  nationality?: string; // ISO 3166-1 alpha-2
}

export interface BoardCell {
  question_id: string;
  category: QuestionCategory;
  difficulty: Difficulty;
  /** The served question's real question_pool.difficulty when an
   *  allowed_difficulties fallback served a different difficulty than the
   *  slot's label (see GeneratedQuestion.actual_difficulty). Absent when the
   *  slot's question matched its label, or the draw didn't check. */
  actual_difficulty?: Difficulty;
  points: number;
  answered: boolean;
  answered_by?: string;
  points_awarded?: number;
  lifeline_applied?: boolean;
  double_armed?: boolean;
  /** Raw answer string submitted by the player (captured whether correct or wrong). */
  given_answer?: string;
}

export interface Top5Entry {
  name: string;
  stat: string;
}

export interface Top5Progress {
  filledSlots: Array<Top5Entry | null>;
  wrongGuesses: Top5Entry[];
  complete: boolean;
  won: boolean;
}
