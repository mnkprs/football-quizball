/**
 * LeaderboardComponent unit tests.
 *
 * Strategy:
 *  - Provide lightweight stubs for all injected services using TestBed.overrideProvider.
 *  - leaderboardApi.getLeaderboard / getMyLeaderboardEntries return Observables
 *    via `of()` so the component's firstValueFrom() calls resolve immediately.
 *  - auth.sessionReady is a resolved Promise so load()'s await doesn't hang.
 *  - Use vi.fn() from vitest globals for call-count assertions.
 */

import { vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { signal, computed } from '@angular/core';
import { LeaderboardComponent } from './leaderboard';
import { LeaderboardApiService } from '../../core/leaderboard-api.service';
import { AuthService } from '../../core/auth.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { RefreshService } from '../../core/refresh.service';
import { LanguageService } from '../../core/language.service';
import type {
  LeaderboardResponse,
  MyLeaderboardEntriesResponse,
} from '../../core/leaderboard-api.service';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const EMPTY_LEADERBOARD: LeaderboardResponse = {
  solo: [],
  blitz: [],
  logoQuiz: [],
  logoQuizHardcore: [],
  duel: [],
  logoDuel: [],
};

const EMPTY_ME: MyLeaderboardEntriesResponse = {
  soloMe: null,
  blitzMe: null,
  logoQuizMe: null,
  logoQuizHardcoreMe: null,
  duelMe: null,
  logoDuelMe: null,
};

function makeSoloEntry(id: string, elo: number) {
  return {
    id,
    username: `user-${id}`,
    elo,
    games_played: 10,
    questions_answered: 100,
    correct_answers: 70,
  };
}

function makeDuelEntry(id: string, wins: number) {
  return { user_id: id, username: `user-${id}`, wins, losses: 1, games_played: wins + 1 };
}

// ---------------------------------------------------------------------------
// Service stub factory
// ---------------------------------------------------------------------------

interface SetupOptions {
  leaderboardRes?: LeaderboardResponse;
  meRes?: MyLeaderboardEntriesResponse;
  isLoggedIn?: boolean;
}

function setup(opts: SetupOptions = {}) {
  const {
    leaderboardRes = EMPTY_LEADERBOARD,
    meRes = EMPTY_ME,
    isLoggedIn = false,
  } = opts;

  const registerSpy = vi.fn();
  const unregisterSpy = vi.fn();

  const leaderboardApiStub = {
    getLeaderboard: () => of(leaderboardRes),
    getMyLeaderboardEntries: () => of(meRes),
  };

  const authStub = {
    user: signal(isLoggedIn ? { id: 'u1', email: 'test@test.com' } : null),
    isLoggedIn: computed(() => isLoggedIn),
    sessionReady: Promise.resolve(),
    accessToken: signal<string | null>(null),
  };

  const shellUiStub = {
    showTopNavBar: signal(false),
    hideBottomNav: signal(false),
  };

  const refreshStub = {
    register: registerSpy,
    unregister: unregisterSpy,
    hasHandler: signal(false),
    pullPx: signal(0),
    isPulling: signal(false),
    isReady: signal(false),
    isLoading: signal(false),
  };

  const langStub = {
    t: () => ({
      lbTitle: 'League Table',
      lbNoPlayers: 'No solo players yet.',
      lbNoLogoQuiz: 'No Logo Quiz scores yet.',
      lbYourRank: 'Your position',
      lbLoadFailed: "Couldn't load leaderboard.",
    }),
  };

  TestBed.configureTestingModule({
    imports: [LeaderboardComponent],
    providers: [provideRouter([])],
  });
  TestBed.overrideProvider(LeaderboardApiService, { useValue: leaderboardApiStub });
  TestBed.overrideProvider(AuthService,           { useValue: authStub });
  TestBed.overrideProvider(ShellUiService,        { useValue: shellUiStub });
  TestBed.overrideProvider(RefreshService,        { useValue: refreshStub });
  TestBed.overrideProvider(LanguageService,       { useValue: langStub });

  const fixture: ComponentFixture<LeaderboardComponent> = TestBed.createComponent(LeaderboardComponent);
  const component = fixture.componentInstance;

  return { fixture, component, registerSpy, unregisterSpy };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('LeaderboardComponent — tab switching', () => {
  it('starts on the solo tab by default', () => {
    const { component } = setup();
    expect(component.activeTab()).toBe('solo');
  });

  it('switches to logoQuiz tab on setActiveTab("logoQuiz")', () => {
    const { component } = setup();
    component.setActiveTab('logoQuiz');
    expect(component.activeTab()).toBe('logoQuiz');
  });

  it('switches to duel tab on setActiveTab("duel")', () => {
    const { component } = setup();
    component.setActiveTab('duel');
    expect(component.activeTab()).toBe('duel');
  });

  it('ignores invalid tab ids — activeTab stays unchanged', () => {
    const { component } = setup();
    component.setActiveTab('invalidTab');
    expect(component.activeTab()).toBe('solo');

    component.setActiveTab('duel');
    component.setActiveTab('__proto__');
    expect(component.activeTab()).toBe('duel');
  });

  it('switches back to solo from duel', () => {
    const { component } = setup();
    component.setActiveTab('duel');
    component.setActiveTab('solo');
    expect(component.activeTab()).toBe('solo');
  });

  it('exposes exactly 3 tabs via modeTabs', () => {
    const { component } = setup();
    expect(component.modeTabs).toHaveLength(3);
    const ids = component.modeTabs.map(t => t.id);
    expect(ids).toContain('solo');
    expect(ids).toContain('logoQuiz');
    expect(ids).toContain('duel');
  });
});

describe('LeaderboardComponent — loading state', () => {
  it('loading signal is false before ngOnInit', () => {
    const { component } = setup();
    expect(component.loading()).toBe(false);
  });

  it('loading signal is true at the start of a non-silent load() call', async () => {
    // Use a sessionReady that never resolves so load() stays in-flight
    const neverResolvingAuth = {
      user: signal(null),
      isLoggedIn: computed(() => false),
      sessionReady: new Promise<void>(() => { /* never resolves */ }),
      accessToken: signal<string | null>(null),
    };
    const shellUiStub = { showTopNavBar: signal(false), hideBottomNav: signal(false) };
    const refreshStub = { register: vi.fn(), unregister: vi.fn() };
    const langStub = { t: () => ({ lbLoadFailed: 'Error' }) };
    const leaderboardApiStub = {
      getLeaderboard: () => of(EMPTY_LEADERBOARD),
      getMyLeaderboardEntries: () => of(EMPTY_ME),
    };

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [LeaderboardComponent],
      providers: [provideRouter([])],
    });
    TestBed.overrideProvider(LeaderboardApiService, { useValue: leaderboardApiStub });
    TestBed.overrideProvider(AuthService,           { useValue: neverResolvingAuth });
    TestBed.overrideProvider(ShellUiService,        { useValue: shellUiStub });
    TestBed.overrideProvider(RefreshService,        { useValue: refreshStub });
    TestBed.overrideProvider(LanguageService,       { useValue: langStub });

    const fixture = TestBed.createComponent(LeaderboardComponent);
    const component = fixture.componentInstance;

    // Start load() without awaiting — it's paused at sessionReady
    const pending = component.load();
    expect(component.loading()).toBe(true);

    // Clean up the dangling promise to prevent unhandled rejection
    pending.catch(() => {});
  });

  it('loading returns to false after a successful load()', async () => {
    const { component } = setup({ leaderboardRes: EMPTY_LEADERBOARD });
    await component.load();
    expect(component.loading()).toBe(false);
  });

  it('silent load() does not set loading to true', async () => {
    const { component } = setup({ leaderboardRes: EMPTY_LEADERBOARD });
    await component.load(); // prime the initial state
    const loadPromise = component.load(true); // silent=true
    expect(component.loading()).toBe(false); // no loading flash
    await loadPromise;
  });
});

describe('LeaderboardComponent — empty state computed rows', () => {
  it('soloRows is empty when API returns no solo entries', async () => {
    const { component } = setup({ leaderboardRes: EMPTY_LEADERBOARD });
    await component.load();
    expect(component.soloRows()).toHaveLength(0);
  });

  it('soloRows is populated when API returns solo entries', async () => {
    const { component } = setup({
      leaderboardRes: {
        ...EMPTY_LEADERBOARD,
        solo: [makeSoloEntry('u1', 1800), makeSoloEntry('u2', 1700)],
      },
    });
    await component.load();
    expect(component.soloRows()).toHaveLength(2);
  });

  it('logoQuizRows is empty when API returns no logoQuiz entries', async () => {
    const { component } = setup({ leaderboardRes: EMPTY_LEADERBOARD });
    await component.load();
    expect(component.logoQuizRows()).toHaveLength(0);
  });

  it('logoDuelRows is empty when API returns no logoDuel entries', async () => {
    const { component } = setup({ leaderboardRes: EMPTY_LEADERBOARD });
    await component.load();
    expect(component.logoDuelRows()).toHaveLength(0);
  });

  it('logoDuelRows is populated when API returns logoDuel entries', async () => {
    const { component } = setup({
      leaderboardRes: {
        ...EMPTY_LEADERBOARD,
        logoDuel: [makeDuelEntry('u1', 5), makeDuelEntry('u2', 3)],
      },
    });
    await component.load();
    expect(component.logoDuelRows()).toHaveLength(2);
  });

  // soloRows assigns rank by position (1-indexed, sequential) — no DB rank used
  it('soloRows assigns sequential position-based ranks starting at 1', async () => {
    const { component } = setup({
      leaderboardRes: {
        ...EMPTY_LEADERBOARD,
        solo: [makeSoloEntry('u1', 1800), makeSoloEntry('u2', 1700), makeSoloEntry('u3', 1600)],
      },
    });
    await component.load();
    const rows = component.soloRows();
    expect(rows[0].rank).toBe(1);
    expect(rows[1].rank).toBe(2);
    expect(rows[2].rank).toBe(3);
  });
});

describe('LeaderboardComponent — "me" row and hasAnyMyRank', () => {
  it('hasAnyMyRank is false when user is logged out', async () => {
    const { component } = setup({ isLoggedIn: false });
    await component.load();
    expect(component.hasAnyMyRank()).toBe(false);
  });

  it('hasAnyMyRank is false when logged in but has no ranked entries', async () => {
    const { component } = setup({ isLoggedIn: true, meRes: EMPTY_ME });
    await component.load();
    expect(component.hasAnyMyRank()).toBe(false);
  });

  it('hasAnyMyRank is true when logged in and soloMeRow is present', async () => {
    const soloMeEntry = { ...makeSoloEntry('u1', 1600), rank: 3 };
    const { component } = setup({
      isLoggedIn: true,
      meRes: { ...EMPTY_ME, soloMe: soloMeEntry as any },
    });
    await component.load();
    expect(component.hasAnyMyRank()).toBe(true);
  });
});

describe('LeaderboardComponent — legend dialog signals', () => {
  it('showLegend is false initially', () => {
    const { component } = setup();
    expect(component.showLegend()).toBe(false);
  });

  it('openLegend() sets showLegend to true', () => {
    const { component } = setup();
    component.openLegend();
    expect(component.showLegend()).toBe(true);
  });

  it('closeLegend() sets showLegend to false', () => {
    const { component } = setup();
    component.openLegend();
    component.closeLegend();
    expect(component.showLegend()).toBe(false);
  });

  it('onLegendDialogClose resets showLegend when signal is true', () => {
    const { component } = setup();
    component.openLegend();
    component.onLegendDialogClose();
    expect(component.showLegend()).toBe(false);
  });
});

describe('LeaderboardComponent — lifecycle', () => {
  it('registers a refresh handler on ngOnInit', async () => {
    const { component, registerSpy } = setup({ leaderboardRes: EMPTY_LEADERBOARD });
    component.ngOnInit();
    // Let ngOnInit's async load chain start
    await Promise.resolve();
    expect(registerSpy).toHaveBeenCalledTimes(1);
  });

  it('unregisters the refresh handler on ngOnDestroy', () => {
    const { component, unregisterSpy } = setup({ leaderboardRes: EMPTY_LEADERBOARD });
    component.ngOnDestroy();
    expect(unregisterSpy).toHaveBeenCalledTimes(1);
  });
});
