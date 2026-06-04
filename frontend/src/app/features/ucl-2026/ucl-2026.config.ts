import type { EventQuizConfig } from '../event-quiz/event-quiz.config';

/**
 * UEFA Champions League 2025-26 — temporary event-quiz config.
 *
 * Dataset: frontend/public/ucl2026-questions.json (68 web-verified MCQs).
 * Regenerate via the backend generator: `npm run event-quiz:generate ucl2026`.
 */
export const UCL_2026: EventQuizConfig = {
  id: 'ucl_2026',
  modeLabel: 'CHAMPIONS LEAGUE 2026',
  title: 'Champions League 2026',
  subtitle: 'PSG, Arsenal & the road to Budapest — limited-time quiz',
  heroImage: '/ucl2026.webp',
  badge: 'LIMITED TIME',
  questionsUrl: 'ucl2026-questions.json',
  // One full-set session: the curated pool is exactly 68, so serve them all.
  perRun: 68,
  questionTime: 25,
};
