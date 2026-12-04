/**
 * LeaderboardComponent unit tests (Board tab, 2026-08 redesign).
 *
 * Strategy:
 *  - Provide lightweight stubs for the injected services using TestBed.overrideProvider.
 *  - leaderboardApi.getLeaderboard / getMyLeaderboardEntries return Observables
 *    via `of()` so the component's firstValueFrom() calls resolve immediately.
 *  - auth.sessionReady is a resolved Promise so load()'s await doesn't hang.
 *  - LanguageService + AuthModalService are dependency-free — the real ones inject.
 */

import { vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { signal, computed } from '@angular/core';
import { LeaderboardComponent } from './leaderboard';
import { LeaderboardApiService } from '../../core/leaderboard-api.service';
import { AuthService } from '../../core/auth.service';
import { AuthModalService } from '../../core/auth-modal.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { RefreshService } from '../../core/refresh.service';
import type {
  LeaderboardResponse,
  MyLeaderboardEntriesResponse,
} from '../../core/leaderboard-api.service';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const EMPTY_LEADERBOARD: LeaderboardResponse = {
  solo: [],
  soloWeekly: [],
  blitz: [],
  duel: [],
  logoDuel: [],
};

const EMPTY_ME: MyLeaderboardEntriesResponse = {
  soloMe: null,
  soloWeeklyMe: null,
  blitzMe: null,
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

function makeWeeklyEntry(id: string, score: number) {
  return {
    id,
    username: `user-${id}`,
    country_code: null,
    score,
    sessions: 3,
    best_session: score,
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

  TestBed.configureTestingModule({
    imports: [LeaderboardComponent],
    providers: [provideRouter([])],
  });
  TestBed.overrideProvider(LeaderboardApiService, { useValue: leaderboardApiStub });
  TestBed.overrideProvider(AuthService,           { useValue: authStub });
  TestBed.overrideProvider(ShellUiService,        { useValue: shellUiStub });
  TestBed.overrideProvider(RefreshService,        { useValue: refreshStub });

  const fixture: ComponentFixture<LeaderboardComponent> = TestBed.createComponent(LeaderboardComponent);
  const component = fixture.componentInstance;

  return { fixture, component, registerSpy, unregisterSpy };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('LeaderboardComponent — two-level navigation', () => {
  it('starts on Solo → Normal (the weekly Score board)', () => {
    const { component } = setup();
    expect(component.category()).toBe('solo');
    expect(component.boardKey()).toBe('soloNormal');
  });

  it('Solo → Hardcore maps to the all-time ELO board', () => {
    const { component } = setup();
    component.setSub('hardcore');
    expect(component.boardKey()).toBe('soloHC');
  });

  it('has exactly two categories: Solo and Duel (no Logo Quiz)', () => {
    const { component } = setup();
    expect(component.catTabs.map(t => t.id)).toEqual(['solo', 'duel']);
  });

  it('Duel category defaults to the trivia board and its pills switch to the logo duel board', () => {
    const { component } = setup();
    component.setCategory('duel');
    expect(component.boardKey()).toBe('duelTrivia');
    expect(component.subTabs().map(s => s.label)).toEqual(['Trivia', 'Logo']);
    component.setSub('logo');
    expect(component.boardKey()).toBe('logoDuel');
    expect(component.subTabs().find(s => s.active)?.id).toBe('logo');
    component.setSub('trivia');
    expect(component.boardKey()).toBe('duelTrivia');
  });

  it('the logo duel pill serves logoDuel rows as a win% board', async () => {
    const { component } = setup({
      leaderboardRes: { ...EMPTY_LEADERBOARD, logoDuel: [makeDuelEntry('u1', 1)] }, // 1W 1L → 50%
    });
    await component.load();
    component.setCategory('duel');
    component.setSub('logo');
    const rows = component.activeRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].scoreDisplay).toBe('50%');
    expect(component.meBarKind()).toBe('ratio');
  });

  it('Pyramid is not a board — boardKey is null', () => {
    const { component } = setup();
    component.setCategory('pyramid');
    expect(component.boardKey()).toBeNull();
    expect(component.subTabs()).toHaveLength(0);
  });

  it('sub-selection is remembered per category', () => {
    const { component } = setup();
    component.setSub('hardcore');           // solo → hardcore
    component.setCategory('duel');
    component.setSub('logo');               // duel → logo
    component.setCategory('solo');
    expect(component.boardKey()).toBe('soloHC');
    component.setCategory('duel');
    expect(component.boardKey()).toBe('logoDuel');
  });
});

describe('LeaderboardComponent — board rows', () => {
  it('soloNormal serves weekly ladder rows with PTS label', async () => {
    const { component } = setup({
      leaderboardRes: {
        ...EMPTY_LEADERBOARD,
        soloWeekly: [makeWeeklyEntry('u1', 3120), makeWeeklyEntry('u2', 1800)],
      },
    });
    await component.load();
    const rows = component.activeRows();
    expect(rows).toHaveLength(2);
    expect(rows[0].scoreLabel).toBe('PTS');
    expect(rows[0].rank).toBe(1);
    expect(rows[0].tier).toBeUndefined();
  });

  it('soloHC serves ELO rows with tier metadata', async () => {
    const { component } = setup({
      leaderboardRes: {
        ...EMPTY_LEADERBOARD,
        solo: [makeSoloEntry('u1', 1800)],
      },
    });
    await component.load();
    component.setSub('hardcore');
    const rows = component.activeRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].scoreLabel).toBe('ELO');
    expect(rows[0].tier).toBe('starting_xi');
  });

  it('duel boards display win % as the score', async () => {
    const { component } = setup({
      leaderboardRes: {
        ...EMPTY_LEADERBOARD,
        duel: [makeDuelEntry('u1', 3)], // 3W 1L → 75%
      },
    });
    await component.load();
    component.setCategory('duel');
    const rows = component.activeRows();
    expect(rows[0].scoreDisplay).toBe('75%');
    expect(rows[0].scoreLabel).toBe('Win %');
    expect(rows[0].meta).toBe('3W · 1L');
  });

  it('a missing soloWeekly payload (old backend) degrades to an empty board', async () => {
    const { soloWeekly, ...withoutWeekly } = EMPTY_LEADERBOARD;
    const { component } = setup({ leaderboardRes: withoutWeekly as LeaderboardResponse });
    await component.load();
    expect(component.activeRows()).toHaveLength(0);
  });
});

describe('LeaderboardComponent — me-bar (outside-only)', () => {
  it('hidden when logged out', async () => {
    const { component } = setup({ isLoggedIn: false });
    await component.load();
    expect(component.showMeBar()).toBe(false);
  });

  it('hidden when the user is visible in the list', async () => {
    const { component } = setup({
      isLoggedIn: true,
      leaderboardRes: {
        ...EMPTY_LEADERBOARD,
        soloWeekly: [makeWeeklyEntry('u1', 3120)], // u1 = logged-in user
      },
      meRes: { ...EMPTY_ME, soloWeeklyMe: { ...makeWeeklyEntry('u1', 3120), rank: 1 } },
    });
    await component.load();
    expect(component.showMeBar()).toBe(false);
  });

  it('shown when the user is ranked outside the visible list', async () => {
    const { component } = setup({
      isLoggedIn: true,
      leaderboardRes: {
        ...EMPTY_LEADERBOARD,
        soloWeekly: [makeWeeklyEntry('u2', 3120)],
      },
      meRes: { ...EMPTY_ME, soloWeeklyMe: { ...makeWeeklyEntry('u1', 900), rank: 14 } },
    });
    await component.load();
    expect(component.showMeBar()).toBe(true);
    expect(component.activeMeRow()!.rank).toBe(14);
    expect(component.meBarKind()).toBe('pts');
  });

  it('duel me-bar hides unranked users (rank 0 = below the min-games bar)', async () => {
    const { component } = setup({
      isLoggedIn: true,
      leaderboardRes: { ...EMPTY_LEADERBOARD, duel: [makeDuelEntry('u2', 5)] },
      meRes: {
        ...EMPTY_ME,
        duelMe: { user_id: 'u1', username: 'user-u1', wins: 1, losses: 1, games_played: 2, rank: 0 },
      },
    });
    await component.load();
    component.setCategory('duel');
    expect(component.showMeBar()).toBe(false);
  });

  it('duel me-bar shows eligible players even at 0 wins (bottom of the win%-ladder)', async () => {
    const { component } = setup({
      isLoggedIn: true,
      leaderboardRes: { ...EMPTY_LEADERBOARD, duel: [makeDuelEntry('u2', 5)] },
      meRes: {
        ...EMPTY_ME,
        duelMe: { user_id: 'u1', username: 'user-u1', wins: 0, losses: 4, games_played: 4, rank: 9 },
      },
    });
    await component.load();
    component.setCategory('duel');
    expect(component.showMeBar()).toBe(true);
    expect(component.activeMeRow()!.scoreDisplay).toBe('0%');
    expect(component.meBarKind()).toBe('ratio');
  });

  it('ELO me-bar carries tier progress toward the next tier', async () => {
    const { component } = setup({
      isLoggedIn: true,
      leaderboardRes: { ...EMPTY_LEADERBOARD, solo: [makeSoloEntry('u2', 1900)] },
      meRes: { ...EMPTY_ME, soloMe: { ...makeSoloEntry('u1', 1240), rank: 12 } },
    });
    await component.load();
    component.setSub('hardcore');
    expect(component.meBarKind()).toBe('elo');
    expect(component.meBarNextText()).toBe('60 from Pro');
  });
});

describe('LeaderboardComponent — nudges + states', () => {
  it('sign-in nudge shows only for logged-out users on board tabs', async () => {
    const { component } = setup({ isLoggedIn: false });
    await component.load();
    expect(component.showSignin()).toBe(true);
    component.setCategory('pyramid');
    expect(component.showSignin()).toBe(false);
  });

  it('invite nudge shows on sparse boards (fewer than 5 rows)', async () => {
    const { component } = setup({
      leaderboardRes: {
        ...EMPTY_LEADERBOARD,
        soloWeekly: [1, 2, 3, 4].map(i => makeWeeklyEntry(`u${i}`, 1000 - i)),
      },
    });
    await component.load();
    expect(component.showInvite()).toBe(true);
  });

  it('invite nudge hidden on full boards', async () => {
    const { component } = setup({
      leaderboardRes: {
        ...EMPTY_LEADERBOARD,
        soloWeekly: [1, 2, 3, 4, 5].map(i => makeWeeklyEntry(`u${i}`, 1000 - i)),
      },
    });
    await component.load();
    expect(component.showInvite()).toBe(false);
  });

  it('weekly board note falls back when the backend omits the reset stamp', async () => {
    const { component } = setup();
    await component.load();
    expect(component.weeklyResetText()).toBe('resets Monday 00:00 UTC');
    expect(component.boardNote()!.icon).toBe('update');
  });

  it('weekly board note renders a relative countdown from the backend stamp', async () => {
    const { component } = setup({
      leaderboardRes: {
        ...EMPTY_LEADERBOARD,
        soloWeeklyResetsAt: new Date(Date.now() + 2 * 86_400_000 + 3 * 3_600_000).toISOString(),
      },
    });
    await component.load();
    expect(component.weeklyResetText()).toMatch(/^resets in 2d [23]h$/);
  });

  it('ELO boards note all-time semantics, duel boards omit the ELO wording', async () => {
    const { component } = setup();
    await component.load();
    component.setSub('hardcore');
    expect(component.boardNote()!.text).toContain('ELO never resets');
    component.setCategory('duel');
    expect(component.boardNote()!.text).toBe('All-time — never resets');
  });

  it('openAuth opens the auth modal', () => {
    const { component } = setup();
    component.openAuth();
    expect(TestBed.inject(AuthModalService).isOpen()).toBe(true);
  });
});

describe('LeaderboardComponent — Pyramid tab', () => {
  it('renders 7 tiers, high to low', () => {
    const { component } = setup();
    const tiers = component.pyramidTiers();
    expect(tiers).toHaveLength(7);
    expect(tiers[0].id).toBe('goat');
    expect(tiers[6].id).toBe('sunday_league');
  });

  it('marks no tier for logged-out users and shows the starter footer', async () => {
    const { component } = setup({ isLoggedIn: false });
    await component.load();
    expect(component.pyramidTiers().some(t => t.isYou)).toBe(false);
    expect(component.pyramidFooter()).toBe('Everyone starts as a Substitute (1000 ELO)');
  });

  it('YOU marker follows the solo ELO', async () => {
    const { component } = setup({
      isLoggedIn: true,
      meRes: { ...EMPTY_ME, soloMe: { ...makeSoloEntry('u1', 1700), rank: 2 } },
    });
    await component.load();
    const you = component.pyramidTiers().find(t => t.isYou);
    expect(you?.id).toBe('starting_xi');
    expect(component.pyramidFooter()).toContain('1,700 ELO');
  });
});

describe('LeaderboardComponent — loading + error', () => {
  it('shows the skeleton only while an initial load is in flight', async () => {
    const { component } = setup();
    expect(component.showSkeleton()).toBe(false);
    const pending = component.load();
    expect(component.loading()).toBe(true);
    expect(component.showSkeleton()).toBe(true);
    await pending;
    expect(component.showSkeleton()).toBe(false);
  });

  it('silent load() keeps the board on screen (no skeleton flash)', async () => {
    const { component } = setup({
      leaderboardRes: { ...EMPTY_LEADERBOARD, soloWeekly: [makeWeeklyEntry('u1', 100)] },
    });
    await component.load();
    const loadPromise = component.load(true);
    expect(component.loading()).toBe(false);
    expect(component.showBoard()).toBe(true);
    await loadPromise;
  });

  it('a server-side board failure shows the error card for that board only', async () => {
    const { component } = setup({
      leaderboardRes: {
        ...EMPTY_LEADERBOARD,
        solo: [makeSoloEntry('u1', 1500)],
        failedBoards: ['soloWeekly'],
      },
    });
    await component.load();
    // Active board (Solo → Normal = soloWeekly) failed server-side.
    expect(component.activeBoardFailed()).toBe(true);
    expect(component.showBoard()).toBe(false);
    expect(component.showBoardError()).toBe(true);
    expect(component.boardNote()).toBeNull();
    // A healthy sibling board still renders.
    component.setSub('hardcore');
    expect(component.activeBoardFailed()).toBe(false);
    expect(component.showBoard()).toBe(true);
  });

  it('a failed load sets the error and hides the board', async () => {
    const { component } = setup();
    const api = TestBed.inject(LeaderboardApiService) as { getLeaderboard: () => unknown };
    api.getLeaderboard = () => { throw new Error('network'); };
    await component.load();
    expect(component.error()).toBeTruthy();
    expect(component.showBoard()).toBe(false);
  });
});

describe('LeaderboardComponent — lifecycle', () => {
  it('registers a refresh handler on ngOnInit', async () => {
    const { component, registerSpy } = setup();
    component.ngOnInit();
    await Promise.resolve();
    expect(registerSpy).toHaveBeenCalledTimes(1);
  });

  it('unregisters the refresh handler on ngOnDestroy', () => {
    const { component, unregisterSpy } = setup();
    component.ngOnDestroy();
    expect(unregisterSpy).toHaveBeenCalledTimes(1);
  });
});
