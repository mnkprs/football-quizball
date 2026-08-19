import type { EventQuizConfig } from '../event-quiz/event-quiz.config';
import { MUNDIAL_2026 } from '../mundial-2026/mundial-2026.config';
import { UCL_2026 } from '../ucl-2026/ucl-2026.config';

/**
 * Catalog of themed event-quiz modes (UCL 2026, Mundial 2026, Premier League,
 * Real Madrid, …). Shared by:
 *   • the home page  → "Football Quizzes" horizontal shelf (all entries + "See all")
 *   • the /quizzes page → full list, grouped by category
 *
 * This is the deliberately-lightweight catalog chosen over a full data-driven
 * `quiz/:id` route: every entry still points at its own wrapper route, so the
 * existing per-mode wrapper + lazy-route pattern is untouched. Adding a quiz is
 * still "ship a dataset + config + wrapper + route" — plus ONE entry here.
 */
export type QuizCategory = 'event' | 'competition' | 'club';

export interface ThemedQuiz {
  /** Event-quiz engine config — drives title / subtitle / hero image / badge. */
  readonly config: EventQuizConfig;
  /** Router path of this quiz's wrapper route, e.g. '/ucl2026'. */
  readonly route: string;
  /** Browse group this quiz belongs to on the /quizzes page. */
  readonly category: QuizCategory;
  /**
   * Backend identity (event-quiz registry key + unlock route param), e.g. 'ucl2026'.
   * NOTE: distinct from `config.id` (the analytics id, e.g. 'ucl_2026') — keep this
   * matching the backend `EVENT_QUIZZES` key, since unlock state is keyed on it.
   */
  readonly quizKey: string;
  /**
   * Stepover Points needed to unlock this quiz. DISPLAY ONLY — the spend endpoint
   * reads the authoritative cost from the backend registry; a parity test asserts
   * this matches `EVENT_QUIZZES[quizKey].pointsCost`.
   */
  readonly unlockCost: number;
}

/** Category display order + labels for the /quizzes browse page. */
export const QUIZ_CATEGORY_ORDER: readonly QuizCategory[] = ['event', 'competition', 'club'];

export const QUIZ_CATEGORY_LABELS: Record<QuizCategory, string> = {
  event: 'Limited-time events',
  competition: 'Competitions',
  club: 'Clubs',
};

/**
 * Registry order doubles as the home-page preview order — keep the most
 * time-sensitive entries (events) first.
 */
export const THEMED_QUIZZES: readonly ThemedQuiz[] = [
  { config: MUNDIAL_2026, route: '/mundial2026', category: 'event', quizKey: 'mundial2026', unlockCost: 50 },
  { config: UCL_2026, route: '/ucl2026', category: 'event', quizKey: 'ucl2026', unlockCost: 50 },
];

/** "See all" threshold for the home shelf: the header action appears once the
 *  catalog outgrows this count. (The shelf itself shows every entry — since the
 *  2026-08 shelf-first home redesign it grows sideways, not vertically.) */
export const HOME_QUIZ_PREVIEW_COUNT = 3;
