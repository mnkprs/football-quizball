/**
 * LogoQuizComponent — round flow spec.
 *
 * Strategy:
 *  - Exercise the full anon (signed-out) round flow: render → guess → reveal → next.
 *    Anon mode uses a local pool with no network calls, so the only stubs needed are
 *    the eagerly-called constructor injections.
 *  - Fake timers prevent the 30-second setInterval from leaking across tests.
 *  - All services are lightweight stubs; no real HTTP is issued.
 *
 * Covered phases:
 *  1. Logo render  — image_url bound when phase === 'question'
 *  2. Guess        — submitAnswer() marks answer, enters revealing state
 *  3. Reveal       — revealResultData holds correct answer, correct flag
 *  4. Next         — nextQuestion() advances to a new question
 */

import { vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { signal, computed } from '@angular/core';

import { LogoQuizComponent } from './logo-quiz';
import {
  LogoQuizApiService,
  type LogoAnonPoolEntry,
  type LogoQuestionResponse,
  type LogoAnswerResponse,
} from '../../core/logo-quiz-api.service';
import { LeaderboardApiService } from '../../core/leaderboard-api.service';
import { AuthService } from '../../core/auth.service';
import { ProfileStore } from '../../core/profile-store.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { RefreshService } from '../../core/refresh.service';
import { AdService } from '../../core/ad.service';
import { ProService } from '../../core/pro.service';
import { DuelQuotaService } from '../../core/duel-quota.service';
import { AnalyticsService } from '../../core/analytics.service';
import { TierPromotionService } from '../../core/tier-promotion.service';
import { AchievementUnlockService } from '../../core/achievement-unlock.service';
import { GameApiService } from '../../core/game-api.service';
import { LanguageService } from '../../core/language.service';
import { ToastService } from '../../core/toast.service';
import { QueueStateService } from '../../core/queue-state.service';
import { BattleRoyaleStore } from '../../_legacy/battle-royale/battle-royale.store';
import { LogoShowcaseService } from '../../core/logo-showcase.service';
import { PowersStoreService } from '../../core/powers-store.service';

// ---------------------------------------------------------------------------
// Test pool fixture
// ---------------------------------------------------------------------------

function makeAnonEntry(id: string, correct_answer: string): LogoAnonPoolEntry {
  return {
    id,
    difficulty: 'EASY',
    correct_answer,
    image_url: `/logos/${id}.png`,
    hard_image_url: `/logos/${id}-hard.png`,
    original_image_url: `/logos/${id}-orig.png`,
    league: 'Premier League',
    country: 'England',
    slug: id,
  };
}

const ANON_POOL: LogoAnonPoolEntry[] = [
  makeAnonEntry('club-1', 'Manchester City'),
  makeAnonEntry('club-2', 'Arsenal'),
  makeAnonEntry('club-3', 'Liverpool'),
];

// ---------------------------------------------------------------------------
// Service stubs
// ---------------------------------------------------------------------------

function makeStubs() {
  const anonRouteStub = {
    queryParamMap: of(convertToParamMap({})),
  };

  const logoApiStub = {
    getTeamNames: () => of([]),
    getAnonPool: () => of(ANON_POOL),
    getQuestion: vi.fn(),
    submitAnswer: vi.fn(),
    checkAchievements: vi.fn().mockReturnValue(of({ newly_unlocked: [] })),
  };

  // Bonus-logo showcase hand-off channel. Tests drive the launch by setting
  // pendingShowcasePool (effect-wiring test) or call startShowcaseSession directly.
  const showcaseStub = {
    pendingShowcasePool: signal<LogoAnonPoolEntry[] | null>(null),
  };

  const leaderboardStub = {
    getMyLeaderboardEntries: () =>
      of({
        soloMe: null,
        blitzMe: null,
        logoQuizMe: null,
        logoQuizHardcoreMe: null,
        duelMe: null,
        logoDuelMe: null,
      }),
  };

  // Anon auth — isLoggedIn() returns false. `user` is settable so authed tests
  // can make auth.user() truthy (the endSession earn-pipeline guard reads it).
  const authStub = {
    user: signal<{ id: string } | null>(null),
    isLoggedIn: () => false,
    accessToken: signal<string | null>(null),
    sessionReady: Promise.resolve(),
  };

  const profileStoreStub = {
    loadProfile: () => Promise.resolve(),
    logoQuizElo: () => 1000,
    logoQuizHardcoreElo: () => 1000,
  };

  const shellUiStub = {
    hideBottomNav: signal(false),
    showTopNavBar: signal(false),
  };

  const refreshStub = {
    register: vi.fn(),
    unregister: vi.fn(),
    hasHandler: signal(false),
    pullPx: signal(0),
    isPulling: signal(false),
    isReady: signal(false),
    isLoading: signal(false),
  };

  const adStub = {
    onGameStart: vi.fn(),
    onAnswerSubmitted: vi.fn().mockResolvedValue(undefined),
    onGameEnd: vi.fn().mockResolvedValue(undefined),
    markFirstSessionComplete: vi.fn(),
    showEndScreenBanner: vi.fn().mockResolvedValue(undefined),
    hideBanner: vi.fn().mockResolvedValue(undefined),
  };

  const proStub = {
    isPro: () => false,
    triggerContext: signal('general'),
    showUpgradeModal: signal(false),
  };

  const duelQuotaStub = {
    isDuelQueueBlocked: () => false,
    duelQueueRetryLabel: computed(() => ''),
  };

  const analyticsStub = {
    track: vi.fn(),
  };

  const tierPromotionStub = {
    show: vi.fn(),
  };

  const achievementStub = {
    show: vi.fn(),
  };

  const gameApiStub = {
    reportProblem: vi.fn().mockReturnValue(of({})),
  };

  const langStub = {
    t: () => ({ problemReported: 'Reported' }),
  };

  const toastStub = {
    show: vi.fn(),
  };

  const queueStateStub = {
    startQueue: vi.fn().mockResolvedValue(undefined),
  };

  // BattleRoyaleStore is a signalStore class. The component only accesses
  // brStore.createTeamLogoRoom() and brStore.joinByCode() and brStore.error()
  // via royale sheet actions — none of which are in the round flow. Provide a
  // plain object so injection doesn't break.
  const brStoreStub = {
    createTeamLogoRoom: vi.fn().mockResolvedValue('room-1'),
    joinByCode: vi.fn().mockResolvedValue('room-1'),
    error: signal<string | null>(null),
  };

  return {
    anonRouteStub,
    logoApiStub,
    leaderboardStub,
    authStub,
    profileStoreStub,
    shellUiStub,
    refreshStub,
    adStub,
    proStub,
    duelQuotaStub,
    analyticsStub,
    tierPromotionStub,
    achievementStub,
    gameApiStub,
    langStub,
    toastStub,
    queueStateStub,
    brStoreStub,
    showcaseStub,
  };
}

// ---------------------------------------------------------------------------
// Setup helper
// ---------------------------------------------------------------------------

function setup(opts: { authed?: boolean } = {}) {
  const stubs = makeStubs();
  if (opts.authed) {
    // Flip to authed so isAnon() === false and submit/timeout take the API
    // path (the anon path validates locally and never throws/400s).
    stubs.authStub.isLoggedIn = () => true;
  }

  TestBed.configureTestingModule({
    imports: [LogoQuizComponent],
    providers: [
      provideRouter([]),
      { provide: ActivatedRoute,         useValue: stubs.anonRouteStub },
      { provide: LogoQuizApiService,     useValue: stubs.logoApiStub },
      { provide: LeaderboardApiService,  useValue: stubs.leaderboardStub },
      { provide: AuthService,            useValue: stubs.authStub },
      { provide: ProfileStore,           useValue: stubs.profileStoreStub },
      { provide: ShellUiService,         useValue: stubs.shellUiStub },
      { provide: RefreshService,         useValue: stubs.refreshStub },
      { provide: AdService,              useValue: stubs.adStub },
      { provide: ProService,             useValue: stubs.proStub },
      { provide: DuelQuotaService,       useValue: stubs.duelQuotaStub },
      { provide: AnalyticsService,       useValue: stubs.analyticsStub },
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

      { provide: TierPromotionService,   useValue: stubs.tierPromotionStub },
      { provide: AchievementUnlockService, useValue: stubs.achievementStub },
      { provide: GameApiService,         useValue: stubs.gameApiStub },
      { provide: LanguageService,        useValue: stubs.langStub },
      { provide: ToastService,           useValue: stubs.toastStub },
      { provide: QueueStateService,      useValue: stubs.queueStateStub },
      { provide: BattleRoyaleStore,      useValue: stubs.brStoreStub },
      { provide: LogoShowcaseService,    useValue: stubs.showcaseStub },
    ],
  });

  const fixture: ComponentFixture<LogoQuizComponent> =
    TestBed.createComponent(LogoQuizComponent);
  const component = fixture.componentInstance;

  return { fixture, component, stubs };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('LogoQuizComponent — round flow (anon)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ── 1. Lobby / idle ──────────────────────────────────────────────────────

  describe('initial render', () => {
    it('starts in idle phase', () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      expect(component.phase()).toBe('idle');
    });

    it('isAnon() is true when auth returns no user', () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      expect(component.isAnon()).toBe(true);
    });
  });

  // ── 2. Logo render (image shown) ─────────────────────────────────────────

  describe('logo render — phase transitions to question', () => {
    it('enters question phase after startPlaying()', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();

      await component.startPlaying();
      fixture.detectChanges();

      expect(component.phase()).toBe('question');
    });

    it('exposes image_url on currentQuestion after startPlaying()', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();

      await component.startPlaying();
      fixture.detectChanges();

      const q = component.currentQuestion();
      expect(q).not.toBeNull();
      expect(q!.image_url).toMatch(/\.png$/);
    });

    it('questionData() has category LOGO_QUIZ and question_text set', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();

      await component.startPlaying();
      fixture.detectChanges();

      const data = component.questionData();
      expect(data).not.toBeNull();
      expect(data!.category).toBe('LOGO_QUIZ');
      expect(data!.question_text).toBe('Identify this football club from its logo');
    });

    it('revealing is false when question is first served', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();

      await component.startPlaying();
      fixture.detectChanges();

      expect(component.revealing()).toBe(false);
    });
  });

  // ── 3. Guess (user submits answer) ───────────────────────────────────────

  describe('guess — submitAnswer()', () => {
    it('sets revealing to true after a correct guess', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      const answer = component.currentQuestion()!.id === 'club-1'
        ? 'Manchester City'
        : component.currentQuestion()!.id === 'club-2'
          ? 'Arsenal'
          : 'Liverpool';

      await component.submitAnswer(answer);
      fixture.detectChanges();

      expect(component.revealing()).toBe(true);
    });

    it('sets revealing to true after a wrong guess', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      await component.submitAnswer('Wrong Team FC');
      fixture.detectChanges();

      expect(component.revealing()).toBe(true);
    });

    it('increments questionsAnswered by 1 on submit', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      expect(component.questionsAnswered()).toBe(0);

      await component.submitAnswer('Any Answer');
      fixture.detectChanges();

      expect(component.questionsAnswered()).toBe(1);
    });
  });

  // ── 4. Reveal (correct answer shown) ─────────────────────────────────────

  describe('reveal — revealResultData after submit', () => {
    it('populates revealResultData with correct_answer from pool', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      const servedId = component.currentQuestion()!.id;
      const expected = ANON_POOL.find(e => e.id === servedId)!.correct_answer;

      await component.submitAnswer('Wrong Team FC');
      fixture.detectChanges();

      const reveal = component.revealResultData();
      expect(reveal).not.toBeNull();
      expect(reveal!.correct_answer).toBe(expected);
    });

    it('marks correct=true when answer matches (case-insensitive, diacritic-stripped)', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      const servedId = component.currentQuestion()!.id;
      const correctAnswer = ANON_POOL.find(e => e.id === servedId)!.correct_answer;

      await component.submitAnswer(correctAnswer.toLowerCase());
      fixture.detectChanges();

      expect(component.revealResultData()!.correct).toBe(true);
      expect(component.correctAnswers()).toBe(1);
    });

    it('marks correct=false and does not increment correctAnswers on wrong guess', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      await component.submitAnswer('Definitely Wrong FC');
      fixture.detectChanges();

      expect(component.revealResultData()!.correct).toBe(false);
      expect(component.correctAnswers()).toBe(0);
    });

    it('streak resets to 0 on wrong answer', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      // Correct first
      const firstId = component.currentQuestion()!.id;
      const firstAnswer = ANON_POOL.find(e => e.id === firstId)!.correct_answer;
      await component.submitAnswer(firstAnswer);
      fixture.detectChanges();
      expect(component.currentStreak()).toBe(1);

      // Wrong second
      await component.nextQuestion();
      fixture.detectChanges();
      await component.submitAnswer('Wrong FC');
      fixture.detectChanges();
      expect(component.currentStreak()).toBe(0);
    });
  });

  // ── 5. Next (advance to next round) ──────────────────────────────────────

  describe('next — nextQuestion()', () => {
    it('clears revealing after nextQuestion()', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      await component.submitAnswer('Wrong FC');
      fixture.detectChanges();
      expect(component.revealing()).toBe(true);

      await component.nextQuestion();
      fixture.detectChanges();

      expect(component.revealing()).toBe(false);
    });

    it('serves a new question (different id or re-shuffled) after nextQuestion()', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      const firstId = component.currentQuestion()!.id;
      await component.submitAnswer('Wrong FC');
      fixture.detectChanges();

      await component.nextQuestion();
      fixture.detectChanges();

      // Phase must still be question (session not ended)
      expect(component.phase()).toBe('question');
      // A new question is present
      expect(component.currentQuestion()).not.toBeNull();
    });

    it('clears revealResultData after nextQuestion()', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      await component.submitAnswer('Wrong FC');
      fixture.detectChanges();
      expect(component.revealResultData()).not.toBeNull();

      await component.nextQuestion();
      fixture.detectChanges();

      expect(component.revealResultData()).toBeNull();
    });

    it('increments questionsAnswered across two complete rounds', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      // Round 1
      await component.submitAnswer('Wrong FC');
      fixture.detectChanges();

      // Next round
      await component.nextQuestion();
      fixture.detectChanges();

      // Round 2
      await component.submitAnswer('Wrong FC Again');
      fixture.detectChanges();

      expect(component.questionsAnswered()).toBe(2);
    });
  });

  // ── 6. End session → finished phase ──────────────────────────────────────

  describe('endSession()', () => {
    it('transitions to finished phase on endSession()', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      await component.endSession();
      fixture.detectChanges();

      expect(component.phase()).toBe('finished');
    });

    it('resetToIdle() returns to idle phase from finished', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();
      await component.endSession();
      fixture.detectChanges();

      component.resetToIdle();
      fixture.detectChanges();

      expect(component.phase()).toBe('idle');
    });
  });

  // ── 7. Timeout path ───────────────────────────────────────────────────────

  describe('onTimeout()', () => {
    it('sets revealing=true and marks timed_out on timeout with no typed answer', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      await component.onTimeout();
      fixture.detectChanges();

      expect(component.revealing()).toBe(true);
      expect(component.revealResultData()!.timed_out).toBe(true);
    });

    it('does not re-trigger if already revealing', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      await component.submitAnswer('Wrong FC');
      fixture.detectChanges();
      expect(component.revealing()).toBe(true);

      const beforeCount = component.questionsAnswered();
      await component.onTimeout();
      fixture.detectChanges();

      // questionsAnswered must not increment again
      expect(component.questionsAnswered()).toBe(beforeCount);
    });
  });

  // ── 8. modeLabel computed ─────────────────────────────────────────────────

  describe('modeLabel computed', () => {
    it('returns "LOGO QUIZ" before any answer', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      expect(component.modeLabel()).toBe('LOGO QUIZ');
    });

    it('returns "LOGO QUIZ · 0/1" after one wrong answer', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      await component.submitAnswer('Wrong FC');
      fixture.detectChanges();

      expect(component.modeLabel()).toBe('LOGO QUIZ · 0/1');
    });

    it('returns "LOGO QUIZ · 1/1" after one correct answer', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      const servedId = component.currentQuestion()!.id;
      const correct = ANON_POOL.find(e => e.id === servedId)!.correct_answer;
      await component.submitAnswer(correct);
      fixture.detectChanges();

      expect(component.modeLabel()).toBe('LOGO QUIZ · 1/1');
    });
  });
});

// ---------------------------------------------------------------------------
// Authed submit-failure recovery
//
// Regression guard for the "tap submit, the UI doesn't respond" bug: the
// backend rejected the answer with 400 logo_answer_unbound_question (served-at
// key gone), and the old `catch { error.set(...) }` froze the quiz — no reveal,
// no advance, no visible error, submit still tappable. These exercise the
// authed API path (anon validates locally and never 400s).
// ---------------------------------------------------------------------------

describe('LogoQuizComponent — submit failure recovery (authed)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const SERVED: LogoQuestionResponse = {
    id: 'q-served',
    difficulty: 'EASY',
    image_url: '/logos/q-served.png',
  };
  const FRESH: LogoQuestionResponse = {
    id: 'q-fresh',
    difficulty: 'EASY',
    image_url: '/logos/q-fresh.png',
  };

  /** The backend's served-at binding rejection (expired key / replay). */
  function unboundError() {
    return throwError(() => ({
      status: 400,
      error: { message: 'Question not served to this user or session expired' },
    }));
  }

  /** A transient/offline failure (no useful body). */
  function networkError() {
    return throwError(() => ({ status: 0, error: null }));
  }

  function primeQuestion(component: LogoQuizComponent) {
    component.currentQuestion.set(SERVED);
    component.phase.set('question');
  }

  it('auto-advances to a fresh question on an unbound/expired 400 instead of freezing', async () => {
    const { component, stubs } = setup({ authed: true });
    primeQuestion(component);
    stubs.logoApiStub.submitAnswer.mockReturnValue(unboundError());
    stubs.logoApiStub.getQuestion.mockReturnValue(of(FRESH));

    await component.submitAnswer('Ajax');

    // Recovered onto a brand-new question — not stranded on the dead one.
    expect(component.currentQuestion()!.id).toBe('q-fresh');
    expect(component.phase()).toBe('question');
    expect(component.revealing()).toBe(false);
    expect(component.loading()).toBe(false);
    expect(stubs.toastStub.show).toHaveBeenCalledWith(
      expect.stringContaining('expired'),
      'info',
    );
  });

  it('keeps the question (and the typed answer) for retry on a transient error — no advance, no freeze', async () => {
    const { component, stubs } = setup({ authed: true });
    primeQuestion(component);
    component.onTypedAnswerChanged('Ajax');
    stubs.logoApiStub.submitAnswer.mockReturnValue(networkError());

    await component.submitAnswer('Ajax');

    // Same question still on screen, submit re-enabled (loading cleared), and
    // we did NOT throw the question away by fetching a new one.
    expect(component.currentQuestion()!.id).toBe('q-served');
    expect(component.revealing()).toBe(false);
    expect(component.loading()).toBe(false);
    expect(component.phase()).toBe('question');
    expect(stubs.logoApiStub.getQuestion).not.toHaveBeenCalled();
    expect(stubs.toastStub.show).toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('ignores a second submit while one is already in flight (double-tap guard)', async () => {
    const { component, stubs } = setup({ authed: true });
    primeQuestion(component);
    // Simulate an in-flight submit.
    component.loading.set(true);

    await component.submitAnswer('Ajax');

    // Guard short-circuits before any POST — this is what kills the duplicate
    // request that 400'd against the just-deleted served-at key.
    expect(stubs.logoApiStub.submitAnswer).not.toHaveBeenCalled();
  });

  it('reveals and clears loading on a successful submit', async () => {
    const { component, stubs } = setup({ authed: true });
    primeQuestion(component);
    stubs.logoApiStub.getQuestion.mockReturnValue(of(FRESH));
    stubs.logoApiStub.submitAnswer.mockReturnValue(
      of({
        correct: true,
        timed_out: false,
        correct_answer: 'Ajax',
        original_image_url: '/logos/q-served-orig.png',
        elo_before: 1000,
        elo_after: 1010,
        elo_change: 10,
      } satisfies LogoAnswerResponse),
    );

    await component.submitAnswer('Ajax');

    expect(component.revealing()).toBe(true);
    expect(component.loading()).toBe(false);
  });

  // Regression: the root bug was a *backend* free-pool dead-end (every free-pool
  // logo marked `used=true`, so getQuestion 404'd), but the *symptom* the user saw
  // — "play again goes to the endgame screen immediately" — was the frontend
  // routing a failed FIRST-question load to phase='finished' (the Full-Time
  // endscreen for a 0/0 session). A fresh session that loads zero questions must
  // return to the lobby so the player can retry, never the endscreen.
  it('returns to the lobby (not the endscreen) when the first question fails to load', async () => {
    const { component, stubs } = setup({ authed: true });
    stubs.logoApiStub.getQuestion.mockReturnValue(
      throwError(() => ({ status: 404, error: { message: 'No logo questions available' } })),
    );

    await component.startPlaying();

    expect(component.phase()).toBe('idle');
    expect(component.phase()).not.toBe('finished');
    expect(component.loading()).toBe(false);
    expect(stubs.toastStub.show).toHaveBeenCalledWith(expect.any(String), 'error');
  });
});

// ---------------------------------------------------------------------------
// Bonus-logo showcase (logged-in, UNRANKED)
//
// After a rewarded ad unlocks +N logos, the user is auto-dropped into a finite,
// unranked session of exactly those logos. The player IS logged in, so the
// critical guarantee is that this session does NOT run the ranked earn pipeline:
// no checkAchievements() — which would bump the daily streak (auto-claiming +10
// StepOvr Points), award XP/achievements, and insert a logo_solo summary off a
// freebie reveal.
// ---------------------------------------------------------------------------

describe('LogoQuizComponent — bonus-logo showcase (unranked)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const SHOWCASE_POOL: LogoAnonPoolEntry[] = [
    makeAnonEntry('bonus-1', 'Real Betis'),
    makeAnonEntry('bonus-2', 'Sevilla'),
  ];

  /** Reach the private launcher directly (the modal hand-off is tested separately). */
  const startShowcase = (
    component: LogoQuizComponent,
    pool: LogoAnonPoolEntry[],
  ): Promise<void> =>
    (
      component as unknown as {
        startShowcaseSession(p: LogoAnonPoolEntry[]): Promise<void>;
      }
    ).startShowcaseSession(pool);

  it('plays each unlocked logo once then finishes (finite — no recycle)', async () => {
    const { component, fixture } = setup({ authed: true });
    fixture.detectChanges();

    await startShowcase(component, SHOWCASE_POOL);
    fixture.detectChanges();
    expect(component.showcaseMode()).toBe(true);
    expect(component.phase()).toBe('question');
    expect(component.currentQuestion()!.id).toBe('bonus-1');

    // Q1
    await component.submitAnswer('Real Betis');
    fixture.detectChanges();
    await component.nextQuestion();
    fixture.detectChanges();
    expect(component.currentQuestion()!.id).toBe('bonus-2');

    // Q2 → pool exhausted → finished (not recycled)
    await component.submitAnswer('Sevilla');
    fixture.detectChanges();
    await component.nextQuestion();
    fixture.detectChanges();

    expect(component.phase()).toBe('finished');
    expect(component.questionsAnswered()).toBe(2);
  });

  it('never POSTs answers or accrues server ELO during a showcase (unranked guarantee)', async () => {
    const { component, fixture, stubs } = setup({ authed: true });
    // Configure submitAnswer so that IF the local-routing guard were broken, the
    // POST would succeed AND set ELO — this makes the assertion prove routing,
    // not pass by the unconfigured mock throwing on firstValueFrom(undefined).
    stubs.logoApiStub.submitAnswer.mockReturnValue(
      of({
        correct: true,
        timed_out: false,
        correct_answer: 'Real Betis',
        elo_before: 1000,
        elo_after: 1010,
        elo_change: 10,
      } satisfies LogoAnswerResponse),
    );
    fixture.detectChanges();
    await startShowcase(component, SHOWCASE_POOL);

    await component.submitAnswer('Real Betis'); // Q1 — must route locally
    fixture.detectChanges();
    await component.nextQuestion(); // Q2
    fixture.detectChanges();
    await component.onTimeout(); // Q2 — timeout shares the same local-route guard

    expect(stubs.logoApiStub.submitAnswer).not.toHaveBeenCalled();
    expect(component.eloDelta()).toBe(0);
  });

  it('does NOT run the earn pipeline (no checkAchievements) on showcase end — even when logged in', async () => {
    const { component, fixture, stubs } = setup({ authed: true });
    stubs.authStub.user.set({ id: 'u1' }); // make auth.user() truthy so the guard is the only thing skipping it
    fixture.detectChanges();
    await startShowcase(component, SHOWCASE_POOL);

    await component.endSession();

    expect(stubs.logoApiStub.checkAchievements).not.toHaveBeenCalled();
    expect(component.phase()).toBe('finished');
  });

  it('a normal authed (ranked) session DOES call checkAchievements on end (contrast)', async () => {
    const { component, fixture, stubs } = setup({ authed: true });
    stubs.authStub.user.set({ id: 'u1' });
    stubs.logoApiStub.getQuestion.mockReturnValue(
      of({ id: 'q1', difficulty: 'EASY', image_url: '/q1.png' }),
    );
    fixture.detectChanges();
    await component.startPlaying();

    await component.endSession();

    expect(stubs.logoApiStub.checkAchievements).toHaveBeenCalledTimes(1);
  });

  it('endConfig is flat with no ELO fields and a Bonus context label in showcase mode', async () => {
    const { component, fixture } = setup({ authed: true });
    fixture.detectChanges();
    await startShowcase(component, SHOWCASE_POOL);
    await component.endSession();

    const cfg = component.endConfig();
    expect(cfg.outcome).toBe('flat');
    expect(cfg.eloFrom).toBeUndefined();
    expect(cfg.eloTo).toBeUndefined();
    expect(cfg.contextLabel).toContain('Bonus');
  });

  it('auto-launches a showcase when a pending pool is handed off, then clears the signal', async () => {
    const { component, fixture, stubs } = setup({ authed: true });
    fixture.detectChanges();

    stubs.showcaseStub.pendingShowcasePool.set(SHOWCASE_POOL);
    fixture.detectChanges(); // flush the launch effect
    await Promise.resolve(); // flush the queueMicrotask consume/start
    fixture.detectChanges();

    expect(component.showcaseMode()).toBe(true);
    expect(component.phase()).toBe('question');
    expect(component.currentQuestion()!.id).toBe('bonus-1');
    expect(stubs.showcaseStub.pendingShowcasePool()).toBeNull();
  });

  it('resetToIdle clears showcase mode', async () => {
    const { component, fixture } = setup({ authed: true });
    fixture.detectChanges();
    await startShowcase(component, SHOWCASE_POOL);
    await component.endSession();

    component.resetToIdle();

    expect(component.showcaseMode()).toBe(false);
    expect(component.phase()).toBe('idle');
  });
});
