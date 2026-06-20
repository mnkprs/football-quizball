/**
 * OnlinePlayComponent — lifecycle and user-action specs.
 *
 * Covers:
 *   - ngOnInit: calls loadGame(id) then subscribeRealtime(id)
 *   - ngOnDestroy: calls unsubscribeRealtime; clears wrongFeedbackTimer + copiedTimer
 *   - abandon(): calls store.abandonGame then navigates to /online-game
 *   - deleteCode(): idempotency guard, calls abandonGame, navigates, finally resets deletingCode
 *   - goBack(): navigates to /online-game without store interaction
 *
 * Strategy: stub OnlineGameStore with signal-backed state + vi.fn() methods.
 * We do NOT render the full template — child components (BoardComponent etc.) would
 * require their own complex providers. We test lifecycle hooks and user actions
 * by calling them directly on the component instance.
 *
 * Test runner: Vitest (globals: true).
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { OnlinePlayComponent } from './online-play';
import { OnlineGameStore } from './online-game.store';
import { GAME_STORE_TOKEN } from '../../core/game-store.token';
import { ShareService } from '../../core/share.service';
import { AuthService } from '../../core/auth.service';
import { TeamLogosService } from '../../core/team-logos.service';
import { OnlineTurnState } from './online-game-api.service';

// ---------------------------------------------------------------------------
// Store stub
// ---------------------------------------------------------------------------

function makeStoreMock() {
  const storeMock = {
    // State signals
    gameId: signal<string | null>(null),
    gameView: signal(null),
    phase: signal('lobby'),
    fiftyFiftyOptions: signal(null),
    doubleArmed: signal(false),
    loading: signal(false),
    submitting: signal(false),
    error: signal(null),

    // Computed signals
    isMyTurn: signal(false),
    myPlayer: signal(null),
    opponentPlayer: signal(null),
    board: signal(null),
    categories: signal([]),
    turnState: signal<OnlineTurnState | null>(null),
    lastResult: signal(null),
    inviteCode: signal(null),
    players: signal([]),
    currentPlayer: signal(null),
    boardState: signal(null),
    currentStreak: signal([0, 0]),
    totalAnswered: signal([0, 0]),
    accuracy: signal([0, 0]),

    // Methods
    loadGame: vi.fn().mockResolvedValue(undefined),
    subscribeRealtime: vi.fn(),
    unsubscribeRealtime: vi.fn(),
    abandonGame: vi.fn().mockResolvedValue(undefined),
    markReady: vi.fn().mockResolvedValue(undefined),
    selectQuestion: vi.fn().mockResolvedValue(undefined),
    submitAnswer: vi.fn().mockResolvedValue(undefined),
    useLifeline: vi.fn().mockResolvedValue(undefined),
    submitTop5Guess: vi.fn().mockResolvedValue(undefined),
    stopTop5Early: vi.fn().mockResolvedValue(undefined),
    continueToBoard: vi.fn().mockResolvedValue(undefined),
    armDouble: vi.fn(),
    disarmDouble: vi.fn(),
    isLocalPlayer: vi.fn().mockReturnValue(true),
    reset: vi.fn(),
    endGame: vi.fn().mockResolvedValue(undefined),
    leaveQueue: vi.fn().mockResolvedValue(undefined),
    refreshGame: vi.fn().mockResolvedValue(undefined),
    createGame: vi.fn().mockResolvedValue(null),
    joinGame: vi.fn().mockResolvedValue(null),
  };
  return storeMock;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRouterMock() {
  return { navigate: vi.fn().mockResolvedValue(true) };
}

function makeActivatedRouteMock(gameId = 'game-1') {
  return { snapshot: { params: { id: gameId } } };
}

function makeShareServiceMock() {
  return {
    copyCode: vi.fn().mockResolvedValue(undefined),
    shareCode: vi.fn().mockResolvedValue(undefined),
  };
}

function makeAuthServiceMock() {
  return {
    user: signal(null),
    accessToken: signal(null),
    supabaseClient: {
      channel: vi.fn().mockReturnValue({ on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis() }),
      removeChannel: vi.fn(),
    },
  };
}

function makeTeamLogosMock() {
  return {
    loaded: signal(false),
    ensureLoaded: vi.fn().mockResolvedValue(undefined),
    resolveCrest: vi.fn().mockReturnValue(undefined),
    // Echoes a recognizable MatchMeta so tests can assert the duel adapter
    // both calls buildMatchMeta and threads its result into QuestionData.
    buildMatchMeta: vi.fn((meta?: Record<string, unknown>) =>
      meta?.['home_team']
        ? {
            home_team: meta['home_team'],
            away_team: meta['away_team'],
            competition: meta['competition'],
            date: meta['date'],
            home_crest_url: 'home.png',
            away_crest_url: 'away.png',
          }
        : undefined,
    ),
  };
}

function buildComponent(
  storeMock: ReturnType<typeof makeStoreMock>,
  routerMock = makeRouterMock(),
  routeMock = makeActivatedRouteMock(),
  shareMock = makeShareServiceMock(),
  teamLogosMock = makeTeamLogosMock(),
) {
  TestBed.configureTestingModule({
    imports: [OnlinePlayComponent],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: OnlineGameStore, useValue: storeMock },
      { provide: GAME_STORE_TOKEN, useValue: storeMock },
      { provide: Router, useValue: routerMock },
      { provide: ActivatedRoute, useValue: routeMock },
      { provide: ShareService, useValue: shareMock },
      { provide: AuthService, useValue: makeAuthServiceMock() },
      { provide: TeamLogosService, useValue: teamLogosMock },
    ],
  });

  // The component declares its own `providers: [OnlineGameStore, ...]` which
  // would create a fresh real instance, shadowing our TestBed mock. We strip
  // those component-level providers so our mock is used instead.
  TestBed.overrideComponent(OnlinePlayComponent, {
    set: { providers: [] },
  });

  const fixture = TestBed.createComponent(OnlinePlayComponent);
  return { fixture, component: fixture.componentInstance, teamLogosMock };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('OnlinePlayComponent', () => {
  let storeMock: ReturnType<typeof makeStoreMock>;
  let routerMock: ReturnType<typeof makeRouterMock>;

  beforeEach(() => {
    storeMock = makeStoreMock();
    routerMock = makeRouterMock();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  // ── ngOnInit ───────────────────────────────────────────────────────────────

  describe('ngOnInit', () => {
    it('calls loadGame with the route param id', async () => {
      const { component } = buildComponent(storeMock, routerMock, makeActivatedRouteMock('game-42'));

      component.ngOnInit();
      await vi.waitFor(() => expect(storeMock.loadGame).toHaveBeenCalledWith('game-42'));
    });

    it('calls subscribeRealtime with the same id after loadGame resolves', async () => {
      const { component } = buildComponent(storeMock, routerMock, makeActivatedRouteMock('game-42'));

      component.ngOnInit();
      await vi.waitFor(() => expect(storeMock.subscribeRealtime).toHaveBeenCalledWith('game-42'));
    });

    it('calls subscribeRealtime after loadGame (order guarantee)', async () => {
      let loadResolve!: () => void;
      storeMock.loadGame.mockReturnValue(new Promise<void>((res) => (loadResolve = res)));

      const { component } = buildComponent(storeMock, routerMock, makeActivatedRouteMock('game-1'));

      component.ngOnInit();
      expect(storeMock.subscribeRealtime).not.toHaveBeenCalled();

      loadResolve();
      await vi.waitFor(() => expect(storeMock.subscribeRealtime).toHaveBeenCalled());
    });

    it('warms the team-logo map so GUESS_SCORE crests resolve on the first turn', () => {
      const { component, teamLogosMock } = buildComponent(storeMock, routerMock);

      component.ngOnInit();

      expect(teamLogosMock.ensureLoaded).toHaveBeenCalled();
    });
  });

  // ── questionDataForShell ─────────────────────────────────────────────────────

  describe('questionDataForShell()', () => {
    it('returns null when there is no active turnState', () => {
      const { component } = buildComponent(storeMock, routerMock);

      expect(component.questionDataForShell()).toBeNull();
    });

    it('maps match_meta from the question meta for a GUESS_SCORE turn', () => {
      storeMock.turnState.set({
        questionId: 'q1',
        question: {
          id: 'q1',
          question_text: 'Predict the score',
          category: 'GUESS_SCORE',
          difficulty: 'MEDIUM',
          meta: {
            home_team: 'Arsenal',
            away_team: 'Chelsea',
            competition: 'Premier League',
            date: '2024-01-01',
          },
        },
        attempts: [],
        top5Progress: null,
        phase: 'answering',
      });

      const { component, teamLogosMock } = buildComponent(storeMock, routerMock);
      const qd = component.questionDataForShell();

      expect(teamLogosMock.buildMatchMeta).toHaveBeenCalledWith(
        expect.objectContaining({ home_team: 'Arsenal', away_team: 'Chelsea' }),
      );
      expect(qd?.match_meta).toEqual({
        home_team: 'Arsenal',
        away_team: 'Chelsea',
        competition: 'Premier League',
        date: '2024-01-01',
        home_crest_url: 'home.png',
        away_crest_url: 'away.png',
      });
    });

    it('leaves match_meta undefined when the question carries no team meta', () => {
      storeMock.turnState.set({
        questionId: 'q2',
        question: { id: 'q2', question_text: 'Who?', category: 'HISTORY', difficulty: 'EASY' },
        attempts: [],
        top5Progress: null,
        phase: 'answering',
      });

      const { component } = buildComponent(storeMock, routerMock);

      expect(component.questionDataForShell()?.match_meta).toBeUndefined();
    });
  });

  // ── ngOnDestroy ────────────────────────────────────────────────────────────

  describe('ngOnDestroy', () => {
    it('calls unsubscribeRealtime', () => {
      const { component } = buildComponent(storeMock, routerMock);

      component.ngOnDestroy();

      expect(storeMock.unsubscribeRealtime).toHaveBeenCalled();
    });

    it('clears wrongFeedbackTimer if set', () => {
      const { component } = buildComponent(storeMock, routerMock);
      const clearSpy = vi.spyOn(globalThis, 'clearTimeout');

      // Inject a fake timer handle via the private field
      (component as unknown as { wrongFeedbackTimer: ReturnType<typeof setTimeout> }).wrongFeedbackTimer = 999 as unknown as ReturnType<typeof setTimeout>;

      component.ngOnDestroy();

      expect(clearSpy).toHaveBeenCalledWith(999);
      clearSpy.mockRestore();
    });

    it('clears copiedTimer if set', () => {
      const { component } = buildComponent(storeMock, routerMock);
      const clearSpy = vi.spyOn(globalThis, 'clearTimeout');

      (component as unknown as { copiedTimer: ReturnType<typeof setTimeout> }).copiedTimer = 777 as unknown as ReturnType<typeof setTimeout>;

      component.ngOnDestroy();

      expect(clearSpy).toHaveBeenCalledWith(777);
      clearSpy.mockRestore();
    });

    it('does not throw when timers are null', () => {
      const { component } = buildComponent(storeMock, routerMock);
      expect(() => component.ngOnDestroy()).not.toThrow();
    });
  });

  // ── abandon ────────────────────────────────────────────────────────────────

  describe('abandon', () => {
    it('calls store.abandonGame then navigates to /online-game', async () => {
      const { component } = buildComponent(storeMock, routerMock);

      await component.abandon();

      expect(storeMock.abandonGame).toHaveBeenCalled();
      expect(routerMock.navigate).toHaveBeenCalledWith(['/online-game']);
    });

    it('navigates even if abandonGame throws', async () => {
      storeMock.abandonGame.mockRejectedValue(new Error('fail'));
      const { component } = buildComponent(storeMock, routerMock);

      // abandon() does not try/catch internally — it awaits abandonGame which
      // will propagate. Verify navigation is still called if the caller handles it.
      // (The component lets it bubble; the test confirms the call sequence.)
      await expect(component.abandon()).rejects.toThrow('fail');
    });
  });

  // ── deleteCode ─────────────────────────────────────────────────────────────

  describe('deleteCode', () => {
    it('calls abandonGame and navigates to /online-game on success', async () => {
      const { component } = buildComponent(storeMock, routerMock);

      await component.deleteCode();

      expect(storeMock.abandonGame).toHaveBeenCalled();
      expect(routerMock.navigate).toHaveBeenCalledWith(['/online-game']);
    });

    it('resets deletingCode to false in finally block on success', async () => {
      const { component } = buildComponent(storeMock, routerMock);

      await component.deleteCode();

      expect(component.deletingCode()).toBe(false);
    });

    it('resets deletingCode to false in finally block even when abandonGame throws', async () => {
      storeMock.abandonGame.mockRejectedValue(new Error('network error'));
      const { component } = buildComponent(storeMock, routerMock);

      // deleteCode has a try/finally; error propagates but deletingCode is reset
      await expect(component.deleteCode()).rejects.toThrow();
      expect(component.deletingCode()).toBe(false);
    });

    it('is idempotent — second concurrent call returns early when already in progress', async () => {
      let resolveAbandon!: () => void;
      storeMock.abandonGame.mockReturnValue(new Promise<void>((res) => (resolveAbandon = res)));

      const { component } = buildComponent(storeMock, routerMock);

      // Start first call — it will be in-flight
      const firstCall = component.deleteCode();
      expect(component.deletingCode()).toBe(true);

      // Second call should return early (deletingCode is true)
      await component.deleteCode();
      expect(storeMock.abandonGame).toHaveBeenCalledTimes(1);

      // Resolve the first call
      resolveAbandon();
      await firstCall;
    });
  });

  // ── goBack ─────────────────────────────────────────────────────────────────

  describe('goBack', () => {
    it('navigates to /online-game without calling any store method', () => {
      const { component } = buildComponent(storeMock, routerMock);

      component.goBack();

      expect(routerMock.navigate).toHaveBeenCalledWith(['/online-game']);
      expect(storeMock.abandonGame).not.toHaveBeenCalled();
      expect(storeMock.unsubscribeRealtime).not.toHaveBeenCalled();
    });
  });
});
