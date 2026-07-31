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

  it('every entry has a backend quiz key and a positive unlock cost', () => {
    for (const quiz of THEMED_QUIZZES) {
      expect(quiz.quizKey?.length ?? 0).toBeGreaterThan(0);
      expect(quiz.unlockCost).toBeGreaterThan(0);
    }
  });

  it('has no duplicate quiz keys (unlock state is keyed on quizKey)', () => {
    const keys = THEMED_QUIZZES.map((q) => q.quizKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  // Cross-package parity: the client cost is DISPLAY ONLY; the backend registry
  // (EVENT_QUIZZES[key].pointsCost) is authoritative. The frontend can't import
  // backend src, so we pin the shared values — change both sides together.
  it.each([
    ['ucl2026', 50],
    ['mundial2026', 50],
  ])('%s unlock cost mirrors the backend registry (%i)', (quizKey, cost) => {
    const quiz = THEMED_QUIZZES.find((q) => q.quizKey === quizKey);
    expect(quiz).toBeDefined();
    expect(quiz?.unlockCost).toBe(cost);
  });
});
