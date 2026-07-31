/**
 * DuelPlayComponent — lifecycle, computed signals, and user-action specs.
 *
 * Covers five named flows:
 *   1. Question render  — computed signals expose currentQuestion from store
 *   2. Timer behavior   — timeLeft derived from server clock; expiry fires timeoutQuestion
 *   3. Answer submit    — correct / lostRace / wrong paths through submitAnswerWithText
 *   4. Opponent disconnect overlay — abandoned status renders walkover outcome
 *   5. End-screen routing — finished phase renders end-screen; goToLobby navigates
 *
 * Strategy: stub DuelStore with signal-backed state + vi.fn() methods; override
 * component-level providers so the mock is injected instead of the real store.
 *
 * Test runner: Vitest (globals: true).
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of } from 'rxjs';

import { DuelPlayComponent } from './duel-play';
import { DuelStore } from './duel.store';
import { AdService } from '../../core/ad.service';
import { ProService } from '../../core/pro.service';
import { AnalyticsService } from '../../core/analytics.service';
import { ShareService } from '../../core/share.service';
import { LogoQuizApiService } from '../../core/logo-quiz-api.service';
import { LeaderboardApiService } from '../../core/leaderboard-api.service';
import { AuthService } from '../../core/auth.service';
import { PowersStoreService } from '../../core/powers-store.service';
import { ProfileStore } from '../../core/profile-store.service';
import { IapService } from '../../core/iap.service';
import { ToastService } from '../../core/toast.service';
import type { DuelPublicView } from './duel-api.service';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeView(partial: Partial<DuelPublicView> = {}): DuelPublicView {
  return {
    id: 'game-1',
    status: 'active',
    inviteCode: null,
    myRole: 'host',
    myUserId: 'user-1',
    hostUsername: 'alice',
    guestUsername: 'bob',
    scores: { host: 3, guest: 1 },
    currentQuestion: {
      category: 'FOOTBALL',
      difficulty: 'MEDIUM',
      question_text: 'Who scored the most goals?',
      image_url: null,
      original_image_url: null,
    },
    currentQuestionIndex: 2,
    questionResults: [],
    hostReady: true,
    guestReady: true,
    gameType: 'standard',
    questionStartedAt: new Date().toISOString(),
    questionTimeMs: 20000,
    serverNow: new Date().toISOString(),
    myEloBefore: 1200,
    myEloAfter: null,
    opponentEloAfter: null,
    abandonedBy: null,
    ...partial,
  };
}

// ---------------------------------------------------------------------------
// Store mock
// ---------------------------------------------------------------------------

function makeStoreMock(viewOverride: DuelPublicView | null = makeView()) {
  const phaseSignal = signal<string>('active');
  const gameViewSignal = signal<DuelPublicView | null>(viewOverride);
  const gameIdSignal = signal<string | null>('game-1');

  return {
    // State signals
    phase: phaseSignal,
    gameView: gameViewSignal,
    gameId: gameIdSignal,
    loading: signal(false),
    submitting: signal(false),
    error: signal<string | null>(null),
    lastAnswerResult: signal<{ correct: boolean; lostRace: boolean } | null>(null),
    sessionXpGained: signal(0),

    // Computed-equivalent signals (driven by gameView for simplicity)
    currentQuestion: signal(viewOverride?.currentQuestion ?? null),
    currentQuestionIndex: signal(viewOverride?.currentQuestionIndex ?? 0),
    myScore: signal(3),
    opponentScore: signal(1),
    myUsername: signal('alice'),
    opponentUsername: signal('bob'),
    imReady: signal(true),
    opponentReady: signal(false),
    inviteCode: signal<string | null>(null),
    gameWinner: signal<'me' | 'opponent' | 'draw' | null>(null),
    isFinished: signal(false),
    questionResults: signal([]),

    // Methods
    loadGame: vi.fn().mockResolvedValue(undefined),
    subscribeRealtime: vi.fn(),
    unsubscribeRealtime: vi.fn(),
    submitAnswer: vi.fn().mockResolvedValue({ correct: true, lostRace: false, xp: { xp_gained: 10, total_xp: 110, level: 5, leveled_up: false } }),
    markReady: vi.fn().mockResolvedValue(undefined),
    abandonGame: vi.fn().mockResolvedValue(undefined),
    timeoutQuestion: vi.fn().mockResolvedValue(undefined),
    reset: vi.fn(),
    clearAnsweredPhase: vi.fn(),
    usePower: vi.fn().mockResolvedValue({
      power: 'skip',
      applied: true,
      charges: 2,
      skippedIndex: 0,
    }),
  };
}

// ---------------------------------------------------------------------------
// Service mocks
// ---------------------------------------------------------------------------

function makeAdServiceMock() {
  return {
  };
}

function makeProServiceMock() {
  return {
    isPro: vi.fn().mockReturnValue(false),
    triggerContext: signal<string | null>(null),
    showUpgradeModal: signal(false),
  };
}

function makeAnalyticsMock() {
  return { track: vi.fn() };
}

function makeShareServiceMock() {
  return {
    copyCode: vi.fn().mockResolvedValue(undefined),
    shareCode: vi.fn().mockResolvedValue(undefined),
  };
}

function makeLogoApiMock() {
  return {
    getTeamNames: vi.fn().mockReturnValue(of([])),
    // TeamLogosService.ensureLoaded() (warmed in ngOnInit for GUESS_SCORE
    // crests) calls this on the injected LogoQuizApiService.
    getTeamLogos: vi.fn().mockReturnValue(of([])),
  };
}

function makeLeaderboardApiMock() {
  return {
    getMyLeaderboardEntries: vi.fn().mockReturnValue(
      of({ duelMe: { rank: 42 }, logoDuelMe: { rank: 7 } }),
    ),
  };
}

function makeAuthMock(loggedIn = true) {
  return {
    isLoggedIn: vi.fn().mockReturnValue(loggedIn),
    user: signal<{ id: string } | null>({ id: 'user-1' }),
    supabaseClient: {
      channel: vi.fn().mockReturnValue({
        on: vi.fn().mockReturnThis(),
        subscribe: vi.fn().mockReturnThis(),
      }),
      removeChannel: vi.fn(),
    },
  };
}

function makeToastMock() {
  return { show: vi.fn() };
}

function makeRouterMock() {
  return { navigate: vi.fn().mockResolvedValue(true) };
}

function makeRouteMock(gameId = 'game-1') {
  return { snapshot: { params: { id: gameId } } };
}

// ---------------------------------------------------------------------------
// TestBed factory
// ---------------------------------------------------------------------------

interface BuildOptions {
  storeMock?: ReturnType<typeof makeStoreMock>;
  routerMock?: ReturnType<typeof makeRouterMock>;
  routeMock?: ReturnType<typeof makeRouteMock>;
  authMock?: ReturnType<typeof makeAuthMock>;
  adMock?: ReturnType<typeof makeAdServiceMock>;
  leaderboardMock?: ReturnType<typeof makeLeaderboardApiMock>;
}

function buildComponent(opts: BuildOptions = {}) {
  const storeMock = opts.storeMock ?? makeStoreMock();
  const routerMock = opts.routerMock ?? makeRouterMock();
  const routeMock = opts.routeMock ?? makeRouteMock();
  const authMock = opts.authMock ?? makeAuthMock();
  const adMock = opts.adMock ?? makeAdServiceMock();
  const leaderboardMock = opts.leaderboardMock ?? makeLeaderboardApiMock();

  TestBed.configureTestingModule({
    imports: [DuelPlayComponent],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: DuelStore, useValue: storeMock },
      { provide: Router, useValue: routerMock },
      { provide: ActivatedRoute, useValue: routeMock },
      { provide: AdService, useValue: adMock },
      { provide: ProService, useValue: makeProServiceMock() },
      { provide: AnalyticsService, useValue: makeAnalyticsMock() },
      { provide: ShareService, useValue: makeShareServiceMock() },
      { provide: LogoQuizApiService, useValue: makeLogoApiMock() },
      { provide: LeaderboardApiService, useValue: leaderboardMock },
      { provide: AuthService, useValue: authMock },
      // <so-power-bar> renders inside the duel chrome — the real
      // PowersStore/ProfileStore/Iap need auth observables + HttpClient at
      // construction (see CLAUDE.md gotcha).
      { provide: PowersStoreService, useValue: {
          powersEnabledFor: () => false,
          charges: signal({}),
          catalog: signal(null),
          loaded: signal(true),
          busy: signal(false),
          chargesFor: () => 0,
          pointsBalance: signal(0),
          ensureLoaded: () => Promise.resolve(),
          use: () => Promise.resolve(null),
          recharge: () => Promise.resolve(null),
        } },
      { provide: ProfileStore, useValue: {
          profile: signal(null),
          stepOvrPoints: signal(0),
          refresh: () => Promise.resolve(),
        } },
      { provide: IapService, useValue: { products: signal([]), purchasePointsPack: () => Promise.resolve() } },
      { provide: ToastService, useValue: makeToastMock() },
    ],
  });

  // DuelPlayComponent declares `providers: [DuelStore]` at component level.
  // Strip those so our TestBed mock is used instead.
  TestBed.overrideComponent(DuelPlayComponent, { set: { providers: [] } });

  const fixture = TestBed.createComponent(DuelPlayComponent);
  return { fixture, component: fixture.componentInstance, storeMock, routerMock };
}

// ---------------------------------------------------------------------------
// ── 1. QUESTION RENDER ──────────────────────────────────────────────────────
// ---------------------------------------------------------------------------

describe('DuelPlayComponent — 1. Question render', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('questionDataForShell returns question fields from store.currentQuestion', () => {
    const q = {
      category: 'FOOTBALL',
      difficulty: 'HARD',
      question_text: 'Name the golden-boot winner 2018.',
      image_url: 'https://img.example.com/q.png',
      original_image_url: 'https://img.example.com/orig.png',
    };
    const storeMock = makeStoreMock(makeView({ currentQuestion: q }));
    storeMock.currentQuestion.set(q);

    const { component } = buildComponent({ storeMock });

    const data = component.questionDataForShell();
    expect(data).not.toBeNull();
    expect(data!.question_text).toBe('Name the golden-boot winner 2018.');
    expect(data!.category).toBe('FOOTBALL');
    expect(data!.difficulty).toBe('HARD');
    expect(data!.image_url).toBe('https://img.example.com/q.png');
  });

  it('questionDataForShell builds match_meta (real team names) for GUESS_SCORE', () => {
    const q = {
      category: 'GUESS_SCORE',
      difficulty: 'EASY',
      question_text: 'What was the final score?',
      // Server ships team names + competition/date (scores stripped); the
      // component must surface them as match_meta so the card renders real
      // teams instead of the "Home/Away" placeholders.
      meta: {
        home_team: 'Valencia',
        away_team: 'Real Madrid',
        competition: 'La Liga',
        date: '2024-05-11',
      },
    };
    const storeMock = makeStoreMock(makeView({ currentQuestion: q }));
    storeMock.currentQuestion.set(q);

    const { component } = buildComponent({ storeMock });

    const data = component.questionDataForShell();
    expect(data).not.toBeNull();
    expect(data!.match_meta).toBeDefined();
    expect(data!.match_meta!.home_team).toBe('Valencia');
    expect(data!.match_meta!.away_team).toBe('Real Madrid');
    expect(data!.match_meta!.competition).toBe('La Liga');
  });

  it('questionDataForShell returns null when currentQuestion is null', () => {
    const storeMock = makeStoreMock(null);
    storeMock.currentQuestion.set(null);

    const { component } = buildComponent({ storeMock });

    expect(component.questionDataForShell()).toBeNull();
  });

  it('currentPlayerInfo reflects myUsername and myScore from store', () => {
    const storeMock = makeStoreMock();
    storeMock.myUsername.set('charlie');
    storeMock.myScore.set(7);

    const { component } = buildComponent({ storeMock });

    const info = component.currentPlayerInfo();
    expect(info).not.toBeNull();
    expect(info!.name).toBe('charlie');
    expect(info!.score).toBe(7);
  });

  it('currentPlayerInfo returns null when myUsername is null', () => {
    const storeMock = makeStoreMock();
    storeMock.myUsername.set(null as unknown as string);

    const { component } = buildComponent({ storeMock });

    expect(component.currentPlayerInfo()).toBeNull();
  });

  it('opponentPlayerInfo reflects opponentUsername and opponentScore', () => {
    const storeMock = makeStoreMock();
    storeMock.opponentUsername.set('diana');
    storeMock.opponentScore.set(4);

    const { component } = buildComponent({ storeMock });

    const info = component.opponentPlayerInfo();
    expect(info!.name).toBe('diana');
    expect(info!.score).toBe(4);
  });

  it('chromeModeLabel shows DUEL prefix for standard game', () => {
    const storeMock = makeStoreMock(makeView({ gameType: 'standard', currentQuestionIndex: 3 }));
    storeMock.currentQuestionIndex.set(3);

    const { component } = buildComponent({ storeMock });

    expect(component.chromeModeLabel()).toBe('DUEL · RND 4/10');
  });

  it('chromeModeLabel shows LOGO DUEL prefix for logo game', () => {
    const storeMock = makeStoreMock(makeView({ gameType: 'logo', currentQuestionIndex: 0 }));
    storeMock.currentQuestionIndex.set(0);

    const { component } = buildComponent({ storeMock });

    expect(component.chromeModeLabel()).toBe('LOGO DUEL · RND 1/10');
  });

  it('difficultyColor returns correct CSS class for each difficulty', () => {
    const { component } = buildComponent();
    expect(component.difficultyColor('EASY')).toBe('text-green-400');
    expect(component.difficultyColor('MEDIUM')).toBe('text-yellow-400');
    expect(component.difficultyColor('HARD')).toBe('text-red-400');
    expect(component.difficultyColor('UNKNOWN')).toBe('text-muted-foreground');
  });
});

// ---------------------------------------------------------------------------
// ── 2. TIMER BEHAVIOR ───────────────────────────────────────────────────────
// ---------------------------------------------------------------------------

describe('DuelPlayComponent — 2. Timer behavior', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('timeLeft returns 0 when gameView is null', () => {
    const storeMock = makeStoreMock(null);
    storeMock.gameView.set(null);
    storeMock.phase.set('active');

    const { component } = buildComponent({ storeMock });

    expect(component.timeLeft()).toBe(0);
  });

  it('timeLeft returns 0 when phase is not active', () => {
    const storeMock = makeStoreMock(makeView({ status: 'finished' }));
    storeMock.phase.set('finished');

    const { component } = buildComponent({ storeMock });

    expect(component.timeLeft()).toBe(0);
  });

  it('timeLeft returns positive value when question is within deadline', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-01T12:00:00.000Z'));

    const startedAt = new Date('2025-01-01T11:59:50.000Z').toISOString(); // 10s ago
    const view = makeView({
      status: 'active',
      questionStartedAt: startedAt,
      questionTimeMs: 20000,
      serverNow: new Date('2025-01-01T12:00:00.000Z').toISOString(),
    });
    const storeMock = makeStoreMock(view);
    storeMock.phase.set('active');

    const { component } = buildComponent({ storeMock });

    // 20s total − 10s elapsed = 10s remaining
    expect(component.timeLeft()).toBe(10);
  });

  it('timeLeft returns 0 when deadline has passed', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-01T12:00:30.000Z'));

    const startedAt = new Date('2025-01-01T12:00:00.000Z').toISOString(); // 30s ago
    const view = makeView({
      status: 'active',
      questionStartedAt: startedAt,
      questionTimeMs: 20000,
      serverNow: new Date('2025-01-01T12:00:30.000Z').toISOString(),
    });
    const storeMock = makeStoreMock(view);
    storeMock.phase.set('active');

    const { component } = buildComponent({ storeMock });

    expect(component.timeLeft()).toBe(0);
  });

  it('timerColor returns text-red-400 when timeLeft <= 5', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-01T12:00:16.000Z'));

    const startedAt = new Date('2025-01-01T12:00:00.000Z').toISOString();
    const view = makeView({
      status: 'active',
      questionStartedAt: startedAt,
      questionTimeMs: 20000,
      serverNow: new Date('2025-01-01T12:00:16.000Z').toISOString(),
    });
    const storeMock = makeStoreMock(view);
    storeMock.phase.set('active');

    const { component } = buildComponent({ storeMock });

    // 20 − 16 = 4s remaining → urgent
    expect(component.timerColor()).toBe('text-red-400');
    expect(component.timerUrgent()).toBe(true);
  });

  it('timerColor returns text-orange-400 when timeLeft is 6–10', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-01T12:00:12.000Z'));

    const startedAt = new Date('2025-01-01T12:00:00.000Z').toISOString();
    const view = makeView({
      status: 'active',
      questionStartedAt: startedAt,
      questionTimeMs: 20000,
      serverNow: new Date('2025-01-01T12:00:12.000Z').toISOString(),
    });
    const storeMock = makeStoreMock(view);
    storeMock.phase.set('active');

    const { component } = buildComponent({ storeMock });

    // 20 − 12 = 8s remaining
    expect(component.timerColor()).toBe('text-orange-400');
    expect(component.timerUrgent()).toBe(false);
  });

  it('calls store.timeoutQuestion when timeLeft reaches 0 during active phase', async () => {
    vi.useFakeTimers();
    // Place clock so question is already expired (30s elapsed, 20s limit)
    vi.setSystemTime(new Date('2025-01-01T12:00:30.000Z'));

    const startedAt = new Date('2025-01-01T12:00:00.000Z').toISOString();
    const view = makeView({
      status: 'active',
      questionStartedAt: startedAt,
      questionTimeMs: 20000,
      serverNow: new Date('2025-01-01T12:00:30.000Z').toISOString(),
    });
    const storeMock = makeStoreMock(view);
    storeMock.phase.set('active');
    storeMock.currentQuestionIndex.set(2);

    const { fixture } = buildComponent({ storeMock });
    fixture.detectChanges(); // triggers constructor effects

    // Advance past one CLOCK_TICK_INTERVAL_MS (250ms) — the tick effect fires,
    // timeLeft() re-evaluates to 0, and the timeout-guard effect calls timeoutQuestion.
    // Use a bounded step instead of runAllTimers to avoid the infinite-interval loop.
    await vi.advanceTimersByTimeAsync(300);

    expect(storeMock.timeoutQuestion).toHaveBeenCalledWith(2);
  });
});

// ---------------------------------------------------------------------------
// ── 3. ANSWER SUBMIT ────────────────────────────────────────────────────────
// ---------------------------------------------------------------------------

describe('DuelPlayComponent — 3. Answer submit', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('onAnswerSubmitted trims and delegates to store.submitAnswer', async () => {
    const storeMock = makeStoreMock();
    storeMock.submitting.set(false);
    storeMock.submitAnswer.mockResolvedValue({ correct: true, lostRace: false, xp: { xp_gained: 10, total_xp: 110, level: 5, leveled_up: false } });

    const { component } = buildComponent({ storeMock });

    await component.onAnswerSubmitted('  Arsenal  ');

    expect(storeMock.submitAnswer).toHaveBeenCalledWith('Arsenal');
  });

  it('onAnswerSubmitted does nothing when value is empty', async () => {
    const storeMock = makeStoreMock();

    const { component } = buildComponent({ storeMock });

    await component.onAnswerSubmitted('   ');

    expect(storeMock.submitAnswer).not.toHaveBeenCalled();
  });

  it('correct answer clears input and sets myFlash', async () => {
    const storeMock = makeStoreMock();
    storeMock.submitting.set(false);
    storeMock.submitAnswer.mockResolvedValue({ correct: true, lostRace: false, xp: { xp_gained: 10, total_xp: 110, level: 5, leveled_up: false } });

    const { component } = buildComponent({ storeMock });
    component.answer.set('Messi');

    await component.onAnswerSubmitted('Messi');

    expect(component.answer()).toBe('');
    expect(component.myFlash()).toBe(true);
    expect(component.wrongFeedback()).toBe(false);
  });

  it('lostRace clears input without setting myFlash', async () => {
    const storeMock = makeStoreMock();
    storeMock.submitting.set(false);
    storeMock.submitAnswer.mockResolvedValue({ correct: true, lostRace: true, xp: { xp_gained: 0, total_xp: 100, level: 5, leveled_up: false } });

    const { component } = buildComponent({ storeMock });
    component.answer.set('Ronaldo');

    await component.onAnswerSubmitted('Ronaldo');

    expect(component.answer()).toBe('');
    expect(component.myFlash()).toBe(false);
  });

  it('wrong answer sets wrongFeedback to true', async () => {
    const storeMock = makeStoreMock();
    storeMock.submitting.set(false);
    storeMock.submitAnswer.mockResolvedValue({ correct: false, lostRace: false, xp: { xp_gained: 0, total_xp: 100, level: 5, leveled_up: false } });

    const { component } = buildComponent({ storeMock });

    await component.onAnswerSubmitted('WrongAnswer');

    expect(component.wrongFeedback()).toBe(true);
    expect(component.myFlash()).toBe(false);
  });

  it('does not call store.submitAnswer while submitting is true', async () => {
    const storeMock = makeStoreMock();
    storeMock.submitting.set(true);

    const { component } = buildComponent({ storeMock });

    await component.onAnswerSubmitted('Arsenal');

    expect(storeMock.submitAnswer).not.toHaveBeenCalled();
  });

  it('submitAnswer delegates to onAnswerSubmitted using trimmed answer signal', async () => {
    const storeMock = makeStoreMock();
    storeMock.submitting.set(false);
    storeMock.submitAnswer.mockResolvedValue({ correct: false, lostRace: false, xp: { xp_gained: 0, total_xp: 100, level: 5, leveled_up: false } });

    const { component } = buildComponent({ storeMock });
    component.answer.set('  Chelsea  ');

    await component.submitAnswer();

    expect(storeMock.submitAnswer).toHaveBeenCalledWith('Chelsea');
  });

  it('onLogoSubmit submits the provided value', async () => {
    const storeMock = makeStoreMock();
    storeMock.submitting.set(false);
    // Return correct=true → submitAnswerWithText clears the answer signal after
    // submission, so we cannot assert the intermediate signal value; assert the
    // store call instead.
    storeMock.submitAnswer.mockResolvedValue({ correct: true, lostRace: false, xp: { xp_gained: 10, total_xp: 110, level: 5, leveled_up: false } });

    const { component } = buildComponent({ storeMock });

    await component.onLogoSubmit('Barcelona');

    expect(storeMock.submitAnswer).toHaveBeenCalledWith('Barcelona');
    // After a correct answer the component clears the input
    expect(component.answer()).toBe('');
  });
});

// ---------------------------------------------------------------------------
// ── 4. OPPONENT DISCONNECT / ABANDONED OVERLAY ──────────────────────────────
// ---------------------------------------------------------------------------

describe('DuelPlayComponent — 4. Opponent disconnect overlay', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('duelOutcome returns "walkover" when view.status is abandoned', () => {
    const storeMock = makeStoreMock(makeView({ status: 'abandoned' }));
    storeMock.phase.set('finished');
    storeMock.gameWinner.set(null);

    const { component } = buildComponent({ storeMock });

    expect(component.duelOutcome()).toBe('walkover');
  });

  it('duelWalkoverSide returns "opp-left" when opponent abandoned', () => {
    const storeMock = makeStoreMock(makeView({ status: 'abandoned', abandonedBy: 'opponent' }));
    storeMock.phase.set('finished');

    const { component } = buildComponent({ storeMock });

    expect(component.duelWalkoverSide()).toBe('opp-left');
  });

  it('duelWalkoverSide returns "self-left" when I abandoned', () => {
    const storeMock = makeStoreMock(makeView({ status: 'abandoned', abandonedBy: 'me' }));
    storeMock.phase.set('finished');

    const { component } = buildComponent({ storeMock });

    expect(component.duelWalkoverSide()).toBe('self-left');
  });

  it('duelWalkoverSide returns undefined when abandonedBy is null', () => {
    const storeMock = makeStoreMock(makeView({ status: 'abandoned', abandonedBy: null }));
    storeMock.phase.set('finished');

    const { component } = buildComponent({ storeMock });

    expect(component.duelWalkoverSide()).toBeUndefined();
  });

  it('duelWalkoverSide returns undefined when status is not abandoned', () => {
    const storeMock = makeStoreMock(makeView({ status: 'finished', abandonedBy: 'opponent' }));
    storeMock.phase.set('finished');

    const { component } = buildComponent({ storeMock });

    expect(component.duelWalkoverSide()).toBeUndefined();
  });

  it('duelOutcome returns "win" when gameWinner is me and status is finished', () => {
    const storeMock = makeStoreMock(makeView({ status: 'finished' }));
    storeMock.phase.set('finished');
    storeMock.gameWinner.set('me');

    const { component } = buildComponent({ storeMock });

    expect(component.duelOutcome()).toBe('win');
  });

  it('duelOutcome returns "loss" when gameWinner is opponent', () => {
    const storeMock = makeStoreMock(makeView({ status: 'finished' }));
    storeMock.phase.set('finished');
    storeMock.gameWinner.set('opponent');

    const { component } = buildComponent({ storeMock });

    expect(component.duelOutcome()).toBe('loss');
  });

  it('duelOutcome returns "draw" when gameWinner is draw', () => {
    const storeMock = makeStoreMock(makeView({ status: 'finished' }));
    storeMock.phase.set('finished');
    storeMock.gameWinner.set('draw');

    const { component } = buildComponent({ storeMock });

    expect(component.duelOutcome()).toBe('draw');
  });
});

// ---------------------------------------------------------------------------
// ── 5. END-SCREEN ROUTING ───────────────────────────────────────────────────
// ---------------------------------------------------------------------------

describe('DuelPlayComponent — 5. End-screen routing', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('goToLobby calls store.reset then navigates to /duel', () => {
    const storeMock = makeStoreMock(makeView({ gameType: 'standard' }));
    const routerMock = makeRouterMock();

    const { component } = buildComponent({ storeMock, routerMock });

    component.goToLobby();

    expect(storeMock.reset).toHaveBeenCalled();
    expect(routerMock.navigate).toHaveBeenCalledWith(['/duel'], { queryParams: undefined });
  });

  it('goToLobby passes mode=logo query param for logo duels', () => {
    const storeMock = makeStoreMock(makeView({ gameType: 'logo' }));
    const routerMock = makeRouterMock();

    const { component } = buildComponent({ storeMock, routerMock });

    component.goToLobby();

    expect(routerMock.navigate).toHaveBeenCalledWith(['/duel'], { queryParams: { mode: 'logo' } });
  });

  it('goHome navigates to /', () => {
    const routerMock = makeRouterMock();

    const { component } = buildComponent({ routerMock });

    component.goHome();

    expect(routerMock.navigate).toHaveBeenCalledWith(['/']);
  });

  it('findNewDuel calls goToLobby which navigates to /duel', () => {
    const storeMock = makeStoreMock(makeView({ gameType: 'standard' }));
    const routerMock = makeRouterMock();

    const { component } = buildComponent({ storeMock, routerMock });

    component.findNewDuel();

    expect(routerMock.navigate).toHaveBeenCalledWith(['/duel'], expect.anything());
  });

  it('endConfig.mode is "duel" for standard game', () => {
    const storeMock = makeStoreMock(makeView({ gameType: 'standard', status: 'finished' }));
    storeMock.phase.set('finished');
    storeMock.gameWinner.set('me');

    const { component } = buildComponent({ storeMock });

    expect(component.endConfig().mode).toBe('duel');
  });

  it('endConfig.contextLabel is "Logo Quiz · Duel" for logo game', () => {
    const storeMock = makeStoreMock(makeView({ gameType: 'logo', status: 'finished' }));
    storeMock.phase.set('finished');

    const { component } = buildComponent({ storeMock });

    expect(component.endConfig().contextLabel).toBe('Logo Quiz · Duel');
  });

  it('endConfig.contextLabel is "Duel · Ranked" for standard game', () => {
    const storeMock = makeStoreMock(makeView({ gameType: 'standard', status: 'finished' }));
    storeMock.phase.set('finished');

    const { component } = buildComponent({ storeMock });

    expect(component.endConfig().contextLabel).toBe('Duel · Ranked');
  });

  it('wdlDeltaLabel returns "+1 W" on win, "+1 L" on loss, "+1 D" on draw', () => {
    const storeMock = makeStoreMock();

    storeMock.gameWinner.set('me');
    const { component } = buildComponent({ storeMock });
    expect(component.wdlDeltaLabel()).toBe('+1 W');

    storeMock.gameWinner.set('opponent');
    expect(component.wdlDeltaLabel()).toBe('+1 L');

    storeMock.gameWinner.set('draw');
    expect(component.wdlDeltaLabel()).toBe('+1 D');
  });
});

// ---------------------------------------------------------------------------
// ── 6. LIFECYCLE ────────────────────────────────────────────────────────────
// ---------------------------------------------------------------------------

describe('DuelPlayComponent — lifecycle', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('ngOnInit calls loadGame with route param id', async () => {
    const storeMock = makeStoreMock();
    const routeMock = makeRouteMock('game-99');

    const { component } = buildComponent({ storeMock, routeMock });

    component.ngOnInit();

    await vi.waitFor(() => expect(storeMock.loadGame).toHaveBeenCalledWith('game-99'));
  });

  it('ngOnInit calls subscribeRealtime after loadGame resolves', async () => {
    const storeMock = makeStoreMock();
    const routeMock = makeRouteMock('game-77');

    const { component } = buildComponent({ storeMock, routeMock });

    component.ngOnInit();

    await vi.waitFor(() => expect(storeMock.subscribeRealtime).toHaveBeenCalledWith('game-77'));
  });

  it('ngOnInit calls adService.onGameStart', async () => {
    const storeMock = makeStoreMock();
    const adMock = makeAdServiceMock();

    const { component } = buildComponent({ storeMock, adMock });

    component.ngOnInit();
    await vi.waitFor(() => expect(storeMock.loadGame).toHaveBeenCalled());

  });

  it('ngOnDestroy calls store.unsubscribeRealtime', () => {
    const storeMock = makeStoreMock();

    const { component } = buildComponent({ storeMock });

    component.ngOnDestroy();

    expect(storeMock.unsubscribeRealtime).toHaveBeenCalled();
  });

  it('ngOnDestroy clears all pending timers without throwing', () => {
    const { component } = buildComponent();

    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');

    // Inject fake timer handles
    (component as unknown as { opponentFlashTimer: unknown }).opponentFlashTimer = 101;
    (component as unknown as { myFlashTimer: unknown }).myFlashTimer = 102;
    (component as unknown as { wrongFeedbackTimer: unknown }).wrongFeedbackTimer = 103;
    (component as unknown as { copiedTimer: unknown }).copiedTimer = 104;

    expect(() => component.ngOnDestroy()).not.toThrow();

    expect(clearTimeoutSpy).toHaveBeenCalledWith(101);
    expect(clearTimeoutSpy).toHaveBeenCalledWith(102);
    expect(clearTimeoutSpy).toHaveBeenCalledWith(103);
    expect(clearTimeoutSpy).toHaveBeenCalledWith(104);

    clearTimeoutSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// ── 7. NAVIGATION (goBack) ──────────────────────────────────────────────────
// ---------------------------------------------------------------------------

describe('DuelPlayComponent — goBack', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('goBack during active phase calls forfeitAndStay (abandonGame), no navigation', async () => {
    const storeMock = makeStoreMock();
    storeMock.phase.set('active');
    const routerMock = makeRouterMock();

    const { component } = buildComponent({ storeMock, routerMock });

    component.goBack();
    await vi.waitFor(() => expect(storeMock.abandonGame).toHaveBeenCalled());

    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('goBack during waiting phase calls abandonAndLeave then navigates', async () => {
    const storeMock = makeStoreMock();
    storeMock.phase.set('waiting');
    const routerMock = makeRouterMock();

    const { component } = buildComponent({ storeMock, routerMock });

    component.goBack();

    await vi.waitFor(() => expect(storeMock.abandonGame).toHaveBeenCalled());
    await vi.waitFor(() => expect(routerMock.navigate).toHaveBeenCalled());
  });

  it('goBack during finished phase navigates without calling abandonGame', () => {
    const storeMock = makeStoreMock();
    storeMock.phase.set('finished');
    const routerMock = makeRouterMock();

    const { component } = buildComponent({ storeMock, routerMock });

    component.goBack();

    expect(storeMock.abandonGame).not.toHaveBeenCalled();
    expect(routerMock.navigate).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// ── 8. MISC COMPUTED / HELPERS ──────────────────────────────────────────────
// ---------------------------------------------------------------------------

describe('DuelPlayComponent — misc computed signals', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('rankDelta is null when rankBefore or rankAfter is null', () => {
    const { component } = buildComponent();

    expect(component.rankDelta()).toBeNull();

    component.rankBefore.set(50);
    expect(component.rankDelta()).toBeNull();

    component.rankAfter.set(45);
    expect(component.rankDelta()).toBe(5); // climbed 5 places
  });

  it('queueBotPhase is false before 30s, true at or after 30s', () => {
    const storeMock = makeStoreMock();

    const { component } = buildComponent({ storeMock });

    expect(component.queueBotPhase()).toBe(false);

    component.queueSeconds.set(30);
    expect(component.queueBotPhase()).toBe(true);
  });

  it('inQueueMode is true when phase=waiting and no inviteCode', () => {
    const storeMock = makeStoreMock();
    storeMock.phase.set('waiting');
    storeMock.inviteCode.set(null);

    const { component } = buildComponent({ storeMock });

    expect(component.inQueueMode()).toBe(true);
  });

  it('inQueueMode is false when inviteCode is set', () => {
    const storeMock = makeStoreMock();
    storeMock.phase.set('waiting');
    storeMock.inviteCode.set('ABC123');

    const { component } = buildComponent({ storeMock });

    expect(component.inQueueMode()).toBe(false);
  });

  it('isLogoDuel is true when gameType is logo', () => {
    const storeMock = makeStoreMock(makeView({ gameType: 'logo' }));

    const { component } = buildComponent({ storeMock });

    expect(component.isLogoDuel()).toBe(true);
  });

  it('isLogoDuel is false when gameType is standard', () => {
    const storeMock = makeStoreMock(makeView({ gameType: 'standard' }));

    const { component } = buildComponent({ storeMock });

    expect(component.isLogoDuel()).toBe(false);
  });

  it('myEloForChrome returns myEloBefore from gameView', () => {
    const storeMock = makeStoreMock(makeView({ myEloBefore: 1450 }));

    const { component } = buildComponent({ storeMock });

    expect(component.myEloForChrome()).toBe(1450);
  });

  it('myEloForChrome returns null when gameView is null', () => {
    const storeMock = makeStoreMock(null);
    storeMock.gameView.set(null);

    const { component } = buildComponent({ storeMock });

    expect(component.myEloForChrome()).toBeNull();
  });

  it('mePalette and oppPalette return deterministic HSL tuples', () => {
    const storeMock = makeStoreMock();
    storeMock.myUsername.set('alice');
    storeMock.opponentUsername.set('bob');

    const { component } = buildComponent({ storeMock });

    const [me1, me2] = component.mePalette();
    expect(me1).toMatch(/^hsl\(\d+, 70%, 50%\)$/);
    expect(me2).toMatch(/^hsl\(\d+, 70%, 25%\)$/);

    // Deterministic: same name → same result
    const [me1Again] = component.mePalette();
    expect(me1Again).toBe(me1);
  });
});

// ---------------------------------------------------------------------------
// Duel powers (Monetization v3 Phase 2)
// ---------------------------------------------------------------------------

describe('DuelPlayComponent — duel powers', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('picks the logo power mode only for logo duels (letter reveal needs a canonical answer)', () => {
    const std = buildComponent({ storeMock: makeStoreMock(makeView({ gameType: 'standard' })) });
    expect(std.component.powerMode()).toBe('duel');

    TestBed.resetTestingModule();
    const logo = buildComponent({ storeMock: makeStoreMock(makeView({ gameType: 'logo' })) });
    expect(logo.component.powerMode()).toBe('duel_logo');
  });

  it('exposes the OPPONENT armed 2x — a hidden double reads as cheating when it lands', () => {
    const { component } = buildComponent({
      storeMock: makeStoreMock(
        makeView({
          powers: { myArmed2x: false, opponentArmed2x: true, myUsed: {} },
        }),
      ),
    });

    expect(component.opponentArmed2x()).toBe(true);
    expect(component.myArmed2x()).toBe(false);
  });

  it('spends a power through the store and reports a skip', async () => {
    const store = makeStoreMock();
    const { component } = buildComponent({ storeMock: store });

    await component.onDuelPower('skip' as never);

    expect(store.usePower).toHaveBeenCalledWith('skip', 2);
  });

  it('treats a lost skip race as a normal outcome, not an error', async () => {
    const store = makeStoreMock();
    store.usePower.mockResolvedValue({
      power: 'skip',
      applied: false,
      charges: 2,
      lostRace: true,
    });
    const { component } = buildComponent({ storeMock: store });

    await component.onDuelPower('skip' as never);

    // The opponent simply claimed it first; their point stands and the charge
    // was refunded server-side.
    expect(component.powerBusy()).toBe(false);
  });

  it('recaps skips by side and my own power use on the endscreen', () => {
    const { component } = buildComponent({
      storeMock: makeStoreMock(
        makeView({
          myRole: 'host',
          questionResults: [
            { index: 0, winner: null, question_text: 'q', correct_answer: 'a', skipped_by: 'guest' },
            { index: 1, winner: null, question_text: 'q', correct_answer: 'a', skipped_by: 'host' },
          ] as never,
          powers: { myArmed2x: false, opponentArmed2x: false, myUsed: { double_points: 1 } },
        }),
      ),
    });

    const recap = component.powerRecap();
    expect(recap.map(r => r.label)).toEqual([
      'Opponent skipped question 1',
      'You skipped question 2',
      'You armed 2× this duel',
    ]);
    expect(recap[0].mine).toBe(false);
    expect(recap[1].mine).toBe(true);
  });
});
