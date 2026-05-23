/**
 * game.store.spec.ts — characterization tests for GameStore (ngrx/signals store).
 *
 * Strategy:
 *   - GameStore has `withHooks.onInit` that calls `restoreGame(savedGameId)` if
 *     localStorage has STORAGE_KEY set. Every test that does NOT want the
 *     restore-on-init path must clear localStorage BEFORE building the store.
 *   - GameApiService is mocked via a plain object with vi.fn() stubs returning
 *     rxjs `of(...)` / `throwError(...)` so `firstValueFrom` resolves as a
 *     synchronous microtask.
 *   - State is seeded between tests using `patchState` from '@ngrx/signals' —
 *     the only stable external API for writing store state in v20.
 *   - TestBed is reset per test via `afterEach(() => TestBed.resetTestingModule())`.
 *
 * Covered behaviors ([correct]):
 *   1. Initial state
 *   2. selectQuestion — updates currentQuestion signal and clears answer state
 *   3. submitAnswer — score/streak accumulation, error path
 *   4. armDouble / disarmDouble
 *   5. resetGame (abandon) — clears all state + STORAGE_KEY atomically
 *   6. continueToBoard — phase transitions
 *   7. isLocalPlayer
 *   8. Computed signals (accuracy, isFinished, players, currentPlayer)
 *   9. restoreGame via onInit — success path
 *  10. restoreGame direct invocation
 *
 * Covered behaviors ([suspected bug] → .skip):
 *  11. restoreGame clears STORAGE_KEY on ANY failure (not just 24h expiry)
 */

import { TestBed } from '@angular/core/testing';
import { patchState } from '@ngrx/signals';
import { of, throwError } from 'rxjs';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { GameStore } from './game.store';
import { GameApiService, BoardState, Question, AnswerResult } from './game-api.service';

// ---------------------------------------------------------------------------
// Private storage constants (mirror game.store.ts — do not import them)
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'quizball_game_id';

// ---------------------------------------------------------------------------
// Fixture factories
// ---------------------------------------------------------------------------

function makeBoardState(overrides: Partial<BoardState> = {}): BoardState {
  return {
    id: 'game-001',
    status: 'ACTIVE',
    players: [
      { name: 'Alice', score: 0, lifelineUsed: false, doubleUsed: false },
      { name: 'Bob', score: 0, lifelineUsed: false, doubleUsed: false },
    ],
    currentPlayerIndex: 0,
    board: [],
    categories: [],
    ...overrides,
  };
}

function makeQuestion(overrides: Partial<Question> = {}): Question {
  return {
    id: 'q-001',
    category: 'PLAYER',
    difficulty: 'MEDIUM',
    points: 2,
    question_text: 'Who scored a hat-trick in the 2022 World Cup Final?',
    fifty_fifty_applicable: true,
    image_url: null,
    ...overrides,
  };
}

function makeAnswerResult(overrides: Partial<AnswerResult> = {}): AnswerResult {
  return {
    correct: true,
    correct_answer: 'Kylian Mbappé',
    explanation: 'Mbappé scored three goals in the final.',
    points_awarded: 2,
    player_scores: [2, 0],
    lifeline_used: false,
    double_used: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// API mock factory
// ---------------------------------------------------------------------------

function makeGameApiMock(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    createGame: vi.fn().mockReturnValue(of({ game_id: 'game-001', players: [], question_count: 25, status: 'ACTIVE' })),
    getGame: vi.fn().mockReturnValue(of(makeBoardState())),
    getQuestion: vi.fn().mockReturnValue(of(makeQuestion())),
    submitAnswer: vi.fn().mockReturnValue(of(makeAnswerResult())),
    useLifeline: vi.fn().mockReturnValue(of({ options: ['A', 'B'], points_if_correct: 2 })),
    overrideAnswer: vi.fn().mockReturnValue(of(makeAnswerResult())),
    submitTop5Guess: vi.fn().mockReturnValue(of({})),
    stopTop5Early: vi.fn().mockReturnValue(of({})),
    endGame: vi.fn().mockReturnValue(of({ game_id: 'game-001', status: 'FINISHED', final_scores: [3, 1], winner: 'Alice' })),
    reportProblem: vi.fn().mockReturnValue(of(undefined)),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// TestBed helper
// ---------------------------------------------------------------------------

function buildStore(apiMock?: ReturnType<typeof makeGameApiMock>): {
  store: InstanceType<typeof GameStore>;
  api: ReturnType<typeof makeGameApiMock>;
} {
  const api = apiMock ?? makeGameApiMock();

  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: GameApiService, useValue: api },
      GameStore,
    ],
  });

  const store = TestBed.inject(GameStore);
  return { store, api };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Flush all pending microtasks (resolves firstValueFrom chains). */
async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

afterEach(() => {
  localStorage.clear();
  TestBed.resetTestingModule();
});

// ===========================================================================
// 1. Initial state
// ===========================================================================

describe('GameStore — initial state', () => {
  it('starts in setup phase with no gameId or boardState', () => {
    // Arrange — no STORAGE_KEY so onInit is a no-op
    localStorage.clear();
    const { store } = buildStore();

    // Assert
    expect(store.phase()).toBe('setup');
    expect(store.gameId()).toBeNull();
    expect(store.boardState()).toBeNull();
    expect(store.loading()).toBe(false);
    expect(store.error()).toBeNull();
  });

  it('initializes correctAnswers, totalAnswered, and currentStreak to [0,0]', () => {
    localStorage.clear();
    const { store } = buildStore();

    expect(store.correctAnswers()).toEqual([0, 0]);
    expect(store.totalAnswered()).toEqual([0, 0]);
    expect(store.currentStreak()).toEqual([0, 0]);
  });
});

// ===========================================================================
// 2. selectQuestion — updates currentQuestion and clears related state
// ===========================================================================

describe('GameStore — selectQuestion()', () => {
  it('updates currentQuestion and transitions to question phase', async () => {
    // Arrange
    localStorage.clear();
    const question = makeQuestion({ id: 'q-abc', question_text: 'Test question?' });
    const api = makeGameApiMock({ getQuestion: vi.fn().mockReturnValue(of(question)) });
    const { store } = buildStore(api);
    patchState(store, { gameId: 'game-001' });

    // Act
    void store.selectQuestion('q-abc');
    await flushPromises();

    // Assert
    expect(store.currentQuestion()).toMatchObject({ id: 'q-abc', question_text: 'Test question?' });
    expect(store.phase()).toBe('question');
    expect(store.currentQuestionId()).toBe('q-abc');
  });

  it('clears fiftyFiftyOptions, lastResult, and top5State when a new question is selected', async () => {
    // Arrange
    localStorage.clear();
    const api = makeGameApiMock();
    const { store } = buildStore(api);
    // Seed stale state from a prior question
    patchState(store, {
      gameId: 'game-001',
      fiftyFiftyOptions: ['A', 'B'],
      lastResult: makeAnswerResult(),
      top5State: { filledSlots: [], wrongGuesses: [], wrongCount: 0, filledCount: 0, complete: false, won: false },
    });

    // Act
    void store.selectQuestion('q-xyz');
    await flushPromises();

    // Assert
    expect(store.fiftyFiftyOptions()).toBeNull();
    expect(store.lastResult()).toBeNull();
    expect(store.top5State()).toBeNull();
  });

  it('initializes top5State to null for non-TOP_5 categories', async () => {
    // Arrange
    localStorage.clear();
    const question = makeQuestion({ category: 'PLAYER' });
    const api = makeGameApiMock({ getQuestion: vi.fn().mockReturnValue(of(question)) });
    const { store } = buildStore(api);
    patchState(store, { gameId: 'game-001' });

    // Act
    void store.selectQuestion('q-player');
    await flushPromises();

    // Assert
    expect(store.top5State()).toBeNull();
  });

  it('initializes top5State with 5 empty slots for TOP_5 questions', async () => {
    // Arrange
    localStorage.clear();
    const question = makeQuestion({ category: 'TOP_5' });
    const api = makeGameApiMock({ getQuestion: vi.fn().mockReturnValue(of(question)) });
    const { store } = buildStore(api);
    patchState(store, { gameId: 'game-001' });

    // Act
    void store.selectQuestion('q-top5');
    await flushPromises();

    // Assert
    const top5 = store.top5State();
    expect(top5).not.toBeNull();
    expect(top5!.filledSlots).toHaveLength(5);
    expect(top5!.filledSlots.every((s) => s === null)).toBe(true);
    expect(top5!.wrongCount).toBe(0);
    expect(top5!.complete).toBe(false);
    expect(top5!.won).toBe(false);
  });

  it('does nothing when gameId is null', async () => {
    // Arrange
    localStorage.clear();
    const api = makeGameApiMock();
    const { store } = buildStore(api);
    // gameId is null by default

    // Act
    void store.selectQuestion('q-no-game');
    await flushPromises();

    // Assert — API should not be called, state unchanged
    expect(api.getQuestion).not.toHaveBeenCalled();
    expect(store.currentQuestion()).toBeNull();
  });
});

// ===========================================================================
// 3. submitAnswer — score accumulation and error path
// ===========================================================================

describe('GameStore — submitAnswer() score accumulation', () => {
  it('increments correctAnswers[0] and totalAnswered[0] on a correct answer by player 0', async () => {
    // Arrange
    localStorage.clear();
    const board = makeBoardState({ currentPlayerIndex: 0 });
    const result = makeAnswerResult({ correct: true });
    const api = makeGameApiMock({
      getGame: vi.fn().mockReturnValue(of(board)),
      submitAnswer: vi.fn().mockReturnValue(of(result)),
    });
    const { store } = buildStore(api);
    patchState(store, { gameId: 'game-001', boardState: board, currentQuestionId: 'q-001' });

    // Act
    void store.submitAnswer('Mbappé');
    await flushPromises();

    // Assert
    expect(store.correctAnswers()).toEqual([1, 0]);
    expect(store.totalAnswered()).toEqual([1, 0]);
    expect(store.currentStreak()).toEqual([1, 0]);
  });

  it('increments totalAnswered but NOT correctAnswers on an incorrect answer', async () => {
    // Arrange
    localStorage.clear();
    const board = makeBoardState({ currentPlayerIndex: 0 });
    const result = makeAnswerResult({ correct: false });
    const api = makeGameApiMock({
      getGame: vi.fn().mockReturnValue(of(board)),
      submitAnswer: vi.fn().mockReturnValue(of(result)),
    });
    const { store } = buildStore(api);
    patchState(store, { gameId: 'game-001', boardState: board, currentQuestionId: 'q-001' });

    // Act
    void store.submitAnswer('Wrong');
    await flushPromises();

    // Assert
    expect(store.correctAnswers()).toEqual([0, 0]);
    expect(store.totalAnswered()).toEqual([1, 0]);
    expect(store.currentStreak()).toEqual([0, 0]);
  });

  it('resets streak to 0 for the current player after an incorrect answer', async () => {
    // Arrange — player 1 had a prior streak of 2
    localStorage.clear();
    const board = makeBoardState({ currentPlayerIndex: 1 });
    const result = makeAnswerResult({ correct: false });
    const api = makeGameApiMock({
      getGame: vi.fn().mockReturnValue(of(board)),
      submitAnswer: vi.fn().mockReturnValue(of(result)),
    });
    const { store } = buildStore(api);
    patchState(store, {
      gameId: 'game-001',
      boardState: board,
      currentQuestionId: 'q-001',
      currentStreak: [3, 2],
    });

    // Act
    void store.submitAnswer('Wrong');
    await flushPromises();

    // Assert — only player 1's streak resets; player 0's is untouched
    expect(store.currentStreak()).toEqual([3, 0]);
  });

  it('accumulates score correctly across two consecutive correct answers for the same player', async () => {
    // Arrange
    localStorage.clear();
    const board = makeBoardState({ currentPlayerIndex: 0 });
    const api = makeGameApiMock({
      getGame: vi.fn().mockReturnValue(of(board)),
      submitAnswer: vi.fn()
        .mockReturnValueOnce(of(makeAnswerResult({ correct: true })))
        .mockReturnValueOnce(of(makeAnswerResult({ correct: true }))),
    });
    const { store } = buildStore(api);
    patchState(store, { gameId: 'game-001', boardState: board, currentQuestionId: 'q-001' });

    // Act
    void store.submitAnswer('A1');
    await flushPromises();

    void store.submitAnswer('A2');
    await flushPromises();

    // Assert
    expect(store.correctAnswers()).toEqual([2, 0]);
    expect(store.totalAnswered()).toEqual([2, 0]);
    expect(store.currentStreak()).toEqual([2, 0]);
  });

  it('transitions phase to result and disarms double after a successful submitAnswer', async () => {
    // Arrange
    localStorage.clear();
    const board = makeBoardState({ currentPlayerIndex: 0 });
    const api = makeGameApiMock({
      getGame: vi.fn().mockReturnValue(of(board)),
      submitAnswer: vi.fn().mockReturnValue(of(makeAnswerResult())),
    });
    const { store } = buildStore(api);
    patchState(store, { gameId: 'game-001', boardState: board, currentQuestionId: 'q-001', doubleArmed: true });

    // Act
    void store.submitAnswer('Answer');
    await flushPromises();

    // Assert
    expect(store.phase()).toBe('result');
    expect(store.lastResult()).not.toBeNull();
    expect(store.doubleArmed()).toBe(false);
  });

  it('returns null and sets error message when the API call fails', async () => {
    // Arrange
    localStorage.clear();
    const board = makeBoardState({ currentPlayerIndex: 0 });
    const api = makeGameApiMock({
      submitAnswer: vi.fn().mockReturnValue(throwError(() => new Error('network error'))),
    });
    const { store } = buildStore(api);
    patchState(store, { gameId: 'game-001', boardState: board, currentQuestionId: 'q-001' });

    // Act
    const resultPromise = store.submitAnswer('Answer');
    await flushPromises();
    const value = await resultPromise;

    // Assert
    expect(value).toBeNull();
    expect(store.error()).toBe('Failed to submit answer');
  });

  it('returns null immediately when gameId is null (guard condition)', async () => {
    // Arrange
    localStorage.clear();
    const { store } = buildStore();
    // gameId is null by default

    // Act
    const result = await store.submitAnswer('anything');

    // Assert
    expect(result).toBeNull();
  });
});

// ===========================================================================
// 4. armDouble / disarmDouble
// ===========================================================================

describe('GameStore — armDouble() / disarmDouble()', () => {
  it('armDouble() sets doubleArmed to true', () => {
    // Arrange
    localStorage.clear();
    const { store } = buildStore();

    // Act
    store.armDouble();

    // Assert
    expect(store.doubleArmed()).toBe(true);
  });

  it('disarmDouble() sets doubleArmed back to false', () => {
    // Arrange
    localStorage.clear();
    const { store } = buildStore();
    store.armDouble();

    // Act
    store.disarmDouble();

    // Assert
    expect(store.doubleArmed()).toBe(false);
  });

  it('doubleArmed starts as false before arming', () => {
    // Arrange
    localStorage.clear();
    const { store } = buildStore();

    // Assert
    expect(store.doubleArmed()).toBe(false);
  });
});

// ===========================================================================
// 5. resetGame — clears all state and STORAGE_KEY atomically
// ===========================================================================

describe('GameStore — resetGame() (abandon flow)', () => {
  it('resets all state signals to their initial values', () => {
    // Arrange — inject store first (no STORAGE_KEY), then set it
    localStorage.clear();
    const { store } = buildStore();
    localStorage.setItem(STORAGE_KEY, 'game-to-abandon');
    patchState(store, {
      gameId: 'game-to-abandon',
      boardState: makeBoardState(),
      phase: 'board',
      currentQuestion: makeQuestion(),
      currentQuestionId: 'q-001',
      lastResult: makeAnswerResult(),
      correctAnswers: [3, 2],
      totalAnswered: [4, 3],
      currentStreak: [2, 1],
      doubleArmed: true,
      error: 'some error',
    });

    // Act
    store.resetGame();

    // Assert — full reset
    expect(store.gameId()).toBeNull();
    expect(store.boardState()).toBeNull();
    expect(store.phase()).toBe('setup');
    expect(store.loading()).toBe(false);
    expect(store.error()).toBeNull();
    expect(store.currentQuestion()).toBeNull();
    expect(store.currentQuestionId()).toBeNull();
    expect(store.lastResult()).toBeNull();
    expect(store.correctAnswers()).toEqual([0, 0]);
    expect(store.totalAnswered()).toEqual([0, 0]);
    expect(store.currentStreak()).toEqual([0, 0]);
    expect(store.doubleArmed()).toBe(false);
    expect(store.fiftyFiftyOptions()).toBeNull();
  });

  it('removes STORAGE_KEY from localStorage when resetGame() is called', () => {
    // Arrange
    localStorage.clear();
    const { store } = buildStore();
    localStorage.setItem(STORAGE_KEY, 'game-to-abandon');

    // Act
    store.resetGame();

    // Assert — storage cleared atomically with state
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('resetGame() is idempotent — calling twice leaves state clean and does not throw', () => {
    // Arrange
    localStorage.clear();
    const { store } = buildStore();
    localStorage.setItem(STORAGE_KEY, 'game-x');

    // Act
    expect(() => {
      store.resetGame();
      store.resetGame();
    }).not.toThrow();

    // Assert
    expect(store.gameId()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

// ===========================================================================
// 6. continueToBoard
// ===========================================================================

describe('GameStore — continueToBoard()', () => {
  it('transitions to board phase when boardState.status is ACTIVE', () => {
    // Arrange
    localStorage.clear();
    const { store } = buildStore();
    patchState(store, { boardState: makeBoardState({ status: 'ACTIVE' }) });

    // Act
    store.continueToBoard();

    // Assert
    expect(store.phase()).toBe('board');
    expect(store.currentQuestion()).toBeNull();
    expect(store.lastResult()).toBeNull();
    expect(store.fiftyFiftyOptions()).toBeNull();
    expect(store.top5State()).toBeNull();
  });

  it('transitions to finished phase when boardState.status is FINISHED', () => {
    // Arrange
    localStorage.clear();
    const { store } = buildStore();
    patchState(store, { boardState: makeBoardState({ status: 'FINISHED' }) });

    // Act
    store.continueToBoard();

    // Assert
    expect(store.phase()).toBe('finished');
    expect(store.currentQuestion()).toBeNull();
  });

  it('transitions to board phase when boardState is null', () => {
    // Arrange — boardState is null (status check returns undefined, falsy)
    localStorage.clear();
    const { store } = buildStore();
    // boardState is null by default

    // Act
    store.continueToBoard();

    // Assert — null boardState → board phase (else branch)
    expect(store.phase()).toBe('board');
  });
});

// ===========================================================================
// 7. isLocalPlayer
// ===========================================================================

describe('GameStore — isLocalPlayer()', () => {
  it('returns true for any player index — hot-seat game, all players are local', () => {
    // Arrange
    localStorage.clear();
    const { store } = buildStore();

    // Assert — both canonical indices and out-of-bounds
    expect(store.isLocalPlayer(0)).toBe(true);
    expect(store.isLocalPlayer(1)).toBe(true);
  });
});

// ===========================================================================
// 8. Computed signals
// ===========================================================================

describe('GameStore — computed signals', () => {
  describe('accuracy', () => {
    it('returns [0,0] when totalAnswered is [0,0] (no division by zero)', () => {
      // Arrange
      localStorage.clear();
      const { store } = buildStore();

      // Assert
      expect(store.accuracy()).toEqual([0, 0]);
    });

    it('rounds 2-correct-out-of-3 to 67% (rounds to nearest integer)', async () => {
      // Arrange
      localStorage.clear();
      const board = makeBoardState({ currentPlayerIndex: 0 });
      const api = makeGameApiMock({
        getGame: vi.fn().mockReturnValue(of(board)),
        submitAnswer: vi.fn()
          .mockReturnValueOnce(of(makeAnswerResult({ correct: true })))
          .mockReturnValueOnce(of(makeAnswerResult({ correct: false })))
          .mockReturnValueOnce(of(makeAnswerResult({ correct: true }))),
      });
      const { store } = buildStore(api);
      patchState(store, { gameId: 'game-001', boardState: board, currentQuestionId: 'q-001' });

      // Act — 2 correct out of 3 answers
      void store.submitAnswer('A1');
      await flushPromises();
      void store.submitAnswer('A2');
      await flushPromises();
      void store.submitAnswer('A3');
      await flushPromises();

      // Assert — 2/3 = 66.67% → Math.round → 67
      expect(store.accuracy()[0]).toBe(67);
    });
  });

  describe('isFinished', () => {
    it('is true when boardState.status is FINISHED', () => {
      // Arrange
      localStorage.clear();
      const { store } = buildStore();
      patchState(store, { boardState: makeBoardState({ status: 'FINISHED' }) });

      // Assert
      expect(store.isFinished()).toBe(true);
    });

    it('is true when phase is finished (regardless of boardState)', () => {
      // Arrange
      localStorage.clear();
      const { store } = buildStore();
      patchState(store, { phase: 'finished' });

      // Assert
      expect(store.isFinished()).toBe(true);
    });

    it('is false in the initial setup phase with no boardState', () => {
      // Arrange
      localStorage.clear();
      const { store } = buildStore();

      // Assert
      expect(store.isFinished()).toBe(false);
    });
  });

  describe('players', () => {
    it('returns empty array when boardState is null', () => {
      // Arrange
      localStorage.clear();
      const { store } = buildStore();

      // Assert
      expect(store.players()).toEqual([]);
    });

    it('returns players array from boardState', () => {
      // Arrange
      localStorage.clear();
      const { store } = buildStore();
      patchState(store, { boardState: makeBoardState() });

      // Assert
      expect(store.players()).toHaveLength(2);
      expect(store.players()[0].name).toBe('Alice');
      expect(store.players()[1].name).toBe('Bob');
    });
  });

  describe('currentPlayer', () => {
    it('returns null when boardState is null', () => {
      // Arrange
      localStorage.clear();
      const { store } = buildStore();

      // Assert
      expect(store.currentPlayer()).toBeNull();
    });

    it('returns the player at currentPlayerIndex', () => {
      // Arrange
      localStorage.clear();
      const { store } = buildStore();
      patchState(store, { boardState: makeBoardState({ currentPlayerIndex: 1 }) });

      // Assert — currentPlayerIndex is 1 → Bob
      expect(store.currentPlayer()?.name).toBe('Bob');
    });
  });
});

// ===========================================================================
// 9. restoreGame — success path via onInit
// ===========================================================================

describe('GameStore — restoreGame() success path via onInit', () => {
  it('rehydrates gameId and boardState when STORAGE_KEY is present at injection time', async () => {
    // Arrange — set STORAGE_KEY before injecting so onInit fires restoreGame
    localStorage.clear();
    const savedGameId = 'restored-game-123';
    localStorage.setItem(STORAGE_KEY, savedGameId);

    const board = makeBoardState({ id: savedGameId, status: 'ACTIVE' });
    const api = makeGameApiMock({ getGame: vi.fn().mockReturnValue(of(board)) });
    const { store } = buildStore(api);

    // Act — flush the async onInit → restoreGame → firstValueFrom chain
    await flushPromises();

    // Assert
    expect(api.getGame).toHaveBeenCalledWith(savedGameId);
    expect(store.gameId()).toBe(savedGameId);
    expect(store.boardState()).toMatchObject({ id: savedGameId, status: 'ACTIVE' });
    expect(store.phase()).toBe('board');
    expect(store.loading()).toBe(false);
  });

  it('sets phase to finished when restoring a FINISHED game', async () => {
    // Arrange
    localStorage.clear();
    localStorage.setItem(STORAGE_KEY, 'finished-game-456');
    const finishedBoard = makeBoardState({ status: 'FINISHED' });
    const api = makeGameApiMock({ getGame: vi.fn().mockReturnValue(of(finishedBoard)) });
    const { store } = buildStore(api);

    // Act
    await flushPromises();

    // Assert
    expect(store.phase()).toBe('finished');
  });

  it('resets correctAnswers, totalAnswered, and currentStreak to [0,0] on restore', async () => {
    // Arrange
    localStorage.clear();
    localStorage.setItem(STORAGE_KEY, 'game-restore-stats');
    const api = makeGameApiMock({ getGame: vi.fn().mockReturnValue(of(makeBoardState())) });
    const { store } = buildStore(api);

    // Act
    await flushPromises();

    // Assert — session-local stats always start at zero on restore
    expect(store.correctAnswers()).toEqual([0, 0]);
    expect(store.totalAnswered()).toEqual([0, 0]);
    expect(store.currentStreak()).toEqual([0, 0]);
  });

  it('does not call api.getGame when STORAGE_KEY is absent at init', async () => {
    // Arrange
    localStorage.clear();
    const api = makeGameApiMock();
    const { store } = buildStore(api);

    // Act
    await flushPromises();

    // Assert — onInit was a no-op; no API call made
    expect(api.getGame).not.toHaveBeenCalled();
    expect(store.phase()).toBe('setup');
  });
});

// ===========================================================================
// 10. restoreGame direct invocation
// ===========================================================================

describe('GameStore — restoreGame() direct invocation', () => {
  it('calls api.getGame with the provided gameId', async () => {
    // Arrange
    localStorage.clear();
    const api = makeGameApiMock({ getGame: vi.fn().mockReturnValue(of(makeBoardState())) });
    const { store } = buildStore(api);

    // Act
    void store.restoreGame('game-direct-001');
    await flushPromises();

    // Assert
    expect(api.getGame).toHaveBeenCalledWith('game-direct-001');
    expect(store.gameId()).toBe('game-direct-001');
    expect(store.phase()).toBe('board');
  });

  it('sets phase to loading while the API call is in flight', () => {
    // Arrange — use a never-resolving observable to freeze in-flight state
    localStorage.clear();
    const { Observable } = require('rxjs');
    const api = makeGameApiMock({
      getGame: vi.fn().mockReturnValue(new Observable(() => { /* never emits */ })),
    });
    const { store } = buildStore(api);

    // Act
    void store.restoreGame('game-in-flight');
    // Do NOT flush — check loading state while in flight

    // Assert
    expect(store.loading()).toBe(true);
    expect(store.phase()).toBe('loading');
  });
});

// ===========================================================================
// 11. [suspected bug] restoreGame destroys STORAGE_KEY on any API failure
// ===========================================================================

describe.skip('GameStore — restoreGame() transient failure bug', () => {
  it('should NOT remove STORAGE_KEY when API returns a transient 5xx error — currently removes it on any failure', async () => {
    // FIXME(tdd-rollout): restoreGame should not destroy storage on transient
    // API failure — see tdd-rollout-inventory.md §game.store.ts [suspected bug].
    //
    // Current behavior (bug): ANY error in the catch block calls
    //   localStorage.removeItem(STORAGE_KEY)
    // This is correct for 404/410 (game expired after 24h TTL), but WRONG
    // for 5xx / network timeout: the user loses their active game on a
    // momentary network blip with no opportunity to retry.
    //
    // Proposed fix: distinguish HTTP 404/410 (expired → clear STORAGE_KEY)
    // from 5xx/timeout (transient → leave STORAGE_KEY intact so the next
    // app boot can retry the restore).
    //
    // This test asserts the DESIRED (post-fix) behavior.
    // It currently FAILS because the implementation clears on any error.

    localStorage.clear();
    const savedGameId = 'in-flight-game';
    localStorage.setItem(STORAGE_KEY, savedGameId);

    const api = makeGameApiMock({
      getGame: vi.fn().mockReturnValue(
        throwError(() => ({ status: 500, message: 'Internal Server Error' })),
      ),
    });
    const { store } = buildStore(api);

    // Act — restoreGame fires via onInit; flush the error path
    await flushPromises();

    // Assert — STORAGE_KEY should survive a transient failure (FAILS today)
    expect(localStorage.getItem(STORAGE_KEY)).toBe(savedGameId);
    // Current actual behavior: localStorage.getItem(STORAGE_KEY) === null
    expect(store.phase()).toBe('setup'); // even correct behavior lands here after error
  });
});
