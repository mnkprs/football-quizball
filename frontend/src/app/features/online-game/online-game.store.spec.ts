/**
 * OnlineGameStore — characterization specs.
 *
 * Covers:
 *   - derivePhase 8-state table (pure function, no TestBed needed)
 *   - All public store methods: success and failure paths
 *   - Computed signals: isMyTurn, myPlayer, opponentPlayer, boardState, etc.
 *   - doubleArmed lifecycle: armDouble / disarmDouble / submitAnswer resets it
 *   - isLocalPlayer convention (local user is always at boardState index 0)
 *   - subscribeRealtime / unsubscribeRealtime / reset cleanup
 *
 * Test runner: Vitest (globals: true — no imports for describe/it/expect/vi).
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Observable, of, throwError } from 'rxjs';
import { OnlineGameStore } from './online-game.store';
import {
  OnlineGameApiService,
  OnlinePublicView,
  OnlineFiftyFiftyResult,
} from './online-game-api.service';
import { AuthService } from '../../core/auth.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeView(partial: Partial<OnlinePublicView> = {}): OnlinePublicView {
  return {
    id: 'game-1',
    inviteCode: 'ABC123',
    status: 'active',
    myRole: 'host',
    myPlayerIndex: 0,
    players: [
      { name: 'Host', score: 0, lifelineUsed: false, doubleUsed: false },
      { name: 'Guest', score: 0, lifelineUsed: false, doubleUsed: false },
    ],
    currentPlayerIndex: 0,
    board: [],
    categories: [{ key: 'HISTORY', label: 'History' }],
    hostReady: false,
    guestReady: false,
    turnState: null,
    lastResult: null,
    ...partial,
  };
}

function makeChannelMock() {
  return {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  };
}

function makeAuthMock(channelMock = makeChannelMock()) {
  const supabaseClient = {
    channel: vi.fn().mockReturnValue(channelMock),
    removeChannel: vi.fn(),
  };
  return {
    authMock: {
      user: signal({ id: 'user-1', email: 'user@example.com', user_metadata: { username: 'TestUser' } }),
      accessToken: signal('fake-token'),
      supabaseClient,
    },
    channelMock,
    supabaseClient,
  };
}

function makeApiMock(defaultView: OnlinePublicView = makeView()) {
  return {
    createGame: vi.fn<[playerName: string], Observable<OnlinePublicView>>().mockReturnValue(of(defaultView)),
    joinByCode: vi.fn<[inviteCode: string, playerName?: string], Observable<OnlinePublicView>>().mockReturnValue(of(defaultView)),
    getGame: vi.fn<[gameId: string], Observable<OnlinePublicView>>().mockReturnValue(of(defaultView)),
    markReady: vi.fn<[gameId: string], Observable<OnlinePublicView>>().mockReturnValue(of(defaultView)),
    selectQuestion: vi.fn<[gameId: string, questionId: string], Observable<OnlinePublicView>>().mockReturnValue(of(defaultView)),
    submitAnswer: vi.fn<[gameId: string, questionId: string, answer: string, useDouble?: boolean], Observable<OnlinePublicView>>().mockReturnValue(of(defaultView)),
    useLifeline: vi.fn<[gameId: string, questionId: string], Observable<OnlineFiftyFiftyResult>>().mockReturnValue(of({ options: ['A', 'B'], points_if_correct: 100 })),
    submitTop5Guess: vi.fn<[gameId: string, questionId: string, answer: string, useDouble?: boolean], Observable<OnlinePublicView>>().mockReturnValue(of(defaultView)),
    stopTop5Early: vi.fn<[gameId: string, questionId: string], Observable<OnlinePublicView>>().mockReturnValue(of(defaultView)),
    continueToBoard: vi.fn<[gameId: string], Observable<OnlinePublicView>>().mockReturnValue(of(defaultView)),
    abandonGame: vi.fn<[gameId: string], Observable<{ ok: boolean }>>().mockReturnValue(of({ ok: true })),
  };
}

function buildStore(
  apiMock: ReturnType<typeof makeApiMock>,
  authMock: object,
): InstanceType<typeof OnlineGameStore> {
  TestBed.configureTestingModule({
    providers: [
      OnlineGameStore,
      { provide: OnlineGameApiService, useValue: apiMock },
      { provide: AuthService, useValue: authMock },
    ],
  });
  return TestBed.inject(OnlineGameStore);
}

// ---------------------------------------------------------------------------
// derivePhase — pure-function table (no TestBed)
// ---------------------------------------------------------------------------

describe('derivePhase (pure function)', () => {
  // Access the exported function indirectly through store behaviour in loadGame.
  // We test the 8 states by checking store.phase() after loading a view.

  let apiMock: ReturnType<typeof makeApiMock>;
  let authMock: ReturnType<typeof makeAuthMock>['authMock'];
  let store: InstanceType<typeof OnlineGameStore>;

  beforeEach(() => {
    const { authMock: am } = makeAuthMock();
    authMock = am;
    apiMock = makeApiMock();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  async function loadViewAndGetPhase(view: OnlinePublicView): Promise<string> {
    apiMock.getGame.mockReturnValue(of(view));
    store = buildStore(apiMock, authMock);
    await store.loadGame('game-1');
    return store.phase();
  }

  it("returns 'finished' when status is 'finished'", async () => {
    const phase = await loadViewAndGetPhase(makeView({ status: 'finished' }));
    expect(phase).toBe('finished');
  });

  it("returns 'finished' when status is 'abandoned'", async () => {
    const phase = await loadViewAndGetPhase(makeView({ status: 'abandoned' }));
    expect(phase).toBe('finished');
  });

  it("returns 'waiting' when status is 'waiting' and players[1] is placeholder '???'", async () => {
    const phase = await loadViewAndGetPhase(
      makeView({
        status: 'waiting',
        players: [
          { name: 'Host', score: 0, lifelineUsed: false, doubleUsed: false },
          { name: '???', score: 0, lifelineUsed: false, doubleUsed: false },
        ],
      }),
    );
    expect(phase).toBe('waiting');
  });

  it("returns 'ready-up' when status is 'waiting' and guest has a real name", async () => {
    const phase = await loadViewAndGetPhase(
      makeView({
        status: 'waiting',
        players: [
          { name: 'Host', score: 0, lifelineUsed: false, doubleUsed: false },
          { name: 'Guest', score: 0, lifelineUsed: false, doubleUsed: false },
        ],
      }),
    );
    expect(phase).toBe('ready-up');
  });

  it("returns 'result' when lastResult is set (takes priority over turnState)", async () => {
    const phase = await loadViewAndGetPhase(
      makeView({
        lastResult: {
          questionId: 'q1',
          correct: true,
          correct_answer: 'Argentina',
          explanation: 'Test',
          points_awarded: 100,
          player_scores: [100, 0],
          lifeline_used: false,
          double_used: false,
        },
        turnState: {
          questionId: 'q1',
          question: { id: 'q1', question_text: 'Q?', category: 'HISTORY', difficulty: 'EASY' },
          attempts: [],
          top5Progress: null,
          phase: 'answering',
        },
        currentPlayerIndex: 0,
        myPlayerIndex: 0,
      }),
    );
    expect(phase).toBe('result');
  });

  it("returns 'question' when turnState is set and it is my turn", async () => {
    const phase = await loadViewAndGetPhase(
      makeView({
        turnState: {
          questionId: 'q1',
          question: { id: 'q1', question_text: 'Q?', category: 'HISTORY', difficulty: 'EASY' },
          attempts: [],
          top5Progress: null,
          phase: 'answering',
        },
        currentPlayerIndex: 0,
        myPlayerIndex: 0,
      }),
    );
    expect(phase).toBe('question');
  });

  it("returns 'spectating' when turnState is set and it is NOT my turn", async () => {
    const phase = await loadViewAndGetPhase(
      makeView({
        turnState: {
          questionId: 'q1',
          question: { id: 'q1', question_text: 'Q?', category: 'HISTORY', difficulty: 'EASY' },
          attempts: [],
          top5Progress: null,
          phase: 'answering',
        },
        currentPlayerIndex: 0,
        myPlayerIndex: 1,
      }),
    );
    expect(phase).toBe('spectating');
  });

  it("returns 'board' when no turnState and it is my turn", async () => {
    const phase = await loadViewAndGetPhase(
      makeView({
        turnState: null,
        currentPlayerIndex: 0,
        myPlayerIndex: 0,
      }),
    );
    expect(phase).toBe('board');
  });

  it("returns 'spectate-board' when no turnState and it is NOT my turn", async () => {
    const phase = await loadViewAndGetPhase(
      makeView({
        turnState: null,
        currentPlayerIndex: 0,
        myPlayerIndex: 1,
      }),
    );
    expect(phase).toBe('spectate-board');
  });
});

// ---------------------------------------------------------------------------
// Store methods
// ---------------------------------------------------------------------------

describe('OnlineGameStore', () => {
  let apiMock: ReturnType<typeof makeApiMock>;
  let authResult: ReturnType<typeof makeAuthMock>;
  let store: InstanceType<typeof OnlineGameStore>;

  beforeEach(() => {
    authResult = makeAuthMock();
    apiMock = makeApiMock();
    store = buildStore(apiMock, authResult.authMock);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  // ── Initial state ──────────────────────────────────────────────────────────

  describe('initial state', () => {
    it('starts in lobby phase with no game loaded', () => {
      expect(store.phase()).toBe('lobby');
      expect(store.gameId()).toBeNull();
      expect(store.gameView()).toBeNull();
      expect(store.loading()).toBe(false);
      expect(store.submitting()).toBe(false);
      expect(store.error()).toBeNull();
      expect(store.doubleArmed()).toBe(false);
    });
  });

  // ── createGame ────────────────────────────────────────────────────────────

  describe('createGame', () => {
    it('sets gameId, gameView, phase=waiting on success', async () => {
      const view = makeView({ status: 'waiting', myRole: 'host', id: 'game-42' });
      apiMock.createGame.mockReturnValue(of(view));

      const result = await store.createGame('Host');

      expect(result).toBe('game-42');
      expect(store.gameId()).toBe('game-42');
      expect(store.gameView()).toEqual(view);
      expect(store.phase()).toBe('waiting');
      expect(store.loading()).toBe(false);
    });

    it('sets error and returns null on failure', async () => {
      apiMock.createGame.mockReturnValue(throwError(() => new Error('network error')));

      const result = await store.createGame('Host');

      expect(result).toBeNull();
      expect(store.error()).toBe('Failed to create game');
      expect(store.loading()).toBe(false);
    });
  });

  // ── joinGame ──────────────────────────────────────────────────────────────

  describe('joinGame', () => {
    it('sets gameId, gameView, phase on success', async () => {
      const view = makeView({ id: 'game-99', status: 'active', myRole: 'guest', myPlayerIndex: 1, currentPlayerIndex: 1 });
      apiMock.joinByCode.mockReturnValue(of(view));

      const result = await store.joinGame('ABC123');

      expect(result).toBe('game-99');
      expect(store.gameId()).toBe('game-99');
      expect(store.phase()).toBe('board');
    });

    it('sets error and returns null on failure', async () => {
      apiMock.joinByCode.mockReturnValue(throwError(() => new Error('conflict')));

      const result = await store.joinGame('BAD-CODE');

      expect(result).toBeNull();
      expect(store.error()).toBe('Invalid invite code');
    });
  });

  // ── loadGame ──────────────────────────────────────────────────────────────

  describe('loadGame', () => {
    it('populates gameView and derives phase on success', async () => {
      const view = makeView();
      apiMock.getGame.mockReturnValue(of(view));

      await store.loadGame('game-1');

      expect(store.gameView()).toEqual(view);
      expect(store.gameId()).toBe('game-1');
      expect(store.loading()).toBe(false);
      expect(store.phase()).toBe('board');
    });

    it('sets error on failure', async () => {
      apiMock.getGame.mockReturnValue(throwError(() => new Error('not found')));

      await store.loadGame('missing');

      expect(store.error()).toBe('Failed to load game');
      expect(store.loading()).toBe(false);
    });

    it('clears 50/50 residue carried over from a previous game', async () => {
      await store.loadGame('game-1');
      apiMock.useLifeline.mockReturnValue(of({ options: ['A', 'B'], points_if_correct: 100 }));
      await store.useLifeline('q1');
      expect(store.fiftyFiftyOptions()).toEqual(['A', 'B']);

      await store.loadGame('game-2');

      expect(store.fiftyFiftyOptions()).toBeNull();
    });
  });

  // ── refreshGame ───────────────────────────────────────────────────────────

  describe('refreshGame', () => {
    it('updates gameView silently when gameId is set', async () => {
      const view = makeView();
      apiMock.getGame.mockReturnValue(of(view));
      await store.loadGame('game-1');

      const updatedView = makeView({ players: [{ name: 'Host', score: 50, lifelineUsed: false, doubleUsed: false }, { name: 'Guest', score: 0, lifelineUsed: false, doubleUsed: false }] });
      apiMock.getGame.mockReturnValue(of(updatedView));

      await store.refreshGame();

      expect(store.gameView()?.players[0].score).toBe(50);
    });

    it('does nothing when gameId is null', async () => {
      await store.refreshGame();
      expect(apiMock.getGame).not.toHaveBeenCalled();
    });

    it('swallows errors silently', async () => {
      await store.loadGame('game-1');
      apiMock.getGame.mockReturnValue(throwError(() => new Error('oops')));

      await expect(store.refreshGame()).resolves.toBeUndefined();
      expect(store.error()).toBeNull();
    });
  });

  // ── markReady ─────────────────────────────────────────────────────────────

  describe('markReady', () => {
    it('updates gameView on success', async () => {
      await store.loadGame('game-1');
      const readyView = makeView({ hostReady: true });
      apiMock.markReady.mockReturnValue(of(readyView));

      await store.markReady();

      expect(store.gameView()?.hostReady).toBe(true);
    });

    it('does nothing when gameId is null', async () => {
      await store.markReady();
      expect(apiMock.markReady).not.toHaveBeenCalled();
    });

    it('sets error on failure', async () => {
      await store.loadGame('game-1');
      apiMock.markReady.mockReturnValue(throwError(() => new Error('fail')));

      await store.markReady();

      expect(store.error()).toBe('Failed to mark ready');
    });
  });

  // ── selectQuestion ────────────────────────────────────────────────────────

  describe('selectQuestion', () => {
    it('sets submitting=true then false on success', async () => {
      await store.loadGame('game-1');
      const view = makeView({ turnState: { questionId: 'q1', question: { id: 'q1', question_text: 'Q?', category: 'HISTORY', difficulty: 'EASY' }, attempts: [], top5Progress: null, phase: 'answering' } });
      apiMock.selectQuestion.mockReturnValue(of(view));

      await store.selectQuestion('q1');

      expect(store.submitting()).toBe(false);
      expect(store.gameView()?.turnState?.questionId).toBe('q1');
    });

    it('sets error on failure', async () => {
      await store.loadGame('game-1');
      apiMock.selectQuestion.mockReturnValue(throwError(() => new Error('fail')));

      await store.selectQuestion('q1');

      expect(store.error()).toBe('Failed to select question');
      expect(store.submitting()).toBe(false);
    });

    it('does nothing when gameId is null', async () => {
      await store.selectQuestion('q1');
      expect(apiMock.selectQuestion).not.toHaveBeenCalled();
    });

    it('clears a stale 50/50 picker from the previous question', async () => {
      await store.loadGame('game-1');
      apiMock.useLifeline.mockReturnValue(of({ options: ['Argentina', 'France'], points_if_correct: 100 }));
      await store.useLifeline('q1');
      expect(store.fiftyFiftyOptions()).toEqual(['Argentina', 'France']);

      await store.selectQuestion('q2');

      expect(store.fiftyFiftyOptions()).toBeNull();
    });
  });

  // ── submitAnswer ──────────────────────────────────────────────────────────

  describe('submitAnswer', () => {
    it('resets doubleArmed to false before calling API', async () => {
      await store.loadGame('game-1');
      store.armDouble();
      expect(store.doubleArmed()).toBe(true);

      await store.submitAnswer('q1', 'Argentina');

      expect(store.doubleArmed()).toBe(false);
      // Verify the API was called with useDouble=true (the armed value)
      expect(apiMock.submitAnswer).toHaveBeenCalledWith('game-1', 'q1', 'Argentina', true);
    });

    it('calls API with useDouble=undefined when double is not armed', async () => {
      await store.loadGame('game-1');

      await store.submitAnswer('q1', 'France');

      expect(apiMock.submitAnswer).toHaveBeenCalledWith('game-1', 'q1', 'France', undefined);
    });

    it('sets error on failure', async () => {
      await store.loadGame('game-1');
      apiMock.submitAnswer.mockReturnValue(throwError(() => new Error('fail')));

      await store.submitAnswer('q1', 'France');

      expect(store.error()).toBe('Failed to submit answer');
      expect(store.submitting()).toBe(false);
    });

    it('does nothing when gameId is null', async () => {
      await store.submitAnswer('q1', 'answer');
      expect(apiMock.submitAnswer).not.toHaveBeenCalled();
    });
  });

  // ── useLifeline ───────────────────────────────────────────────────────────

  describe('useLifeline', () => {
    it('sets fiftyFiftyOptions on success', async () => {
      await store.loadGame('game-1');
      apiMock.useLifeline.mockReturnValue(of({ options: ['Argentina', 'France'], points_if_correct: 100 }));

      await store.useLifeline('q1');

      expect(store.fiftyFiftyOptions()).toEqual(['Argentina', 'France']);
      expect(store.submitting()).toBe(false);
    });

    it('sets error on failure', async () => {
      await store.loadGame('game-1');
      apiMock.useLifeline.mockReturnValue(throwError(() => new Error('fail')));

      await store.useLifeline('q1');

      expect(store.error()).toBe('Failed to use lifeline');
    });

    it('does nothing when gameId is null', async () => {
      await store.useLifeline('q1');
      expect(apiMock.useLifeline).not.toHaveBeenCalled();
    });
  });

  // ── submitTop5Guess ───────────────────────────────────────────────────────

  describe('submitTop5Guess', () => {
    it('updates gameView on success', async () => {
      await store.loadGame('game-1');
      const view = makeView({ players: [{ name: 'Host', score: 50, lifelineUsed: false, doubleUsed: false }, { name: 'Guest', score: 0, lifelineUsed: false, doubleUsed: false }] });
      apiMock.submitTop5Guess.mockReturnValue(of(view));

      await store.submitTop5Guess('q1', 'Messi');

      expect(store.gameView()?.players[0].score).toBe(50);
      expect(store.submitting()).toBe(false);
    });

    it('resets doubleArmed before calling API', async () => {
      await store.loadGame('game-1');
      store.armDouble();

      await store.submitTop5Guess('q1', 'Messi');

      expect(store.doubleArmed()).toBe(false);
      expect(apiMock.submitTop5Guess).toHaveBeenCalledWith('game-1', 'q1', 'Messi', true);
    });

    it('sets error on failure', async () => {
      await store.loadGame('game-1');
      apiMock.submitTop5Guess.mockReturnValue(throwError(() => new Error('fail')));

      await store.submitTop5Guess('q1', 'Messi');

      expect(store.error()).toBe('Failed to submit guess');
    });
  });

  // ── stopTop5Early ─────────────────────────────────────────────────────────

  describe('stopTop5Early', () => {
    it('updates gameView on success', async () => {
      await store.loadGame('game-1');
      const view = makeView({ lastResult: { questionId: 'q1', correct: true, correct_answer: 'A', explanation: 'E', points_awarded: 100, player_scores: [100, 0], lifeline_used: false, double_used: false } });
      apiMock.stopTop5Early.mockReturnValue(of(view));

      await store.stopTop5Early('q1');

      expect(store.gameView()?.lastResult).not.toBeNull();
    });

    it('sets error on failure', async () => {
      await store.loadGame('game-1');
      apiMock.stopTop5Early.mockReturnValue(throwError(() => new Error('fail')));

      await store.stopTop5Early('q1');

      expect(store.error()).toBe('Failed to stop top 5');
    });
  });

  // ── continueToBoard ───────────────────────────────────────────────────────

  describe('continueToBoard', () => {
    it('clears fiftyFiftyOptions and updates view on success', async () => {
      await store.loadGame('game-1');
      // Simulate that lifeline was used
      apiMock.useLifeline.mockReturnValue(of({ options: ['A', 'B'], points_if_correct: 100 }));
      await store.useLifeline('q1');
      expect(store.fiftyFiftyOptions()).toEqual(['A', 'B']);

      const boardView = makeView({ turnState: null });
      apiMock.continueToBoard.mockReturnValue(of(boardView));

      await store.continueToBoard();

      expect(store.fiftyFiftyOptions()).toBeNull();
      expect(store.submitting()).toBe(false);
    });

    it('sets error on failure', async () => {
      await store.loadGame('game-1');
      apiMock.continueToBoard.mockReturnValue(throwError(() => new Error('fail')));

      await store.continueToBoard();

      expect(store.error()).toBe('Failed to continue');
    });

    it('does nothing when gameId is null', async () => {
      await store.continueToBoard();
      expect(apiMock.continueToBoard).not.toHaveBeenCalled();
    });
  });

  // ── abandonGame ───────────────────────────────────────────────────────────

  describe('abandonGame', () => {
    it("sets phase to 'finished' on success", async () => {
      await store.loadGame('game-1');

      await store.abandonGame();

      expect(store.phase()).toBe('finished');
    });

    it('swallows errors silently', async () => {
      await store.loadGame('game-1');
      apiMock.abandonGame.mockReturnValue(throwError(() => new Error('fail')));

      await expect(store.abandonGame()).resolves.toBeUndefined();
    });

    it('does nothing when gameId is null', async () => {
      await store.abandonGame();
      expect(apiMock.abandonGame).not.toHaveBeenCalled();
    });
  });

  // ── endGame (delegates to abandonGame) ────────────────────────────────────

  describe('endGame', () => {
    it("delegates to abandonGame and sets phase to 'finished'", async () => {
      await store.loadGame('game-1');

      await store.endGame();

      expect(store.phase()).toBe('finished');
      expect(apiMock.abandonGame).toHaveBeenCalledWith('game-1');
    });
  });

  // ── leaveQueue ────────────────────────────────────────────────────────────

  describe('leaveQueue', () => {
    it('calls abandonGame API when gameId is set', async () => {
      await store.loadGame('game-1');

      await store.leaveQueue();

      expect(apiMock.abandonGame).toHaveBeenCalledWith('game-1');
    });

    it('does nothing when gameId is null', async () => {
      await store.leaveQueue();
      expect(apiMock.abandonGame).not.toHaveBeenCalled();
    });

    it('swallows errors silently', async () => {
      await store.loadGame('game-1');
      apiMock.abandonGame.mockReturnValue(throwError(() => new Error('fail')));

      await expect(store.leaveQueue()).resolves.toBeUndefined();
    });
  });

  // ── armDouble / disarmDouble ──────────────────────────────────────────────

  describe('armDouble / disarmDouble', () => {
    it('armDouble sets doubleArmed to true', () => {
      store.armDouble();
      expect(store.doubleArmed()).toBe(true);
    });

    it('disarmDouble sets doubleArmed to false', () => {
      store.armDouble();
      store.disarmDouble();
      expect(store.doubleArmed()).toBe(false);
    });
  });

  // ── isLocalPlayer ─────────────────────────────────────────────────────────

  describe('isLocalPlayer', () => {
    it('returns true for index 0 (local user is always placed at index 0)', () => {
      expect(store.isLocalPlayer(0)).toBe(true);
    });

    it('returns false for index 1 (opponent)', () => {
      expect(store.isLocalPlayer(1)).toBe(false);
    });
  });

  // ── reset ─────────────────────────────────────────────────────────────────

  describe('reset', () => {
    it('restores initial state and removes realtime channel', async () => {
      await store.loadGame('game-1');
      store.subscribeRealtime('game-1');

      store.reset();

      expect(store.gameId()).toBeNull();
      expect(store.gameView()).toBeNull();
      expect(store.phase()).toBe('lobby');
      expect(authResult.supabaseClient.removeChannel).toHaveBeenCalled();
    });

    it('clears all state fields to initial values', async () => {
      await store.loadGame('game-1');
      store.armDouble();

      store.reset();

      expect(store.doubleArmed()).toBe(false);
      expect(store.loading()).toBe(false);
      expect(store.submitting()).toBe(false);
      expect(store.error()).toBeNull();
      expect(store.fiftyFiftyOptions()).toBeNull();
    });
  });

  // ── subscribeRealtime / unsubscribeRealtime ───────────────────────────────

  describe('subscribeRealtime / unsubscribeRealtime', () => {
    it('creates a Supabase channel on subscribeRealtime', () => {
      store.subscribeRealtime('game-1');

      expect(authResult.supabaseClient.channel).toHaveBeenCalledWith('online_game:game-1');
      expect(authResult.channelMock.on).toHaveBeenCalled();
      expect(authResult.channelMock.subscribe).toHaveBeenCalled();
    });

    it('removes the channel on unsubscribeRealtime', () => {
      store.subscribeRealtime('game-1');
      store.unsubscribeRealtime();

      expect(authResult.supabaseClient.removeChannel).toHaveBeenCalledWith(authResult.channelMock);
    });

    it('is idempotent — unsubscribeRealtime without prior subscribe does not throw', () => {
      expect(() => store.unsubscribeRealtime()).not.toThrow();
    });
  });

  // ── Fallback poll cadence (W2-B jitter) ───────────────────────────────────

  describe('fallback poll cadence (W2-B)', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('polls at the 15s base with pinned jitter while the game is live', async () => {
      vi.useFakeTimers();
      // random=0.5 → jitteredDelay(base) === base.
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      apiMock.getGame.mockReturnValue(of(makeView()));
      await store.loadGame('game-1');
      apiMock.getGame.mockClear();

      store.subscribeRealtime('game-1');

      await vi.advanceTimersByTimeAsync(14_999);
      expect(apiMock.getGame).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(apiMock.getGame).toHaveBeenCalledTimes(1);

      store.unsubscribeRealtime();
    });

    it('respects the ±20% jitter upper bound (random=1 → 18s)', async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, 'random').mockReturnValue(1);
      apiMock.getGame.mockReturnValue(of(makeView()));
      await store.loadGame('game-1');
      apiMock.getGame.mockClear();

      store.subscribeRealtime('game-1');

      await vi.advanceTimersByTimeAsync(17_999);
      expect(apiMock.getGame).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(apiMock.getGame).toHaveBeenCalledTimes(1);

      store.unsubscribeRealtime();
    });

    it('relaxes to a 30s base once the game is finished', async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      apiMock.getGame.mockReturnValue(of(makeView({ status: 'finished' })));
      await store.loadGame('game-1'); // phase → finished
      apiMock.getGame.mockClear();

      store.subscribeRealtime('game-1');

      // The endscreen only needs eventual consistency — no 15s tick.
      await vi.advanceTimersByTimeAsync(29_999);
      expect(apiMock.getGame).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(apiMock.getGame).toHaveBeenCalledTimes(1);

      store.unsubscribeRealtime();
    });

    it('stops re-arming after unsubscribeRealtime, even mid-flight', async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      apiMock.getGame.mockReturnValue(of(makeView()));
      await store.loadGame('game-1');
      apiMock.getGame.mockClear();

      store.subscribeRealtime('game-1');
      await vi.advanceTimersByTimeAsync(15_000);
      expect(apiMock.getGame).toHaveBeenCalledTimes(1);

      store.unsubscribeRealtime();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(apiMock.getGame).toHaveBeenCalledTimes(1);
    });
  });

  // ── Computed signals ──────────────────────────────────────────────────────

  describe('computed signals', () => {
    beforeEach(async () => {
      await store.loadGame('game-1');
    });

    it('myPlayer returns the player at myPlayerIndex', () => {
      const me = store.myPlayer();
      expect(me?.name).toBe('Host');
    });

    it('opponentPlayer returns the player at the other index', () => {
      const opp = store.opponentPlayer();
      expect(opp?.name).toBe('Guest');
    });

    it('isMyTurn returns true when currentPlayerIndex === myPlayerIndex', () => {
      expect(store.isMyTurn()).toBe(true);
    });

    it('isMyTurn returns false when currentPlayerIndex !== myPlayerIndex', async () => {
      const view = makeView({ currentPlayerIndex: 1, myPlayerIndex: 0 });
      apiMock.getGame.mockReturnValue(of(view));
      await store.loadGame('game-1');
      expect(store.isMyTurn()).toBe(false);
    });

    it('board returns the board from gameView', () => {
      expect(store.board()).toEqual([]);
    });

    it('categories returns categories from gameView', () => {
      expect(store.categories()).toEqual([{ key: 'HISTORY', label: 'History' }]);
    });

    it('inviteCode returns inviteCode from gameView', () => {
      expect(store.inviteCode()).toBe('ABC123');
    });

    it('boardState places local user (myPlayerIndex=0) at index 0', () => {
      const bs = store.boardState();
      expect(bs?.players[0].name).toBe('Host');
      expect(bs?.players[1].name).toBe('Guest');
    });

    it('boardState places guest (myPlayerIndex=1) at index 0 for opponent view', async () => {
      // Guest view: myPlayerIndex=1 means store should swap so me is at index 0
      const view = makeView({ myPlayerIndex: 1, myRole: 'guest', currentPlayerIndex: 0 });
      apiMock.getGame.mockReturnValue(of(view));
      await store.loadGame('game-1');

      const bs = store.boardState();
      // myPlayer is players[1] = Guest, opponentPlayer is players[0] = Host
      expect(bs?.players[0].name).toBe('Guest');
      expect(bs?.players[1].name).toBe('Host');
    });

    it('boardState currentPlayerIndex maps to 0 when my turn', () => {
      const bs = store.boardState();
      expect(bs?.currentPlayerIndex).toBe(0);
    });

    it("boardState status is 'ACTIVE' for active game", () => {
      expect(store.boardState()?.status).toBe('ACTIVE');
    });

    it("boardState status is 'FINISHED' for finished game", async () => {
      const view = makeView({ status: 'finished' });
      apiMock.getGame.mockReturnValue(of(view));
      await store.loadGame('game-1');
      expect(store.boardState()?.status).toBe('FINISHED');
    });

    it('currentStreak, totalAnswered, accuracy return [0,0] arrays', () => {
      expect(store.currentStreak()).toEqual([0, 0]);
      expect(store.totalAnswered()).toEqual([0, 0]);
      expect(store.accuracy()).toEqual([0, 0]);
    });

    it('myPlayer returns null when gameView is null', async () => {
      store.reset();
      expect(store.myPlayer()).toBeNull();
    });

    it('opponentPlayer returns null when gameView is null', () => {
      store.reset();
      expect(store.opponentPlayer()).toBeNull();
    });
  });
});
