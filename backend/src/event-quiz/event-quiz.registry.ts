/**
 * Event-quiz registry — one entry per temporary event mode (UCL 2026, Mundial 2026, …).
 *
 * Each event's questions live in `question_pool` tagged with this metadata, so:
 *   - general modes (solo / duel / blitz / …) draw them via the normal category draw, and
 *   - the dedicated mode draws the themed set READ-ONLY via GET /api/event-quiz/:key
 *     (filtered by competition + event_year + the marker; never touches `used`, so it
 *     can't dead-end and doesn't disturb the general rotation).
 *
 * Add an event:
 *   1. add an entry here,
 *   2. drop its questions at backend/seed-data/event-quiz/<key>.json
 *      ({ id, question_text, options[4], correct_answer, explanation, difficulty }),
 *   3. `npm run event-quiz:gen-migration <key>` and apply the generated migration,
 *   4. `npm run pool:backfill-embeddings -- --apply --category <category>`.
 * No Vertex for the content — questions are inserted as-is. Step 4 is the one
 * Vertex touch: the migration leaves `embedding` NULL, and a NULL embedding is
 * invisible to the generator's near-duplicate check, so until the rows are
 * embedded the general generator can re-create them. (PoolSeedService embeds a
 * category's missing rows before it deduplicates, as a safety net.)
 */
export interface EventQuizDbConfig {
  /** Dataset / API key, e.g. 'ucl2026'. */
  readonly key: string;
  /** Human label (logs / future UI). */
  readonly label: string;
  /** Existing question_pool category the questions live under. */
  readonly category: string;
  /** competition_type column value (e.g. 'continental_club'). */
  readonly competitionType: string;
  /** competition_id column value (slug, e.g. 'uefa-champions-league'). */
  readonly competitionId: string;
  /**
   * Display competition name for the difficulty scorer's familiarity-tier
   * lookup (league.config keys, e.g. 'UEFA Champions League'). Used only by the
   * seed-migration generator to score raw_score; not read at runtime.
   */
  readonly competitionName: string;
  /** event_year column value. */
  readonly eventYear: number;
  /** generation_version marker — idempotent re-seed + precise dedicated-mode filtering. */
  readonly generationVersion: string;
  /**
   * Stepover Points required to permanently unlock this quiz. Server-authoritative —
   * the spend endpoint reads cost from here, never from the request. The client
   * catalog (themed-quizzes.ts) carries a display copy that must match (guarded
   * by a parity test).
   */
  readonly pointsCost: number;
}

export const EVENT_QUIZZES: Record<string, EventQuizDbConfig> = {
  ucl2026: {
    key: 'ucl2026',
    label: 'UEFA Champions League 2025-26',
    category: 'HISTORY',
    competitionType: 'continental_club',
    competitionId: 'uefa-champions-league',
    competitionName: 'UEFA Champions League',
    eventYear: 2026,
    generationVersion: 'ucl2026-v1',
    pointsCost: 50,
  },
  mundial2026: {
    key: 'mundial2026',
    label: 'FIFA World Cup 2026',
    category: 'HISTORY',
    competitionType: 'international_national',
    competitionId: 'fifa-world-cup',
    competitionName: 'FIFA World Cup',
    eventYear: 2026,
    generationVersion: 'mundial2026-v1',
    pointsCost: 50,
  },
};

export function getEventQuiz(key: string): EventQuizDbConfig | undefined {
  return EVENT_QUIZZES[key];
}
