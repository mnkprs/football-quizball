/**
 * ResultComponent — computed signals and user-action specs.
 *
 * Covers:
 *   - resultCardClass(): 'result-card--win' when correct, '--loss' when not
 *   - scoreCardClass(): active / inactive flags per player index
 *   - nextLabel(): 'seeFinal' when board is FINISHED, 'backToBoard' otherwise
 *   - continue(): delegates to store.continueToBoard
 *   - override(): delegates to store.overrideAnswer with the isCorrect flag
 *   - getScore(): reads player_scores from lastResult
 *
 * Note: result.ts does NOT host lifeline or double-down arming — those live in
 * question.ts and board.ts respectively. Tests here cover what the component
 * actually exposes.
 *
 * Strategy: stub GAME_STORE_TOKEN with signal-backed state + vi.fn() methods.
 * Do NOT render the template.
 *
 * Test runner: Vitest (globals: true).
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';

import { ResultComponent } from './result';
import { GAME_STORE_TOKEN } from '../../core/game-store.token';
import { GameStore } from '../../core/game.store';
import { LanguageService } from '../../core/language.service';

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

function makeBoard(overrides: Record<string, unknown> = {}) {
  return {
    currentPlayerIndex: 0,
    players: [
      { name: 'Alice', score: 30 },
      { name: 'Bob', score: 15 },
    ],
    status: 'IN_PROGRESS',
    ...overrides,
  };
}

function makeResult(overrides: Record<string, unknown> = {}) {
  return {
    correct: true,
    correct_answer: 'Arsenal',
    explanation: 'They won',
    points_awarded: 20,
    player_scores: [30, 15] as [number, number],
    lifeline_used: false,
    double_used: false,
    ...overrides,
  };
}

function makeStoreMock() {
  return {
    boardState: signal(makeBoard()),
    lastResult: signal(makeResult()),
    players: signal([
      { name: 'Alice', score: 30 },
      { name: 'Bob', score: 15 },
    ]),
    phase: signal('result'),
    loading: signal(false),

    continueToBoard: vi.fn(),
    overrideAnswer: vi.fn().mockResolvedValue(undefined),
    armDouble: vi.fn(),
    disarmDouble: vi.fn(),
  };
}

function makeLanguageMock() {
  return {
    t: signal({
      seeFinal: 'See Final Results',
      backToBoard: 'Back to Board',
      correct: 'Correct!',
      wrong: 'Wrong!',
      markCorrect: 'Mark Correct',
      markWrong: 'Mark Wrong',
    } as Record<string, string>),
  };
}

function buildComponent(storeMock = makeStoreMock()) {
  TestBed.configureTestingModule({
    imports: [ResultComponent],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: GAME_STORE_TOKEN, useValue: storeMock },
      { provide: GameStore, useValue: storeMock },
      { provide: LanguageService, useValue: makeLanguageMock() },
    ],
  });

  const fixture = TestBed.createComponent(ResultComponent);
  return { fixture, component: fixture.componentInstance, storeMock };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ResultComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  // ── resultCardClass ────────────────────────────────────────────────────────

  describe('resultCardClass()', () => {
    it('returns result-card--win when result is correct', () => {
      const { component } = buildComponent();
      expect(component.resultCardClass()).toBe('result-card--win');
    });

    it('returns result-card--loss when result is wrong', () => {
      const storeMock = makeStoreMock();
      storeMock.lastResult.set(makeResult({ correct: false }));
      const { component } = buildComponent(storeMock);

      expect(component.resultCardClass()).toBe('result-card--loss');
    });

    it('returns result-card--loss when lastResult is null', () => {
      const storeMock = makeStoreMock();
      (storeMock.lastResult as ReturnType<typeof signal>).set(null);
      const { component } = buildComponent(storeMock);

      expect(component.resultCardClass()).toBe('result-card--loss');
    });
  });

  // ── scoreCardClass ─────────────────────────────────────────────────────────

  describe('scoreCardClass()', () => {
    it('returns active class for the current player index', () => {
      const { component } = buildComponent();
      const cls = component.scoreCardClass(0);
      expect(cls).toContain('active');
    });

    it('does not include active for the non-current player', () => {
      const { component } = buildComponent();
      const cls = component.scoreCardClass(1);
      expect(cls).not.toContain('active');
    });

    it('includes p2 class for index 1', () => {
      const { component } = buildComponent();
      const cls = component.scoreCardClass(1);
      expect(cls).toContain('result-score-card--p2');
    });
  });

  // ── nextLabel ─────────────────────────────────────────────────────────────

  describe('nextLabel()', () => {
    it('returns seeFinal when board status is FINISHED', () => {
      const storeMock = makeStoreMock();
      storeMock.boardState.set(makeBoard({ status: 'FINISHED' }));
      const { component } = buildComponent(storeMock);

      expect(component.nextLabel()).toBe('See Final Results');
    });

    it('returns backToBoard when board is still in progress', () => {
      const { component } = buildComponent();

      expect(component.nextLabel()).toBe('Back to Board');
    });

    it('returns backToBoard when boardState is null', () => {
      const storeMock = makeStoreMock();
      storeMock.boardState.set(null as never);
      const { component } = buildComponent(storeMock);

      expect(component.nextLabel()).toBe('Back to Board');
    });
  });

  // ── continue ──────────────────────────────────────────────────────────────

  describe('continue()', () => {
    it('calls store.continueToBoard', () => {
      const { component, storeMock } = buildComponent();

      component.continue();

      expect(storeMock.continueToBoard).toHaveBeenCalled();
    });
  });

  // ── override ──────────────────────────────────────────────────────────────

  describe('override()', () => {
    it('calls store.overrideAnswer with true when marking correct', async () => {
      const { component, storeMock } = buildComponent();

      await component.override(true);

      expect(storeMock.overrideAnswer).toHaveBeenCalledWith(true);
    });

    it('calls store.overrideAnswer with false when marking wrong', async () => {
      const { component, storeMock } = buildComponent();

      await component.override(false);

      expect(storeMock.overrideAnswer).toHaveBeenCalledWith(false);
    });
  });

  // ── getScore ──────────────────────────────────────────────────────────────

  describe('getScore()', () => {
    it('returns score for index 0', () => {
      const { component } = buildComponent();
      expect(component.getScore(0)).toBe(30);
    });

    it('returns score for index 1', () => {
      const { component } = buildComponent();
      expect(component.getScore(1)).toBe(15);
    });

    it('returns undefined when lastResult is null', () => {
      const storeMock = makeStoreMock();
      (storeMock.lastResult as ReturnType<typeof signal>).set(null);
      const { component } = buildComponent(storeMock);

      expect(component.getScore(0)).toBeUndefined();
    });
  });
});
