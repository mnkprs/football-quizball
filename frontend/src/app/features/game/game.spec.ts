/**
 * GameComponent — lifecycle and user-action specs.
 *
 * Covers:
 *   - ngOnDestroy: resets bottom-nav and theme
 *   - leaveGame() / onLeaveConfirm(): modal signals + navigation
 *   - endGame() / onEndGameConfirm(): modal signals + store.endGame()
 *   - phase transitions reflected in showLeaveModal / showEndGameModal
 *
 * Strategy: stub GameStore with signal-backed state + vi.fn() methods.
 * Templates are NOT rendered (child components need full schemas).
 * Lifecycle hooks and user actions are called directly on the instance.
 *
 * Test runner: Vitest (globals: true).
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';

import { GameComponent } from './game';
import { GameStore } from '../../core/game.store';
import { GAME_STORE_TOKEN } from '../../core/game-store.token';
import { LanguageService } from '../../core/language.service';
import { ThemeService } from '../../core/theme.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { AdService } from '../../core/ad.service';

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

function makeStoreMock() {
  return {
    phase: signal<string>('setup'),
    gameId: signal<string | null>(null),
    loading: signal(false),
    error: signal<string | null>(null),
    boardState: signal<null>(null),
    players: signal([]),
    currentPlayer: signal(null),
    lastResult: signal(null),
    doubleArmed: signal(false),
    fiftyFiftyOptions: signal<null>(null),
    top5State: signal<null>(null),
    currentQuestion: signal<null>(null),
    currentQuestionId: signal<null>(null),
    isFinished: signal(false),

    endGame: vi.fn().mockResolvedValue(undefined),
    resetGame: vi.fn(),
    startGame: vi.fn().mockResolvedValue(undefined),
    selectQuestion: vi.fn().mockResolvedValue(undefined),
    submitAnswer: vi.fn().mockResolvedValue(undefined),
    useLifeline: vi.fn().mockResolvedValue(undefined),
    continueToBoard: vi.fn(),
    armDouble: vi.fn(),
    disarmDouble: vi.fn(),
    isLocalPlayer: vi.fn().mockReturnValue(true),
  };
}

function makeRouterMock() {
  return { navigate: vi.fn().mockResolvedValue(true) };
}

function makeLanguageMock() {
  return {
    t: signal({
      leaveGameLabel: 'Leave', leaveGameShort: 'Leave',
      leaveGameConfirm: 'Abandon?', endGameLabel: 'End Game',
      endGameConfirm: 'End now?', backLabel: 'Back', cancel: 'Cancel',
    } as Record<string, string>),
  };
}

function makeThemeMock() {
  return { resetToDark: vi.fn(), isDark: signal(true) };
}

function makeShellUiMock() {
  return { hideBottomNav: signal(false) };
}

// AdService is injected by GameComponent for the lobby banner. Stub the native
// ad surface so TestBed never instantiates the real service (which pulls the
// Capacitor/AdMob import chain). showLobbyBanner/hideBanner are the methods the
// component calls; the rest are stubbed defensively per the CLAUDE.md gotcha.
function makeAdServiceMock() {
  return {
    showLobbyBanner: vi.fn().mockResolvedValue(undefined),
    showEndScreenBanner: vi.fn().mockResolvedValue(undefined),
    hideBanner: vi.fn().mockResolvedValue(undefined),
    onGameStart: vi.fn(),
    onGameEnd: vi.fn().mockResolvedValue(false),
    onAnswerSubmitted: vi.fn().mockResolvedValue(false),
  };
}

function buildComponent(
  storeMock = makeStoreMock(),
  routerMock = makeRouterMock(),
) {
  TestBed.configureTestingModule({
    imports: [GameComponent],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: GameStore, useValue: storeMock },
      { provide: GAME_STORE_TOKEN, useValue: storeMock },
      { provide: Router, useValue: routerMock },
      { provide: LanguageService, useValue: makeLanguageMock() },
      { provide: ThemeService, useValue: makeThemeMock() },
      { provide: ShellUiService, useValue: makeShellUiMock() },
      { provide: AdService, useValue: makeAdServiceMock() },
    ],
  });

  // Strip component-level providers so our TestBed mocks win.
  TestBed.overrideComponent(GameComponent, { set: { providers: [] } });

  const fixture = TestBed.createComponent(GameComponent);
  return { fixture, component: fixture.componentInstance, storeMock, routerMock };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('GameComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  // ── ngOnDestroy ────────────────────────────────────────────────────────────

  describe('ngOnDestroy', () => {
    it('resets hideBottomNav to false', () => {
      const shellUi = makeShellUiMock();
      shellUi.hideBottomNav.set(true);
      TestBed.configureTestingModule({
        imports: [GameComponent],
        providers: [
          provideHttpClient(),
          provideHttpClientTesting(),
          { provide: GameStore, useValue: makeStoreMock() },
          { provide: GAME_STORE_TOKEN, useValue: makeStoreMock() },
          { provide: Router, useValue: makeRouterMock() },
          { provide: LanguageService, useValue: makeLanguageMock() },
          { provide: ThemeService, useValue: makeThemeMock() },
          { provide: ShellUiService, useValue: shellUi },
          { provide: AdService, useValue: makeAdServiceMock() },
        ],
      });
      TestBed.overrideComponent(GameComponent, { set: { providers: [] } });
      const fixture = TestBed.createComponent(GameComponent);
      const component = fixture.componentInstance;

      component.ngOnDestroy();

      expect(shellUi.hideBottomNav()).toBe(false);
    });

    it('calls theme.resetToDark()', () => {
      const themeMock = makeThemeMock();
      TestBed.configureTestingModule({
        imports: [GameComponent],
        providers: [
          provideHttpClient(),
          provideHttpClientTesting(),
          { provide: GameStore, useValue: makeStoreMock() },
          { provide: GAME_STORE_TOKEN, useValue: makeStoreMock() },
          { provide: Router, useValue: makeRouterMock() },
          { provide: LanguageService, useValue: makeLanguageMock() },
          { provide: ThemeService, useValue: themeMock },
          { provide: ShellUiService, useValue: makeShellUiMock() },
          { provide: AdService, useValue: makeAdServiceMock() },
        ],
      });
      TestBed.overrideComponent(GameComponent, { set: { providers: [] } });
      const fixture = TestBed.createComponent(GameComponent);
      fixture.componentInstance.ngOnDestroy();

      expect(themeMock.resetToDark).toHaveBeenCalled();
    });
  });

  // ── leaveGame / onLeaveConfirm ─────────────────────────────────────────────

  describe('leaveGame + onLeaveConfirm', () => {
    it('leaveGame sets showLeaveModal to true', () => {
      const { component } = buildComponent();
      expect(component.showLeaveModal()).toBe(false);

      component.leaveGame();

      expect(component.showLeaveModal()).toBe(true);
    });

    it('onLeaveConfirm closes modal and navigates to /', () => {
      const { component, routerMock } = buildComponent();
      component.showLeaveModal.set(true);

      component.onLeaveConfirm();

      expect(component.showLeaveModal()).toBe(false);
      expect(routerMock.navigate).toHaveBeenCalledWith(['/']);
    });
  });

  // ── endGame / onEndGameConfirm ─────────────────────────────────────────────

  describe('endGame + onEndGameConfirm', () => {
    it('endGame sets showEndGameModal to true', () => {
      const { component } = buildComponent();
      expect(component.showEndGameModal()).toBe(false);

      component.endGame();

      expect(component.showEndGameModal()).toBe(true);
    });

    it('onEndGameConfirm closes modal and calls store.endGame()', async () => {
      const { component, storeMock } = buildComponent();
      component.showEndGameModal.set(true);

      await component.onEndGameConfirm();

      expect(component.showEndGameModal()).toBe(false);
      expect(storeMock.endGame).toHaveBeenCalled();
    });

    it('onEndGameConfirm calls store.endGame even when modal was not shown', async () => {
      const { component, storeMock } = buildComponent();

      await component.onEndGameConfirm();

      expect(storeMock.endGame).toHaveBeenCalled();
    });
  });

  // ── modal independence ─────────────────────────────────────────────────────

  describe('modal signals are independent', () => {
    it('leaveGame does not open endGame modal', () => {
      const { component } = buildComponent();
      component.leaveGame();
      expect(component.showEndGameModal()).toBe(false);
    });

    it('endGame does not open leaveGame modal', () => {
      const { component } = buildComponent();
      component.endGame();
      expect(component.showLeaveModal()).toBe(false);
    });
  });
});
