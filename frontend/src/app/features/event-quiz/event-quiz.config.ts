import type { Difficulty } from '../../shared/question-chrome';

/**
 * Configuration for one temporary "event quiz" mode (UCL 2026, Mundial 2026, …).
 *
 * The reusable <app-event-quiz> engine renders + runs the whole mode from this
 * object, so adding a new event is: write a config like this, ship its dataset
 * JSON to public/, add a thin wrapper component + a route + a home card. No new
 * gameplay logic.
 */
export interface EventQuizConfig {
  /** Stable id for analytics + (by convention) the dataset filename, e.g. 'ucl_2026'. */
  readonly id: string;
  /** Uppercase label shown in the in-game chrome header, e.g. 'CHAMPIONS LEAGUE 2026'. */
  readonly modeLabel: string;
  /** Lobby hero title. */
  readonly title: string;
  /** Lobby subtitle / tagline. */
  readonly subtitle: string;
  /** Lobby hero background image, served from public/ (e.g. '/ucl2026.webp'). */
  readonly heroImage: string;
  /** Small limited-time kicker on the lobby (e.g. 'LIMITED TIME'). Optional. */
  readonly badge?: string;
  /** Relative URL to the questions JSON; resolved against <base href> (web + Capacitor). */
  readonly questionsUrl: string;
  /** How many questions to serve per run. */
  readonly perRun: number;
  /** Seconds allowed per question. */
  readonly questionTime: number;
}

/** Shape of one question in an event-quiz dataset (public/<event>-questions.json). */
export interface EventQuizQuestion {
  id: string;
  question_text: string;
  options: string[];
  correct_answer: string;
  explanation?: string;
  difficulty?: Difficulty;
}
