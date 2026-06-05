import { describe, it, expect } from 'vitest';
import {
  THEMED_QUIZZES,
  QUIZ_CATEGORY_ORDER,
  QUIZ_CATEGORY_LABELS,
  HOME_QUIZ_PREVIEW_COUNT,
} from './themed-quizzes';

/**
 * Registry-invariant guards. The type system catches a bad `category` (it's a
 * union) but NOT a malformed `route` or a missing label — and a single bad
 * entry here silently breaks the home preview + /quizzes navigation. These keep
 * the "add a quiz = one entry" workflow honest.
 */
describe('themed-quizzes registry', () => {
  it('exposes a positive home preview cap', () => {
    expect(HOME_QUIZ_PREVIEW_COUNT).toBeGreaterThan(0);
  });

  it('labels every ordered category exactly once (order ↔ labels in sync)', () => {
    const orderedKeys = [...QUIZ_CATEGORY_ORDER].sort();
    const labelKeys = Object.keys(QUIZ_CATEGORY_LABELS).sort();
    expect(labelKeys).toEqual(orderedKeys);
    for (const category of QUIZ_CATEGORY_ORDER) {
      expect(QUIZ_CATEGORY_LABELS[category]?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('every entry is well-formed and routable', () => {
    for (const quiz of THEMED_QUIZZES) {
      expect(quiz.route.startsWith('/')).toBe(true);
      expect(QUIZ_CATEGORY_ORDER).toContain(quiz.category);
      expect(quiz.config.id?.length ?? 0).toBeGreaterThan(0);
      expect(quiz.config.title?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('has no duplicate config ids or routes', () => {
    const ids = THEMED_QUIZZES.map((q) => q.config.id);
    const routes = THEMED_QUIZZES.map((q) => q.route);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(routes).size).toBe(routes.length);
  });
});
