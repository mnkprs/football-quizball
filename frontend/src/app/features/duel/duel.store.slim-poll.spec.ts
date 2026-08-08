/**
 * DuelStore — slim polling (W2-B, scaling plan 2026-08-06).
 *
 * Covers the omit_deck contract on refreshGame:
 *   - loadGame always fetches FULL (no omit_deck param)
 *   - refreshGame polls slim once a view is cached, and merges the mutable
 *     fields over the cached static question + is_pro_logo enrichment
 *   - any transition (status flip, question advance) triggers ONE full refetch
 *   - deckless guard: an active game with no cached question refetches full —
 *     the store never renders a deckless game
 *   - 'answered' phase survives a slim refresh (keepPhase)
 *
 * Split from duel.store.spec.ts to keep each file ≤ 800 LOC.
 *
 * Test runner: Vitest (globals: true — no imports needed for describe/it/expect/vi).
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Observable, of } from 'rxjs';
import { DuelStore } from './duel.store';
import { DuelApiService, DuelPublicQuestion, DuelPublicView } from './duel-api.service';
import { AuthService } from '../../core/auth.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const Q0: DuelPublicQuestion = {
  index: 0,
  question_text: 'Identify this football club',
  explanation: '',
  category: 'LOGO_QUIZ',
  difficulty: 'EASY',
  image_url: 'https://cdn.example/crest-0.png',
};

const Q1: DuelPublicQuestion = {
  index: 1,
  question_text: 'Who won the 2022 World Cup?',
  explanation: '',
  category: 'HISTORY',
  difficulty: 'MEDIUM',
};

/** Full view as the initial load returns it — question + enriched results. */
function makeFullView(partial: Partial<DuelPublicView> = {}): DuelPublicView {
  return {
    id: 'game-1',
    status: 'active',
    inviteCode: null,
    myRole: 'host',
    myUserId: 'user-1',
    hostUsername: 'alice',
    guestUsername: 'bob',
    scores: { host: 1, guest: 0 },
    currentQuestion: Q0,
    currentQuestionIndex: 0,
    questionResults: [
      { index: 0, winner: 'host', question_text: 'q', correct_answer: 'a', is_pro_logo: true },
    ],
    hostReady: true,
    guestReady: true,
    gameType: 'logo',
    questionStartedAt: null,
    questionTimeMs: 30000,
    serverNow: new Date().toISOString(),
    ...partial,
  };
}

/** Slim view as an omit_deck poll returns it — NO currentQuestion key, and
 *  question_results without the deck-derived is_pro_logo enrichment. */
function makeSlimView(partial: Partial<DuelPublicView> = {}): DuelPublicView {
  const full = makeFullView(partial);
  delete full.currentQuestion;
  full.questionResults = full.questionResults.map(r => {
    const { is_pro_logo: _stripped, ...rest } = r;
    return rest;
  });
  return full;
}

function makeAuthMock() {
  return {
    user: signal({ id: 'user-1' }),
    supabaseClient: {
      channel: vi.fn().mockReturnValue({ on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis() }),
      removeChannel: vi.fn(),
    },
  };
}

function makeApiMock(defaultView: DuelPublicView = makeFullView()) {
  return {
    getGame: vi.fn<[gameId: string, opts?: { omitDeck?: boolean }], Observable<DuelPublicView>>()
      .mockReturnValue(of(defaultView)),
    createGame: vi.fn().mockReturnValue(of(defaultView)),
    joinByCode: vi.fn().mockReturnValue(of(defaultView)),
    joinQueue: vi.fn().mockReturnValue(of(defaultView)),
    markReady: vi.fn().mockReturnValue(of(defaultView)),
    submitAnswer: vi.fn().mockReturnValue(of({ correct: true, lostRace: false })),
    abandonGame: vi.fn().mockReturnValue(of({ ok: true })),
    timeoutQuestion: vi.fn().mockReturnValue(of({ ok: true })),
  };
}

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

/** Route slim polls to `slim` and full fetches to `full`. */
function routeByOmitDeck(
  api: ReturnType<typeof makeApiMock>,
  slim: DuelPublicView,
  full: DuelPublicView,
): void {
  api.getGame.mockImplementation((_id: string, opts?: { omitDeck?: boolean }) =>
    of(opts?.omitDeck ? slim : full),
  );
}

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

describe('DuelStore — slim polling (omit_deck)', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('loadGame fetches FULL — no omit_deck param', async () => {
    const api = makeApiMock();
    const store = buildStore(api, makeAuthMock());

    await store.loadGame('game-1');

    expect(api.getGame).toHaveBeenCalledTimes(1);
    expect(api.getGame).toHaveBeenCalledWith('game-1');
  });

  it('refreshGame polls slim and merges mutable fields over the cached question', async () => {
    const api = makeApiMock();
    const store = buildStore(api, makeAuthMock());
    await store.loadGame('game-1');

    // Same status/index — only the mutable score moved.
    routeByOmitDeck(api, makeSlimView({ scores: { host: 1, guest: 2 } }), makeFullView());
    api.getGame.mockClear();

    await store.refreshGame();

    // One slim call, no full follow-up.
    expect(api.getGame).toHaveBeenCalledTimes(1);
    expect(api.getGame).toHaveBeenCalledWith('game-1', { omitDeck: true });
    // Mutable fields from the slim payload…
    expect(store.gameView()?.scores).toEqual({ host: 1, guest: 2 });
    // …static question + deck-derived enrichment from the cache.
    expect(store.currentQuestion()).toEqual(Q0);
    expect(store.questionResults()[0].is_pro_logo).toBe(true);
  });

  it('question advance (index change) triggers ONE full refetch', async () => {
    const api = makeApiMock();
    const store = buildStore(api, makeAuthMock());
    await store.loadGame('game-1');

    const advancedFull = makeFullView({
      currentQuestion: Q1,
      currentQuestionIndex: 1,
      scores: { host: 2, guest: 0 },
    });
    routeByOmitDeck(api, makeSlimView({ currentQuestionIndex: 1 }), advancedFull);
    api.getGame.mockClear();

    await store.refreshGame();

    // Slim poll detected the advance, then refetched full exactly once.
    expect(api.getGame).toHaveBeenCalledTimes(2);
    expect(api.getGame).toHaveBeenNthCalledWith(1, 'game-1', { omitDeck: true });
    expect(api.getGame).toHaveBeenNthCalledWith(2, 'game-1');
    expect(store.currentQuestion()).toEqual(Q1);
    expect(store.currentQuestionIndex()).toBe(1);
  });

  it('status transition triggers a full refetch (active → finished endscreen)', async () => {
    const api = makeApiMock();
    const store = buildStore(api, makeAuthMock());
    await store.loadGame('game-1');

    const finishedFull = makeFullView({
      status: 'finished',
      currentQuestion: null,
      scores: { host: 5, guest: 3 },
      myEloBefore: 1000,
      myEloAfter: 1010,
    });
    routeByOmitDeck(api, makeSlimView({ status: 'finished' }), finishedFull);
    api.getGame.mockClear();

    await store.refreshGame();

    // The endscreen renders from the full payload (enriched results, ELO).
    expect(api.getGame).toHaveBeenCalledTimes(2);
    expect(api.getGame).toHaveBeenNthCalledWith(2, 'game-1');
    expect(store.phase()).toBe('finished');
    expect(store.gameView()?.myEloAfter).toBe(1010);
  });

  it('deckless guard: active game with empty question cache refetches full instead of rendering deckless', async () => {
    const api = makeApiMock();
    const store = buildStore(api, makeAuthMock());
    // Resumed-session edge: the initial load itself came back questionless.
    api.getGame.mockReturnValue(of(makeFullView({ currentQuestion: null })));
    await store.loadGame('game-1');

    routeByOmitDeck(api, makeSlimView(), makeFullView());
    api.getGame.mockClear();

    await store.refreshGame();

    expect(api.getGame).toHaveBeenCalledTimes(2);
    expect(api.getGame).toHaveBeenNthCalledWith(2, 'game-1');
    expect(store.currentQuestion()).toEqual(Q0);
  });

  it("slim refresh preserves the 'answered' phase until the component clears it", async () => {
    const api = makeApiMock();
    const store = buildStore(api, makeAuthMock());
    await store.loadGame('game-1');

    await store.submitAnswer('correct');
    expect(store.phase()).toBe('answered');

    routeByOmitDeck(api, makeSlimView({ scores: { host: 2, guest: 0 } }), makeFullView());
    await store.refreshGame();

    expect(store.phase()).toBe('answered');
    expect(store.gameView()?.scores.host).toBe(2);
  });
});
