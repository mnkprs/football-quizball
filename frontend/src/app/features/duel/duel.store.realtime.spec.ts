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
    TestBed.resetTestingModule();
  });

  it('subscribeRealtime creates a Supabase channel and starts a 15s poll interval', async () => {
    // Arrange
    vi.useFakeTimers();
    const channelMock = makeChannelMock();
    const { authMock, supabaseClient } = makeAuthMock(channelMock);
    const activeView = makeView({ id: 'rt-game', status: 'active' });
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

    // Advance 15s — poll fires refreshGame (setInterval callback).
    // The callback calls firstValueFrom() which resolves as a microtask;
    // flush the microtask queue before asserting so the call is registered.
    vi.advanceTimersByTime(15_000);
    await Promise.resolve();
    expect(api.getGame).toHaveBeenCalledWith('rt-game');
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
