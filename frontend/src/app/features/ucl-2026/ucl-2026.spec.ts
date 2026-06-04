/**
 * UCL 2026 event — data + wiring specs.
 *
 * The engine's run lifecycle is covered generically in
 * features/event-quiz/event-quiz.spec.ts. This file guards what is specific to
 * the UCL 2026 event:
 *   - Shipped dataset integrity: every question has 4 distinct options, the
 *     correct_answer is one of them, ids are unique, difficulty is valid.
 *     (Guards the authored/generated JSON against the most likely mistake.)
 *   - Wrapper wiring: Ucl2026Component feeds the UCL_2026 config (pointing at
 *     the shipped dataset) into the shared <app-event-quiz> engine.
 *
 * Test runner: Vitest (globals: true).
 */

import * as fs from 'fs';
import * as path from 'path';

import { Ucl2026Component } from './ucl-2026';
import { UCL_2026 } from './ucl-2026.config';
import type { EventQuizQuestion } from '../event-quiz/event-quiz.config';

// ---------------------------------------------------------------------------
// Shipped dataset integrity
// ---------------------------------------------------------------------------

describe('UCL 2026 — shipped question set', () => {
  const file = path.resolve(process.cwd(), 'public', 'ucl2026-questions.json');
  const raw = fs.readFileSync(file, 'utf8');
  const questions = JSON.parse(raw) as EventQuizQuestion[];

  it('is a non-empty array', () => {
    expect(Array.isArray(questions)).toBe(true);
    expect(questions.length).toBeGreaterThanOrEqual(20);
  });

  it('every question has exactly 4 distinct options', () => {
    for (const q of questions) {
      expect(q.options, q.id).toHaveLength(4);
      expect(new Set(q.options).size, q.id).toBe(4);
    }
  });

  it('every correct_answer is one of the options', () => {
    for (const q of questions) {
      expect(q.options, `${q.id}: "${q.correct_answer}" not in options`).toContain(q.correct_answer);
    }
  });

  it('every id is unique and difficulty is valid', () => {
    const ids = new Set<string>();
    for (const q of questions) {
      expect(ids.has(q.id), `duplicate id ${q.id}`).toBe(false);
      ids.add(q.id);
      if (q.difficulty !== undefined) {
        expect(['EASY', 'MEDIUM', 'HARD']).toContain(q.difficulty);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Wrapper wiring
// ---------------------------------------------------------------------------

describe('Ucl2026Component — wiring', () => {
  it('supplies the UCL_2026 config to the engine', () => {
    const component = new Ucl2026Component();
    expect(component.config).toBe(UCL_2026);
  });

  it('UCL_2026 config points at the shipped dataset and is well-formed', () => {
    expect(UCL_2026.id).toBe('ucl_2026');
    expect(UCL_2026.questionsUrl).toBe('ucl2026-questions.json');
    expect(UCL_2026.perRun).toBeGreaterThan(0);
    expect(UCL_2026.questionTime).toBeGreaterThan(0);
    expect(UCL_2026.heroImage).toBe('/ucl2026.webp');
  });
});
