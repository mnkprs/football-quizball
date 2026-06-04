/**
 * UCL 2026 event — wiring spec.
 *
 * The engine's run lifecycle is covered generically in
 * features/event-quiz/event-quiz.spec.ts. This guards that the UCL wrapper feeds
 * the UCL_2026 config into the shared <app-event-quiz> engine, and that the
 * config points at the DB-backed /api/event-quiz/ucl2026 endpoint (questions now
 * live in question_pool, not a static JSON).
 *
 * Test runner: Vitest (globals: true).
 */

import { Ucl2026Component } from './ucl-2026';
import { UCL_2026 } from './ucl-2026.config';

describe('Ucl2026Component — wiring', () => {
  it('supplies the UCL_2026 config to the engine', () => {
    const component = new Ucl2026Component();
    expect(component.config).toBe(UCL_2026);
  });

  it('UCL_2026 config is well-formed and points at the event-quiz API', () => {
    expect(UCL_2026.id).toBe('ucl_2026');
    expect(UCL_2026.questionsUrl).toContain('/api/event-quiz/ucl2026');
    expect(UCL_2026.perRun).toBeGreaterThan(0);
    expect(UCL_2026.questionTime).toBeGreaterThan(0);
    expect(UCL_2026.heroImage).toBe('/ucl2026.webp');
  });
});
