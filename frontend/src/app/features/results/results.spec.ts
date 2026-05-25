/**
 * ResultsComponent — computed signals, navigation, and lifecycle specs.
 *
 * Covers:
 *   - winner(): correct winner name, 'Draw' on tie, null when < 2 players
 *   - isWinner(): index-based win check
 *   - deriveTwoPOutcome(): 'win' / 'loss' / 'draw'
 *   - endConfig(): null when < 2 players, shaped object when players present
 *   - playAgain(): calls store.resetGame
 *   - goHome(): calls store.resetGame then router.navigate(['/'])  ← navigation assertion
 *   - ngOnInit: calls saveMatchResult (non-throwing when userId present)
 *
 * Test runner: Vitest (globals: true).
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of } from 'rxjs';

import { ResultsComponent } from './results';
import { GameStore } from '../../core/game.store';
import { LanguageService } from '../../core/language.service';
import { ProService } from '../../core/pro.service';
import { AuthService } from '../../core/auth.service';
import { MatchHistoryApiService } from '../../core/match-history-api.service';
import { ToastService } from '../../core/toast.service';

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

function makePlayer(name: string, score: number) {
  return { name, score };
}

function makeBoard(overrides: Record<string, unknown> = {}) {
  return {
    currentPlayerIndex: 0,
    players: [makePlayer('Alice', 40), makePlayer('Bob', 30)],
    board: [[]],
    categories: [{ key: 'HISTORY', label: 'History' }],
    status: 'FINISHED',
    ...overrides,
  };
}

function makeStoreMock(p1Score = 40, p2Score = 30) {
  return {
    boardState: signal(makeBoard()),
    players: signal([makePlayer('Alice', p1Score), makePlayer('Bob', p2Score)]),
    gameId: signal<string | null>('game-1'),
    phase: signal('finished'),
    loading: signal(false),

    resetGame: vi.fn(),
    endGame: vi.fn().mockResolvedValue(undefined),
    continueToBoard: vi.fn(),
  };
}

function makeRouterMock() {
  return { navigate: vi.fn().mockResolvedValue(true) };
}

function makeLanguageMock() {
  return {
    t: signal({
      playAgain: 'Play Again',
      home: 'Home',
      shareMatch: 'Share',
    } as Record<string, string>),
  };
}

function makeAuthMock(userId: string | null = 'user-1') {
  return { user: signal(userId ? { id: userId } : null) };
}

function makeMatchHistoryApiMock() {
  return { saveMatch: vi.fn().mockReturnValue(of({ success: true })) };
}

function makeProMock() {
  return { isPro: signal(false) };
}

function makeToastMock() {
  return { show: vi.fn() };
}

function buildComponent(
  storeMock = makeStoreMock(),
  routerMock = makeRouterMock(),
  authMock = makeAuthMock(),
  matchHistoryMock = makeMatchHistoryApiMock(),
) {
  TestBed.configureTestingModule({
    imports: [ResultsComponent],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: GameStore, useValue: storeMock },
      { provide: Router, useValue: routerMock },
      { provide: LanguageService, useValue: makeLanguageMock() },
      { provide: ProService, useValue: makeProMock() },
      { provide: AuthService, useValue: authMock },
      { provide: MatchHistoryApiService, useValue: matchHistoryMock },
      { provide: ToastService, useValue: makeToastMock() },
    ],
  });

  const fixture = TestBed.createComponent(ResultsComponent);
  return { fixture, component: fixture.componentInstance, storeMock, routerMock, matchHistoryMock };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ResultsComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  // ── winner computed ────────────────────────────────────────────────────────

  describe('winner()', () => {
    it('returns the name of p1 when p1 has higher score', () => {
      const { component } = buildComponent();
      expect(component.winner()).toBe('Alice');
    });

    it('returns the name of p2 when p2 has higher score', () => {
      const storeMock = makeStoreMock(20, 35);
      const { component } = buildComponent(storeMock);
      expect(component.winner()).toBe('Bob');
    });

    it('returns Draw on equal scores', () => {
      const storeMock = makeStoreMock(25, 25);
      const { component } = buildComponent(storeMock);
      expect(component.winner()).toBe('Draw');
    });

    it('returns null when players array has fewer than 2 entries', () => {
      const storeMock = makeStoreMock();
      storeMock.players.set([]);
      const { component } = buildComponent(storeMock);
      expect(component.winner()).toBeNull();
    });
  });

  // ── isWinner ──────────────────────────────────────────────────────────────

  describe('isWinner()', () => {
    it('returns true for index 0 when p1 leads', () => {
      const { component } = buildComponent();
      expect(component.isWinner(0)).toBe(true);
    });

    it('returns false for index 0 when p2 leads', () => {
      const storeMock = makeStoreMock(10, 30);
      const { component } = buildComponent(storeMock);
      expect(component.isWinner(0)).toBe(false);
    });

    it('returns false for both on draw', () => {
      const storeMock = makeStoreMock(20, 20);
      const { component } = buildComponent(storeMock);
      expect(component.isWinner(0)).toBe(false);
      expect(component.isWinner(1)).toBe(false);
    });
  });

  // ── deriveTwoPOutcome ─────────────────────────────────────────────────────

  describe('deriveTwoPOutcome()', () => {
    it('returns win when p1 leads', () => {
      const { component } = buildComponent();
      expect(component.deriveTwoPOutcome()).toBe('win');
    });

    it('returns loss when p2 leads', () => {
      const storeMock = makeStoreMock(10, 40);
      const { component } = buildComponent(storeMock);
      expect(component.deriveTwoPOutcome()).toBe('loss');
    });

    it('returns draw when scores are equal', () => {
      const storeMock = makeStoreMock(20, 20);
      const { component } = buildComponent(storeMock);
      expect(component.deriveTwoPOutcome()).toBe('draw');
    });
  });

  // ── endConfig ─────────────────────────────────────────────────────────────

  describe('endConfig()', () => {
    it('returns null when players array is empty', () => {
      const storeMock = makeStoreMock();
      storeMock.players.set([]);
      const { component } = buildComponent(storeMock);
      expect(component.endConfig()).toBeNull();
    });

    it('returns shaped config with two players when data is present', () => {
      const { component } = buildComponent();
      const config = component.endConfig();
      expect(config).not.toBeNull();
      expect(config!.mode).toBe('two-player');
      expect(config!.players).toHaveLength(2);
      expect(config!.players[0].name).toBe('Alice');
    });
  });

  // ── playAgain ─────────────────────────────────────────────────────────────

  describe('playAgain()', () => {
    it('calls store.resetGame', () => {
      const { component, storeMock } = buildComponent();

      component.playAgain();

      expect(storeMock.resetGame).toHaveBeenCalled();
    });
  });

  // ── goHome (navigation assertion) ─────────────────────────────────────────

  describe('goHome()', () => {
    it('calls store.resetGame then navigates to /', () => {
      const { component, storeMock, routerMock } = buildComponent();
      const callOrder: string[] = [];
      storeMock.resetGame.mockImplementation(() => callOrder.push('resetGame'));
      routerMock.navigate.mockImplementation(() => { callOrder.push('navigate'); return Promise.resolve(true); });

      component.goHome();

      expect(callOrder).toEqual(['resetGame', 'navigate']);
      expect(routerMock.navigate).toHaveBeenCalledWith(['/']);
    });
  });

  // ── ngOnInit / saveMatchResult ─────────────────────────────────────────────

  describe('ngOnInit()', () => {
    it('calls matchHistoryApi.saveMatch when user is logged in', () => {
      const matchHistoryMock = makeMatchHistoryApiMock();
      const { component } = buildComponent(
        makeStoreMock(),
        makeRouterMock(),
        makeAuthMock('user-1'),
        matchHistoryMock,
      );

      component.ngOnInit();

      expect(matchHistoryMock.saveMatch).toHaveBeenCalled();
    });

    it('does NOT call saveMatch when there is no logged-in user', () => {
      const matchHistoryMock = makeMatchHistoryApiMock();
      const { component } = buildComponent(
        makeStoreMock(),
        makeRouterMock(),
        makeAuthMock(null),
        matchHistoryMock,
      );

      component.ngOnInit();

      expect(matchHistoryMock.saveMatch).not.toHaveBeenCalled();
    });
  });
});
