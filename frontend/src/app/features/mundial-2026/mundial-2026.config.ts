import { environment } from '../../../environments/environment';
import type { EventQuizConfig } from '../event-quiz/event-quiz.config';

/**
 * FIFA World Cup 2026 — temporary event-quiz config.
 *
 * Questions live in question_pool (category HISTORY, competition_id
 * fifa-world-cup, event_year 2026) and are served read-only by
 * GET /api/event-quiz/mundial2026, so general modes (solo/duel/blitz) draw them too.
 * Seed/update them via backend `npm run event-quiz:gen-migration mundial2026` and
 * apply the generated migration (data in backend/seed-data/event-quiz/mundial2026.json).
 *
 * NOTE: the subtitle deliberately names no finalist or winner — unlike the UCL
 * config it would spoil the set's EASY questions ("which nation won…").
 */
export const MUNDIAL_2026: EventQuizConfig = {
  id: 'mundial_2026',
  modeLabel: 'WORLD CUP 2026',
  title: 'World Cup 2026',
  subtitle: 'Three host nations, 48 teams, 104 matches — limited-time quiz',
  heroImage: '/mundial2026.webp',
  badge: 'LIMITED TIME',
  questionsUrl: `${environment.apiUrl}/api/event-quiz/mundial2026`,
  // One full-set session: the curated pool is exactly 67, so serve them all.
  perRun: 67,
  questionTime: 25,
};
