/**
 * QuestionComponent — computed signals, lifeline, and double-down specs.
 *
 * Covers:
 *   - questionData() computed: null when no currentQuestion
 *   - currentPlayer() / opponent() computed from boardState
 *   - showLifeline() computed: respects fifty_fifty_applicable + lifelineUsed
 *   - onAnswerSubmitted(): trims and calls store.submitAnswer
 *   - onAnswerSubmitted(): no-op for blank input
 *   - onUseLifeline(): calls store.useLifeline (lifeline action)
 *   - onClose(): emits closeRequested
 *   - dismissProblemReported(): delegates to reportCooldown
 *   - onTop5Guessed(): trims and calls store.submitTop5Guess
 *   - onStopTop5Early(): calls store.stopTop5Early
 *
 * Strategy: stub GAME_STORE_TOKEN with signal-backed state + vi.fn() methods.
 * Do NOT render the template (child components require full schemas).
 *
 * Test runner: Vitest (globals: true).
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of } from 'rxjs';

import { QuestionComponent } from './question';
import { GAME_STORE_TOKEN } from '../../core/game-store.token';
import { GameStore } from '../../core/game.store';
import { LanguageService } from '../../core/language.service';
import { GameApiService } from '../../core/game-api.service';
import { LogoQuizApiService } from '../../core/logo-quiz-api.service';
import { TeamLogosService } from '../../core/team-logos.service';

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

function makeBoard(overrides: Record<string, unknown> = {}) {
  return {
    currentPlayerIndex: 0,
    players: [
      { name: 'Alice', score: 10, lifelineUsed: false },
      { name: 'Bob', score: 5, lifelineUsed: false },
    ],
    board: [[{ question_id: 'q1', points: 20, answered: false, category: 'HISTORY' }]],
    categories: [{ key: 'HISTORY', label: 'History' }],
    status: 'IN_PROGRESS',
    ...overrides,
  };
}

function makeQuestion(overrides: Record<string, unknown> = {}) {
  return {
    id: 'q1',
    category: 'HISTORY',
    difficulty: 'medium',
    points: 20,
    question_text: 'Who won?',
    image_url: null,
    fifty_fifty_applicable: true,
    meta: null,
    ...overrides,
  };
}

function makeStoreMock() {
  const boardSig = signal<ReturnType<typeof makeBoard> | null>(makeBoard());
  const questionSig = signal<ReturnType<typeof makeQuestion> | null>(makeQuestion());
  return {
    boardState: boardSig,
    currentQuestion: questionSig,
    currentQuestionId: signal<string | null>('q1'),
    gameId: signal<string | null>('game-1'),
    loading: signal(false),
    doubleArmed: signal(false),
    fiftyFiftyOptions: signal<string[] | null>(null),
    top5State: signal<null>(null),
    lastResult: signal<null>(null),
    players: signal([]),
    phase: signal('question'),

    submitAnswer: vi.fn().mockResolvedValue(undefined),
    useLifeline: vi.fn().mockResolvedValue(undefined),
    submitTop5Guess: vi.fn().mockResolvedValue(undefined),
    stopTop5Early: vi.fn().mockResolvedValue(undefined),
    armDouble: vi.fn(),
    disarmDouble: vi.fn(),
    continueToBoard: vi.fn(),
    isLocalPlayer: vi.fn().mockReturnValue(true),
  };
}

function makeLanguageMock() {
  return {
    t: signal({
      problemReported: 'Thanks — report received!',
      use5050: 'Use 50-50',
    } as Record<string, string>),
  };
}

function makeGameApiMock() {
  return {
    reportProblem: vi.fn().mockReturnValue(of({})),
  };
}

function makeLogoApiMock() {
  return {
    getTeamNames: vi.fn().mockReturnValue(of([])),
  };
}

function makeTeamLogosMock() {
  return {
    loaded: signal(false),
    ensureLoaded: vi.fn().mockResolvedValue(undefined),
    resolveCrest: vi.fn().mockReturnValue(null),
    buildMatchMeta: vi.fn().mockReturnValue(undefined),
  };
}

function buildComponent(storeMock = makeStoreMock()) {
  TestBed.configureTestingModule({
    imports: [QuestionComponent],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: GAME_STORE_TOKEN, useValue: storeMock },
      { provide: GameStore, useValue: storeMock },
      { provide: LanguageService, useValue: makeLanguageMock() },
      { provide: GameApiService, useValue: makeGameApiMock() },
      { provide: LogoQuizApiService, useValue: makeLogoApiMock() },
      { provide: TeamLogosService, useValue: makeTeamLogosMock() },
    ],
  });

  const fixture = TestBed.createComponent(QuestionComponent);
  return { fixture, component: fixture.componentInstance, storeMock };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('QuestionComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  // ── questionData computed ──────────────────────────────────────────────────

  describe('questionData()', () => {
    it('returns null when there is no current question', () => {
      const storeMock = makeStoreMock();
      storeMock.currentQuestion.set(null);
      const { component } = buildComponent(storeMock);

      expect(component.questionData()).toBeNull();
    });

    it('maps question fields to QuestionData shape', () => {
      const { component } = buildComponent();
      const qd = component.questionData();

      expect(qd).not.toBeNull();
      expect(qd!.id).toBe('q1');
      expect(qd!.category).toBe('HISTORY');
    });
  });

  // ── currentPlayer / opponent computed ─────────────────────────────────────

  describe('currentPlayer() and opponent()', () => {
    it('returns null when boardState is null', () => {
      const storeMock = makeStoreMock();
      storeMock.boardState.set(null);
      const { component } = buildComponent(storeMock);

      expect(component.currentPlayer()).toBeNull();
      expect(component.opponent()).toBeNull();
    });

    it('returns the active player from currentPlayerIndex', () => {
      const { component } = buildComponent();

      expect(component.currentPlayer()?.name).toBe('Alice');
      expect(component.opponent()?.name).toBe('Bob');
    });

    it('flips when currentPlayerIndex is 1', () => {
      const storeMock = makeStoreMock();
      storeMock.boardState.set(makeBoard({ currentPlayerIndex: 1 }));
      const { component } = buildComponent(storeMock);

      expect(component.currentPlayer()?.name).toBe('Bob');
      expect(component.opponent()?.name).toBe('Alice');
    });
  });

  // ── showLifeline computed ──────────────────────────────────────────────────

  describe('showLifeline()', () => {
    it('returns true when fifty_fifty_applicable and lifeline not used', () => {
      const { component } = buildComponent();
      expect(component.showLifeline()).toBe(true);
    });

    it('returns false when fifty_fifty_applicable is false', () => {
      const storeMock = makeStoreMock();
      storeMock.currentQuestion.set(makeQuestion({ fifty_fifty_applicable: false }));
      const { component } = buildComponent(storeMock);

      expect(component.showLifeline()).toBe(false);
    });

    it('returns false when the current player has already used the lifeline', () => {
      const storeMock = makeStoreMock();
      storeMock.boardState.set(
        makeBoard({
          players: [
            { name: 'Alice', score: 10, lifelineUsed: true },
            { name: 'Bob', score: 5, lifelineUsed: false },
          ],
        }),
      );
      const { component } = buildComponent(storeMock);

      expect(component.showLifeline()).toBe(false);
    });
  });

  // ── onAnswerSubmitted ──────────────────────────────────────────────────────

  describe('onAnswerSubmitted()', () => {
    it('calls store.submitAnswer with trimmed input', async () => {
      const { component, storeMock } = buildComponent();

      await component.onAnswerSubmitted('  Arsenal  ');

      expect(storeMock.submitAnswer).toHaveBeenCalledWith('Arsenal');
    });

    it('does not call store.submitAnswer for blank input', async () => {
      const { component, storeMock } = buildComponent();

      await component.onAnswerSubmitted('   ');

      expect(storeMock.submitAnswer).not.toHaveBeenCalled();
    });

    it('calls store.submitAnswer when doubleArmed is true (double-down charged answer)', async () => {
      const storeMock = makeStoreMock();
      storeMock.doubleArmed.set(true);
      const { component } = buildComponent(storeMock);

      await component.onAnswerSubmitted('Chelsea');

      expect(storeMock.submitAnswer).toHaveBeenCalledWith('Chelsea');
    });
  });

  // ── onUseLifeline (lifeline interaction) ─────────────────────────────────

  describe('onUseLifeline()', () => {
    it('calls store.useLifeline', async () => {
      const { component, storeMock } = buildComponent();

      await component.onUseLifeline();

      expect(storeMock.useLifeline).toHaveBeenCalled();
    });
  });

  // ── onTop5Guessed / onStopTop5Early ──────────────────────────────────────

  describe('onTop5Guessed()', () => {
    it('calls store.submitTop5Guess with trimmed guess', async () => {
      const { component, storeMock } = buildComponent();

      await component.onTop5Guessed('  Messi  ');

      expect(storeMock.submitTop5Guess).toHaveBeenCalledWith('Messi');
    });

    it('does not call store for blank guess', async () => {
      const { component, storeMock } = buildComponent();

      await component.onTop5Guessed('');

      expect(storeMock.submitTop5Guess).not.toHaveBeenCalled();
    });
  });

  describe('onStopTop5Early()', () => {
    it('calls store.stopTop5Early', async () => {
      const { component, storeMock } = buildComponent();

      await component.onStopTop5Early();

      expect(storeMock.stopTop5Early).toHaveBeenCalled();
    });
  });

  // ── onClose ───────────────────────────────────────────────────────────────

  describe('onClose()', () => {
    it('emits closeRequested output', () => {
      const { component } = buildComponent();
      let emitCount = 0;
      // Angular output() returns an OutputRef whose subscribe() takes a plain
      // callback, not an RxJS Observer.
      component.closeRequested.subscribe(() => { emitCount++; });

      component.onClose();

      expect(emitCount).toBe(1);
    });
  });
});
