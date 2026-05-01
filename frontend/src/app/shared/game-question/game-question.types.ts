/**
 * Public types for the <app-game-question> shell + per-category bodies.
 *
 * Canvas-aligned refactor — see /question-refactor/canvas.html for the
 * visual reference.  Three modes have first-class chrome (solo / duel /
 * 2p); legacy modes (mayhem / news / blitz) keep working through the
 * shell but render with a fallback chrome until they get their own.
 */

/* ─── Modes ─────────────────────────────────────────────── */

/** First-class modes covered by the refactor + legacy passthroughs. */
export type GameMode =
  | 'solo'           // ranked solo · ELO chrome
  | 'duel'           // 1v1 ranked · vs scoreboard
  | '2p-local'       // pass-and-play · POINTS, not ELO
  | '2p-online'      // online 2p · same chrome as 2p-local
  | 'mayhem'         // legacy passthrough
  | 'news'           // legacy passthrough
  | 'blitz';         // legacy passthrough

/** What the body submit handler does — affects MC tap latency. */
export type InteractionMode = 'standard' | 'blitz';

/** ELO (solo / duel) vs POINTS (2p / mayhem) — drives chrome copy. */
export type ScoringMode = 'elo' | 'points';

/* ─── Reveal ────────────────────────────────────────────── */

export interface RevealResult {
  correct: boolean;
  correct_answer: string;
  user_answer?: string;
  /** Signed delta — chrome decides ELO vs PTS suffix from `scoringMode`. */
  score_change?: number;
  /** Absolute total after this question (e.g. ELO after, points after). */
  score_after?: number;
  explanation?: string;
  timed_out?: boolean;
  /** LOGO_QUIZ — original (un-modified) crest URL shown in the reveal. */
  original_image_url?: string;
  /**
   * HIGHER_OR_LOWER — the candidate's actual stat, surfaced in the reveal
   * card so users see "Salah had 30, you said HIGHER" without parsing
   * `explanation`.
   */
  candidate_stat?: number | string;

  // Back-compat aliases — older call sites still emit these.
  /** @deprecated use score_change */
  elo_change?: number;
  /** @deprecated use score_after */
  elo_after?: number;
}

/* ─── Categories ────────────────────────────────────────── */

export type QuestionCategory =
  | 'CLASSIC'
  | 'PLAYER_ID'
  | 'LOGO_QUIZ'
  | 'WHO_AM_I'
  | 'HIGHER_OR_LOWER'
  | 'TOP_5'
  | 'GUESS_SCORE'
  | string;

export type QuestionDifficulty = 'EASY' | 'MEDIUM' | 'HARD' | string;

/* ─── Per-category data shapes ──────────────────────────── */

export interface CareerEntry {
  club: string;
  from: string;
  to: string;
  is_loan?: boolean;
}

export interface MatchMeta {
  competition: string;
  date: string;
  home_team: string;
  away_team: string;
  /** Optional crest URLs — bodies fall back to a placeholder when absent. */
  home_crest_url?: string;
  away_crest_url?: string;
}

/**
 * HIGHER_OR_LOWER — structured pivot/candidate so the body can render the
 * pivot stat card without scraping `question_text`.  Backend should send
 * these alongside the legacy `question_text`; the body gracefully
 * degrades to plain text when fields are missing.
 */
export interface HolMeta {
  pivot_name: string;
  pivot_label: string;
  pivot_stat: number | string;
  candidate_name: string;
  candidate_label: string;
}

/** GUESS_SCORE — structured answer replaces the legacy "1-3" string. */
export interface ScoreAnswer {
  home: number;
  away: number;
}

/* ─── Top 5 ─────────────────────────────────────────────── */

export interface Top5State {
  filledCount: number;
  wrongCount: number;
  filledSlots: Array<{ name: string; stat: string } | null>;
  wrongGuesses: Array<{ name: string }>;
  complete: boolean;
  won: boolean;
}

/* ─── Player turn ───────────────────────────────────────── */

export interface PlayerInfo {
  name: string;
  index: number;
  /** Total points/ELO accumulated by this player so far. */
  score?: number;
}

/* ─── Question payload ──────────────────────────────────── */

export interface QuestionData {
  question_id?: string;
  id?: string;
  category?: QuestionCategory;
  difficulty?: QuestionDifficulty;
  question_text: string;
  image_url?: string;
  /** LOGO_QUIZ — original crest revealed in reveal-state. */
  original_image_url?: string;
  options?: string[];
  /** Used by classic-MC vs classic-text branching: when present, render MC. */
  wrong_choices?: string[];
  career_path?: CareerEntry[];
  match_meta?: MatchMeta;
  hol_meta?: HolMeta;
  points?: number;
  fifty_fifty_hint?: string;
  source_url?: string;
}

/* ─── Report flow ───────────────────────────────────────── */

export type ReportState = 'idle' | 'cooldown' | 'submitting' | 'submitted';
