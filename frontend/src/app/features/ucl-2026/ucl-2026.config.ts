import { environment } from '../../../environments/environment';
import type { EventQuizConfig } from '../event-quiz/event-quiz.config';

/**
 * UEFA Champions League 2025-26 — temporary event-quiz config.
 *
 * Questions live in question_pool (category HISTORY, competition_id
 * uefa-champions-league, event_year 2026) and are served read-only by
 * GET /api/event-quiz/ucl2026, so general modes (solo/duel/blitz) draw them too.
 * Seed/update them via backend `npm run event-quiz:gen-migration ucl2026` and
 * apply the generated migration (data in backend/seed-data/event-quiz/ucl2026.json).
 */
export const UCL_2026: EventQuizConfig = {
  id: 'ucl_2026',
  modeLabel: 'CHAMPIONS LEAGUE 2026',
  title: 'Champions League 2026',
  subtitle: 'PSG, Arsenal & the road to Budapest — limited-time quiz',
  heroImage: '/ucl2026.webp',
  badge: 'LIMITED TIME',
  questionsUrl: `${environment.apiUrl}/api/event-quiz/ucl2026`,
  // One full-set session: the curated pool is exactly 68, so serve them all.
  perRun: 68,
  questionTime: 25,
};
