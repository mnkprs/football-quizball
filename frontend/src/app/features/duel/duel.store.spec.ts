/**
 * DuelStore — characterization specs.
 *
 * Covers: derivePhase table, all public methods (success + failure paths),
 * and sessionXpGained accumulation.
 * Realtime lifecycle + reset() cleanup live in duel.store.realtime.spec.ts.
 *
 * Test runner: Vitest (globals: true — no imports needed for describe/it/expect/vi).
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Observable, of, throwError } from 'rxjs';
import { DuelStore } from './duel.store';
import { DuelApiService, DuelGameType, DuelPublicView, DuelAnswerResult } from './duel-api.service';
import { AuthService } from '../../core/auth.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Minimal DuelPublicView fixture. Override fields as needed. */
function makeView(partial: Partial<DuelPublicView> = {}): DuelPublicView {
  return {
    id: 'game-1',
    status: 'active',
    inviteCode: null,
    myRole: 'host',
    myUserId: 'user-1',
    hostUsername: 'alice',
    guestUsername: 'bob',
    scores: { host: 0, guest: 0 },
    currentQuestion: null,
    currentQuestionIndex: 0,
    questionResults: [],
    hostReady: false,
    guestReady: false,
    gameType: 'standard',
    questionStartedAt: null,
    questionTimeMs: 30000,
    serverNow: new Date().toISOString(),
    ...partial,
  };
}

/** Minimal DuelAnswerResult fixture. */
function makeAnswerResult(partial: Partial<DuelAnswerResult> = {}): DuelAnswerResult {
  return {
    correct: false,
    lostRace: false,
    xp: { xp_gained: 10, total_xp: 100, level: 5, leveled_up: false },
    ...partial,
  };
}

/** Build a Supabase channel mock with the fluent chain expected by subscribeRealtime. */
function makeChannelMock() {
  const channelMock = {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  };
  return channelMock;
}

/** Build the full mock for AuthService, with a replaceable supabaseClient. */
function makeAuthMock(channelMock = makeChannelMock()) {
  const supabaseClient = {
    channel: vi.fn().mockReturnValue(channelMock),
    removeChannel: vi.fn(),
  };
  return {
    authMock: {
      user: signal({ id: 'user-1' }),
      supabaseClient,
    },
    channelMock,
    supabaseClient,
  };
}

/** Build the DuelApiService mock with vi.fn() stubs for every method the store uses. */
function makeApiMock(defaultView: DuelPublicView = makeView()) {
  return {
    getGame: vi.fn<[gameId: string], Observable<DuelPublicView>>().mockReturnValue(of(defaultView)),
    createGame: vi.fn<[gameType?: DuelGameType], Observable<DuelPublicView>>().mockReturnValue(of(defaultView)),
    joinByCode: vi.fn<[inviteCode: string, gameType?: DuelGameType], Observable<DuelPublicView>>().mockReturnValue(of(defaultView)),
    joinQueue: vi.fn<[gameType?: DuelGameType], Observable<DuelPublicView>>().mockReturnValue(of(defaultView)),
    markReady: vi.fn<[gameId: string], Observable<DuelPublicView>>().mockReturnValue(of(defaultView)),
    submitAnswer: vi.fn().mockReturnValue(of(makeAnswerResult())),
    abandonGame: vi.fn().mockReturnValue(of({ ok: true })),
    timeoutQuestion: vi.fn().mockReturnValue(of({ ok: true })),
  };
}

/** Configure TestBed and return an injected DuelStore instance. */
function buildStore(apiMock: ReturnType<typeof makeApiMock>, authMock: object) {
  TestBed.configureTestingModule({
    providers: [
      DuelStore,
      { provide: DuelApiService, useValue: apiMock },
      { provide: AuthService, useValue: authMock },
    ],
  });
  return TestBed.inject(DuelStore);
}

// ---------------------------------------------------------------------------
// derivePhase — table-driven via loadGame (the cleanest observable path)
// ---------------------------------------------------------------------------

describe('DuelStore — derivePhase (via loadGame)', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('status=waiting, guestUsername=null → phase=waiting', async () => {
    // Arrange
    const view = makeView({ status: 'waiting', guestUsername: null });
    const api = makeApiMock(view);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    await store.loadGame('game-1');

    // Assert
    expect(store.phase()).toBe('waiting');
  });

  it('status=waiting, guestUsername set → phase=ready-up', async () => {
    // Arrange
    const view = makeView({ status: 'waiting', guestUsername: 'opponent' });
    const api = makeApiMock(view);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    await store.loadGame('game-1');

    // Assert
    expect(store.phase()).toBe('ready-up');
  });

  it('status=reserved → phase=waiting (transient queue window)', async () => {
    // Arrange — hard-refresh during 10s tap-to-enter window
    const view = makeView({ status: 'reserved', guestUsername: 'opponent' });
    const api = makeApiMock(view);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    await store.loadGame('game-1');

    // Assert
    expect(store.phase()).toBe('waiting');
  });

  it('status=active → phase=active', async () => {
    // Arrange
    const view = makeView({ status: 'active' });
    const api = makeApiMock(view);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    await store.loadGame('game-1');

    // Assert
    expect(store.phase()).toBe('active');
  });

  it('status=finished → phase=finished', async () => {
    // Arrange
    const view = makeView({ status: 'finished' });
    const api = makeApiMock(view);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    await store.loadGame('game-1');

    // Assert
    expect(store.phase()).toBe('finished');
  });

  it('status=abandoned → phase=finished', async () => {
    // Arrange
    const view = makeView({ status: 'abandoned' });
    const api = makeApiMock(view);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    await store.loadGame('game-1');

    // Assert
    expect(store.phase()).toBe('finished');
  });
});

// ---------------------------------------------------------------------------
// loadGame
// ---------------------------------------------------------------------------

describe('DuelStore — loadGame()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('success: patches gameView, loading=false, derived phase, gameId, myUserId', async () => {
    // Arrange
    const view = makeView({ id: 'g-42', status: 'active' });
    const api = makeApiMock(view);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    await store.loadGame('g-42');

    // Assert
    expect(store.gameView()).toEqual(view);
    expect(store.loading()).toBe(false);
    expect(store.phase()).toBe('active');
    expect(store.gameId()).toBe('g-42');
    expect(store.myUserId()).toBe('user-1');
    expect(store.error()).toBeNull();
  });

  it('failure: sets loading=false and error message', async () => {
    // Arrange
    const api = makeApiMock();
    api.getGame.mockReturnValue(throwError(() => new Error('Network error')));
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    await store.loadGame('g-bad');

    // Assert
    expect(store.loading()).toBe(false);
    expect(store.error()).toBe('Failed to load duel');
    expect(store.gameView()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// createGame
// ---------------------------------------------------------------------------

describe('DuelStore — createGame()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('success: returns game id and sets phase=waiting', async () => {
    // Arrange
    const view = makeView({ id: 'new-game', status: 'waiting', guestUsername: null });
    const api = makeApiMock(view);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    const result = await store.createGame();

    // Assert
    expect(result).toBe('new-game');
    expect(store.phase()).toBe('waiting');
    expect(store.gameId()).toBe('new-game');
    expect(store.loading()).toBe(false);
  });

  it('success with gameType: passes gameType to api.createGame', async () => {
    // Arrange
    const view = makeView({ id: 'logo-game' });
    const api = makeApiMock(view);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    await store.createGame('logo');

    // Assert
    expect(api.createGame).toHaveBeenCalledWith('logo');
  });

  it('failure: sets error and returns null', async () => {
    // Arrange
    const api = makeApiMock();
    api.createGame.mockReturnValue(throwError(() => new Error('Server error')));
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    const result = await store.createGame();

    // Assert
    expect(result).toBeNull();
    expect(store.error()).toBe('Failed to create duel');
    expect(store.loading()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// joinByCode
// ---------------------------------------------------------------------------

describe('DuelStore — joinByCode()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('success: returns id and sets phase via derivePhase', async () => {
    // Arrange
    const view = makeView({ id: 'joined-game', status: 'waiting', guestUsername: 'me' });
    const api = makeApiMock(view);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    const result = await store.joinByCode('ABC123');

    // Assert
    expect(result).toBe('joined-game');
    expect(store.phase()).toBe('ready-up'); // waiting + guestUsername set
    expect(store.gameId()).toBe('joined-game');
    expect(store.loading()).toBe(false);
  });

  it('failure: sets error=Invalid invite code and returns null', async () => {
    // Arrange
    const api = makeApiMock();
    api.joinByCode.mockReturnValue(throwError(() => new Error('Not found')));
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    const result = await store.joinByCode('BAD-CODE');

    // Assert
    expect(result).toBeNull();
    expect(store.error()).toBe('Invalid invite code');
    expect(store.loading()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// joinQueue
// ---------------------------------------------------------------------------

describe('DuelStore — joinQueue()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('success: returns id and sets phase via derivePhase', async () => {
    // Arrange
    const view = makeView({ id: 'queue-game', status: 'waiting', guestUsername: null });
    const api = makeApiMock(view);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    const result = await store.joinQueue();

    // Assert
    expect(result).toBe('queue-game');
    expect(store.phase()).toBe('waiting');
    expect(store.loading()).toBe(false);
  });

  it('failure: sets error=Failed to join queue and returns null', async () => {
    // Arrange
    const api = makeApiMock();
    api.joinQueue.mockReturnValue(throwError(() => new Error('Server error')));
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    const result = await store.joinQueue();

    // Assert
    expect(result).toBeNull();
    expect(store.error()).toBe('Failed to join queue');
    expect(store.loading()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// markReady
// ---------------------------------------------------------------------------

describe('DuelStore — markReady()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('success: patches gameView and derived phase', async () => {
    // Arrange
    const activeView = makeView({ status: 'active' });
    const api = makeApiMock(activeView);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Prime gameId so markReady doesn't bail
    await store.createGame();

    // markReady returns an active view (both players pressed ready)
    api.markReady.mockReturnValue(of(activeView));

    // Act
    await store.markReady();

    // Assert
    expect(store.gameView()).toEqual(activeView);
    expect(store.phase()).toBe('active');
  });

  it('failure: sets error', async () => {
    // Arrange
    const api = makeApiMock();
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Set gameId first
    await store.createGame();

    api.markReady.mockReturnValue(throwError(() => new Error('Conflict')));

    // Act
    await store.markReady();

    // Assert
    expect(store.error()).toBe('Failed to mark ready');
  });

  it('no-ops when gameId is null', async () => {
    // Arrange
    const api = makeApiMock();
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act — gameId is null (fresh store)
    await store.markReady();

    // Assert — api never called
    expect(api.markReady).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// submitAnswer
// ---------------------------------------------------------------------------

describe('DuelStore — submitAnswer()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('correct + not lostRace: sets phase=answered and accumulates xp', async () => {
    // Arrange
    const activeView = makeView({ status: 'active' });
    const api = makeApiMock(activeView);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Prime store to active phase so we can observe the phase change
    await store.loadGame('game-1');

    const result = makeAnswerResult({ correct: true, lostRace: false, xp: { xp_gained: 25, total_xp: 125, level: 5, leveled_up: false } });
    api.submitAnswer.mockReturnValue(of(result));

    // Act
    await store.submitAnswer('correct-answer');

    // Assert
    expect(store.phase()).toBe('answered');
    expect(store.sessionXpGained()).toBe(25);
    expect(store.submitting()).toBe(false);
    expect(store.lastAnswerResult()).toEqual(result);
  });

  it('correct + lostRace: does NOT set phase=answered but still accumulates xp', async () => {
    // Arrange
    const activeView = makeView({ status: 'active' });
    const api = makeApiMock(activeView);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    await store.loadGame('game-1');
    expect(store.phase()).toBe('active'); // confirm starting phase

    const result = makeAnswerResult({ correct: true, lostRace: true, xp: { xp_gained: 15, total_xp: 115, level: 5, leveled_up: false } });
    api.submitAnswer.mockReturnValue(of(result));

    // Act
    await store.submitAnswer('correct-answer');

    // Assert — phase stays 'active', NOT 'answered'
    expect(store.phase()).toBe('active');
    expect(store.sessionXpGained()).toBe(15);
    expect(store.lastAnswerResult()).toEqual(result);
  });

  it('wrong answer: does NOT set phase=answered but still accumulates xp', async () => {
    // Arrange
    const activeView = makeView({ status: 'active' });
    const api = makeApiMock(activeView);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    await store.loadGame('game-1');
    expect(store.phase()).toBe('active');

    const result = makeAnswerResult({ correct: false, lostRace: false, xp: { xp_gained: 5, total_xp: 105, level: 5, leveled_up: false } });
    api.submitAnswer.mockReturnValue(of(result));

    // Act
    await store.submitAnswer('wrong-answer');

    // Assert
    expect(store.phase()).toBe('active');
    expect(store.sessionXpGained()).toBe(5);
  });

  it('failure: sets error and clears submitting', async () => {
    // Arrange
    const activeView = makeView({ status: 'active' });
    const api = makeApiMock(activeView);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    await store.createGame();
    api.submitAnswer.mockReturnValue(throwError(() => new Error('Network error')));

    // Act
    const result = await store.submitAnswer('some-answer');

    // Assert
    expect(result).toBeNull();
    expect(store.error()).toBe('Failed to submit answer');
    expect(store.submitting()).toBe(false);
  });

  it('no-ops when gameId is null — returns null without calling api', async () => {
    // Arrange
    const api = makeApiMock();
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act — fresh store, gameId is null
    const result = await store.submitAnswer('any');

    // Assert
    expect(result).toBeNull();
    expect(api.submitAnswer).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// sessionXpGained accumulation across multiple calls
// ---------------------------------------------------------------------------

describe('DuelStore — sessionXpGained accumulation', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('accumulates xp_gained across multiple submitAnswer calls', async () => {
    // Arrange
    const activeView = makeView({ status: 'active' });
    const api = makeApiMock(activeView);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    await store.createGame(); // prime gameId

    // Act — three answers with different XP values
    api.submitAnswer.mockReturnValueOnce(of(makeAnswerResult({ xp: { xp_gained: 10, total_xp: 110, level: 5, leveled_up: false } })));
    await store.submitAnswer('a1');

    api.submitAnswer.mockReturnValueOnce(of(makeAnswerResult({ xp: { xp_gained: 20, total_xp: 130, level: 5, leveled_up: false } })));
    await store.submitAnswer('a2');

    api.submitAnswer.mockReturnValueOnce(of(makeAnswerResult({ xp: { xp_gained: 5, total_xp: 135, level: 5, leveled_up: false } })));
    await store.submitAnswer('a3');

    // Assert — total = 10 + 20 + 5 = 35
    expect(store.sessionXpGained()).toBe(35);
  });

  it('treats missing xp field as 0 gain (defensive)', async () => {
    // Arrange
    const activeView = makeView({ status: 'active' });
    const api = makeApiMock(activeView);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    await store.createGame();

    // Result with no xp field
    api.submitAnswer.mockReturnValue(of({ correct: false } as DuelAnswerResult));

    // Act
    await store.submitAnswer('a1');

    // Assert
    expect(store.sessionXpGained()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// abandonGame
// ---------------------------------------------------------------------------

describe('DuelStore — abandonGame()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('success: sets phase=finished', async () => {
    // Arrange
    const api = makeApiMock();
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    await store.createGame();

    // Act
    await store.abandonGame();

    // Assert
    expect(store.phase()).toBe('finished');
  });

  it('no-ops when gameId is null', async () => {
    // Arrange
    const api = makeApiMock();
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    await store.abandonGame();

    // Assert — api never called
    expect(api.abandonGame).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// timeoutQuestion (fire-and-forget)
// ---------------------------------------------------------------------------

describe('DuelStore — timeoutQuestion()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('calls api.timeoutQuestion with correct args', async () => {
    // Arrange
    const api = makeApiMock();
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    const id = await store.createGame();

    // Act
    await store.timeoutQuestion(3);

    // Assert
    expect(api.timeoutQuestion).toHaveBeenCalledWith(id, 3);
  });

  it('silent on error — does not set store error', async () => {
    // Arrange
    const api = makeApiMock();
    api.timeoutQuestion.mockReturnValue(throwError(() => new Error('Timeout network error')));
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    await store.createGame();

    // Act — should not throw
    await expect(store.timeoutQuestion(0)).resolves.toBeUndefined();

    // Assert — error state untouched
    expect(store.error()).toBeNull();
  });

  it('no-ops when gameId is null', async () => {
    // Arrange
    const api = makeApiMock();
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act
    await store.timeoutQuestion(0);

    // Assert
    expect(api.timeoutQuestion).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// clearAnsweredPhase
// ---------------------------------------------------------------------------

describe('DuelStore — clearAnsweredPhase()', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('resets phase via derivePhase and clears lastAnswerResult', async () => {
    // Arrange — set up an active game and put the store in 'answered' phase
    const activeView = makeView({ status: 'active' });
    const api = makeApiMock(activeView);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    await store.loadGame('game-1');

    // Force answered phase via a correct answer
    const correctResult = makeAnswerResult({ correct: true, lostRace: false });
    api.submitAnswer.mockReturnValue(of(correctResult));
    await store.submitAnswer('correct');

    expect(store.phase()).toBe('answered');
    expect(store.lastAnswerResult()).toEqual(correctResult);

    // Act
    store.clearAnsweredPhase();

    // Assert — phase re-derived from current view (active), lastAnswerResult cleared
    expect(store.phase()).toBe('active');
    expect(store.lastAnswerResult()).toBeNull();
  });

  it('no-ops gracefully when gameView is null', () => {
    // Arrange — fresh store with no gameView
    const api = makeApiMock();
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    // Act — should not throw
    expect(() => store.clearAnsweredPhase()).not.toThrow();
  });
});

