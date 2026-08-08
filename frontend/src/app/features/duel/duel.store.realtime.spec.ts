/**
 * DuelStore — Realtime lifecycle specs.
 *
 * Covers: subscribe/poll/unsubscribe + reset() cleanup.
 * Split from duel.store.spec.ts to keep each file ≤ 800 LOC.
 *
 * Test runner: Vitest (globals: true — no imports needed for describe/it/expect/vi).
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Observable, of } from 'rxjs';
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
// Realtime lifecycle: subscribeRealtime + unsubscribeRealtime
// ---------------------------------------------------------------------------

describe('DuelStore — Realtime lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('subscribeRealtime creates a Supabase channel and starts a jittered ~15s fallback poll', async () => {
    // Arrange — pin jitter: random=0.5 → jitteredDelay(base) === base.
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const channelMock = makeChannelMock();
    const { authMock, supabaseClient } = makeAuthMock(channelMock);
    // Give the cached view a question so the slim poll merges instead of
    // triggering the deckless-guard full refetch (covered in
    // duel.store.slim-poll.spec.ts).
    const activeView = makeView({
      id: 'rt-game',
      status: 'active',
      currentQuestion: { index: 0, question_text: 'Q', explanation: '', category: 'HISTORY', difficulty: 'EASY' },
    });
    const api = makeApiMock(activeView);
    const store = buildStore(api, authMock);

    // Prime gameId so refreshGame inside the poll actually calls the API
    await store.loadGame('rt-game');
    api.getGame.mockClear();

    // Act
    store.subscribeRealtime('rt-game');

    // Assert channel was created
    expect(supabaseClient.channel).toHaveBeenCalledWith('duel_game:rt-game');
    expect(channelMock.on).toHaveBeenCalled();
    expect(channelMock.subscribe).toHaveBeenCalled();

    // Advance 15s — the self-scheduling timeout fires refreshGame as a slim
    // (omit_deck) fetch. firstValueFrom() resolves as a microtask; flush the
    // queue before asserting so the call is registered.
    vi.advanceTimersByTime(15_000);
    await Promise.resolve();
    expect(api.getGame).toHaveBeenCalledWith('rt-game', { omitDeck: true });
    expect(api.getGame).toHaveBeenCalledTimes(1);
  });

  it('fallback poll respects the ±20% jitter bounds', async () => {
    // Arrange — random=1 → upper bound: 15s × 1.2 = 18s.
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(1);
    const { authMock } = makeAuthMock();
    const activeView = makeView({
      id: 'rt-game',
      status: 'active',
      currentQuestion: { index: 0, question_text: 'Q', explanation: '', category: 'HISTORY', difficulty: 'EASY' },
    });
    const api = makeApiMock(activeView);
    const store = buildStore(api, authMock);
    await store.loadGame('rt-game');
    api.getGame.mockClear();

    // Act
    store.subscribeRealtime('rt-game');

    // Assert — nothing before 18s, one poll at 18s.
    await vi.advanceTimersByTimeAsync(17_999);
    expect(api.getGame).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(api.getGame).toHaveBeenCalledTimes(1);
  });

  it('relaxes the fallback poll to a 30s base once the duel is finished', async () => {
    // Arrange
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { authMock } = makeAuthMock();
    const finishedView = makeView({ id: 'rt-game', status: 'finished' });
    const api = makeApiMock(finishedView);
    const store = buildStore(api, authMock);
    await store.loadGame('rt-game'); // phase → finished
    api.getGame.mockClear();

    // Act
    store.subscribeRealtime('rt-game');

    // Assert — the endscreen only needs eventual consistency: no tick at the
    // in-game 15s cadence, one at 30s.
    await vi.advanceTimersByTimeAsync(29_999);
    expect(api.getGame).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(api.getGame).toHaveBeenCalledTimes(1);
  });

  it('unsubscribeRealtime removes the channel and clears the poll interval', async () => {
    // Arrange
    vi.useFakeTimers();
    const channelMock = makeChannelMock();
    const { authMock, supabaseClient } = makeAuthMock(channelMock);
    const activeView = makeView({ id: 'rt-game', status: 'active' });
    const api = makeApiMock(activeView);
    const store = buildStore(api, authMock);

    await store.loadGame('rt-game');
    store.subscribeRealtime('rt-game');
    api.getGame.mockClear();

    // Act
    store.unsubscribeRealtime();

    // Assert channel removed
    expect(supabaseClient.removeChannel).toHaveBeenCalledWith(channelMock);

    // Advance timers — poll should NOT fire after unsubscribe
    vi.advanceTimersByTime(15_000);
    expect(api.getGame).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// reset
// ---------------------------------------------------------------------------

describe('DuelStore — reset()', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('patches back to initial state', async () => {
    // Arrange
    const activeView = makeView({ id: 'g-x', status: 'active' });
    const api = makeApiMock(activeView);
    const { authMock } = makeAuthMock();
    const store = buildStore(api, authMock);

    await store.loadGame('g-x');
    expect(store.gameId()).toBe('g-x');
    expect(store.phase()).toBe('active');

    // Act
    store.reset();

    // Assert — back to initial state
    expect(store.gameId()).toBeNull();
    expect(store.gameView()).toBeNull();
    expect(store.phase()).toBe('lobby');
    expect(store.error()).toBeNull();
    expect(store.sessionXpGained()).toBe(0);
    expect(store.loading()).toBe(false);
    expect(store.submitting()).toBe(false);
  });

  it('cleans up channel and timer before resetting state', async () => {
    // Arrange
    vi.useFakeTimers();
    const channelMock = makeChannelMock();
    const { authMock, supabaseClient } = makeAuthMock(channelMock);
    const activeView = makeView({ id: 'rt-reset', status: 'active' });
    const api = makeApiMock(activeView);
    const store = buildStore(api, authMock);

    await store.loadGame('rt-reset');
    store.subscribeRealtime('rt-reset');
    api.getGame.mockClear();

    // Act
    store.reset();

    // Assert channel cleaned up
    expect(supabaseClient.removeChannel).toHaveBeenCalledWith(channelMock);

    // Timer should also be cleared — advancing should not trigger poll
    vi.advanceTimersByTime(15_000);
    expect(api.getGame).not.toHaveBeenCalled();
  });
});
