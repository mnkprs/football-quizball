/**
 * Mundial 2026 event — wiring spec.
 *
 * The engine's run lifecycle is covered generically in
 * features/event-quiz/event-quiz.spec.ts. This guards that the World Cup wrapper
 * feeds the MUNDIAL_2026 config into the shared <app-event-quiz> engine, and that
 * the config points at the DB-backed /api/event-quiz/mundial2026 endpoint
 * (questions live in question_pool, not a static JSON).
 *
 * Test runner: Vitest (globals: true).
 */

import { Mundial2026Component } from './mundial-2026';
import { MUNDIAL_2026 } from './mundial-2026.config';

describe('Mundial2026Component — wiring', () => {
  it('supplies the MUNDIAL_2026 config to the engine', () => {
    const component = new Mundial2026Component();
    expect(component.config).toBe(MUNDIAL_2026);
  });

  it('MUNDIAL_2026 config is well-formed and points at the event-quiz API', () => {
    expect(MUNDIAL_2026.id).toBe('mundial_2026');
    expect(MUNDIAL_2026.questionsUrl).toContain('/api/event-quiz/mundial2026');
    expect(MUNDIAL_2026.perRun).toBeGreaterThan(0);
    expect(MUNDIAL_2026.questionTime).toBeGreaterThan(0);
    expect(MUNDIAL_2026.heroImage).toBe('/mundial2026.webp');
  });

  // The lobby subtitle is visible BEFORE the first question. Naming the winner or
  // either finalist there would give away the set's EASY questions.
  it('lobby copy does not spoil the tournament result', () => {
    const copy = `${MUNDIAL_2026.title} ${MUNDIAL_2026.subtitle}`.toLowerCase();
    for (const spoiler of ['spain', 'argentina', 'ferran', 'rodri', 'mbappe']) {
      expect(copy).not.toContain(spoiler);
    }
  });
});
