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

import { LogoQuizComponent, isStreakMilestone } from './logo-quiz';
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
import { ParticleBurstService } from '../../core/particle-burst.service';
import { AchievementUnlockService } from '../../core/achievement-unlock.service';
import { GameApiService } from '../../core/game-api.service';
import { LanguageService } from '../../core/language.service';
import { ToastService } from '../../core/toast.service';
import { QueueStateService } from '../../core/queue-state.service';
import { BattleRoyaleStore } from '../../_legacy/battle-royale/battle-royale.store';
import { PowersStoreService } from '../../core/powers-store.service';
import { IapService } from '../../core/iap.service';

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
    saveStreak: vi.fn(),
  };

  const leaderboardStub = {
    getMyLeaderboardEntries: () =>
      of({
        soloMe: null,
        blitzMe: null,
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
    refresh: vi.fn().mockResolvedValue(undefined),
    awaitPointsIncrease: vi.fn().mockResolvedValue(true),
    logoQuizBestStreak: signal(0),
    logoQuizHardcoreBestStreak: signal(0),
    logoQuizNormalCorrect: signal(0),
    logoQuizHardcoreCorrect: signal(0),
    logoQuizAnswered: signal(0),
    logoQuizHardcoreAnswered: signal(0),
    stepOvrPoints: signal(0),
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
    showRewardedAd: vi.fn().mockResolvedValue(true),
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

  const particlesStub = {
    burst: vi.fn(),
  };

  const iapStub = {
    products: signal<Array<{ id: string; type: string; price: string | null }>>([]),
    purchasePointsPack: vi.fn().mockResolvedValue(undefined),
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
    particlesStub,
    iapStub,
    achievementStub,
    gameApiStub,
    langStub,
    toastStub,
    queueStateStub,
    brStoreStub,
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
          adShowing: signal(false),
        } },
      { provide: IapService,             useValue: stubs.iapStub },
      { provide: ParticleBurstService,   useValue: stubs.particlesStub },
      { provide: AchievementUnlockService, useValue: stubs.achievementStub },
      { provide: GameApiService,         useValue: stubs.gameApiStub },
      { provide: LanguageService,        useValue: stubs.langStub },
      { provide: ToastService,           useValue: stubs.toastStub },
      { provide: QueueStateService,      useValue: stubs.queueStateStub },
      { provide: BattleRoyaleStore,      useValue: stubs.brStoreStub },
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

    it('scores a fully typed correct answer on timeout (buzzer-beater) — correct, no timed_out flag', async () => {
      // The "typed Feyenoord but never tapped the suggestion" bug: the timer
      // auto-submits whatever is typed, and a correct answer must count as a
      // plain correct answer (timeout verdict downgraded when correct).
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      const servedId = component.currentQuestion()!.id;
      const correct = ANON_POOL.find(e => e.id === servedId)!.correct_answer;
      component.onTypedAnswerChanged(correct);
      await component.onTimeout();
      fixture.detectChanges();

      expect(component.revealing()).toBe(true);
      expect(component.revealResultData()!.correct).toBe(true);
      expect(component.revealResultData()!.timed_out).toBeUndefined();
      expect(component.correctAnswers()).toBe(1);
    });

    it('keeps the timeout verdict when the typed answer at timeout is wrong', async () => {
      const { component, fixture } = setup();
      fixture.detectChanges();
      await component.startPlaying();
      fixture.detectChanges();

      component.onTypedAnswerChanged('Wrong FC');
      await component.onTimeout();
      fixture.detectChanges();

      expect(component.revealResultData()!.correct).toBe(false);
      expect(component.revealResultData()!.timed_out).toBe(true);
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
// Authed timeout auto-submit (buzzer-beater)
//
// When the 30s timer fires, onTimeout submits whatever the player had typed
// (timed_out=true) instead of the bare 'TIMEOUT' sentinel. The backend grades
// it on merit, so the reveal must reflect the SERVER's verdict — a correct
// buzzer-beater comes back correct with timed_out=false.
// ---------------------------------------------------------------------------

describe('LogoQuizComponent — timeout auto-submit (authed)', () => {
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

  it('POSTs the typed text with timed_out=true and mirrors the server verdict (correct, not timed out)', async () => {
    const { component, stubs } = setup({ authed: true });
    component.currentQuestion.set(SERVED);
    component.phase.set('question');
    component.onTypedAnswerChanged('Feyenoord');
    stubs.logoApiStub.submitAnswer.mockReturnValue(
      of({
        correct: true,
        timed_out: false, // server downgraded the timeout: graded on merit
        correct_answer: 'Feyenoord',
        original_image_url: '/logos/q-served-orig.png',
        elo_before: 1000,
        elo_after: 1010,
        elo_change: 10,
      } satisfies LogoAnswerResponse),
    );
    stubs.logoApiStub.getQuestion.mockReturnValue(of(SERVED)); // prefetch

    await component.onTimeout();

    expect(stubs.logoApiStub.submitAnswer).toHaveBeenCalledWith(
      'q-served',
      'Feyenoord',
      true,
      false,
      expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/),
    );
    expect(component.revealing()).toBe(true);
    expect(component.revealResultData()!.correct).toBe(true);
    expect(component.revealResultData()!.timed_out).toBeUndefined();
    expect(component.correctAnswers()).toBe(1);
  });

  it('falls back to the TIMEOUT sentinel when nothing was typed', async () => {
    const { component, stubs } = setup({ authed: true });
    component.currentQuestion.set(SERVED);
    component.phase.set('question');
    stubs.logoApiStub.submitAnswer.mockReturnValue(
      of({
        correct: false,
        timed_out: true,
        correct_answer: 'Feyenoord',
        original_image_url: '/logos/q-served-orig.png',
        elo_before: 1000,
        elo_after: 990,
        elo_change: -10,
      } satisfies LogoAnswerResponse),
    );
    stubs.logoApiStub.getQuestion.mockReturnValue(of(SERVED)); // prefetch

    await component.onTimeout();

    expect(stubs.logoApiStub.submitAnswer).toHaveBeenCalledWith(
      'q-served',
      'TIMEOUT',
      true,
      false,
      expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/),
    );
    expect(component.revealResultData()!.correct).toBe(false);
    expect(component.revealResultData()!.timed_out).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// End-of-session earn pipeline (authed)
// ---------------------------------------------------------------------------

describe('LogoQuizComponent — end-of-session earn pipeline', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('an authed (ranked) session calls checkAchievements on end', async () => {
    const { component, fixture, stubs } = setup({ authed: true });
    stubs.authStub.user.set({ id: 'u1' });
    stubs.logoApiStub.getQuestion.mockReturnValue(
      of({ id: 'q1', difficulty: 'EASY', image_url: '/q1.png' }),
    );
    fixture.detectChanges();
    await component.startPlaying();

    await component.endSession();

    expect(stubs.logoApiStub.checkAchievements).toHaveBeenCalledTimes(1);
    // Unrated: the ELO-delta argument is always 0; the run id is the session id.
    const sessionId = stubs.logoApiStub.getQuestion.mock.calls[0][2];
    expect(sessionId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(stubs.logoApiStub.checkAchievements).toHaveBeenCalledWith(0, 0, 0, sessionId);
  });

  it('session_ended sends the run max streak instead of an ELO delta', async () => {
    const { component, fixture, stubs } = setup({ authed: true });
    stubs.logoApiStub.getQuestion.mockReturnValue(
      of({ id: 'q1', difficulty: 'EASY', image_url: '/q1.png' }),
    );
    fixture.detectChanges();
    await component.startPlaying();
    component.runBestStreak.set(6);

    await component.endSession();

    const call = stubs.analyticsStub.track.mock.calls.find(([name]) => name === 'session_ended');
    expect(call?.[1]).toEqual(expect.objectContaining({ max_streak: 6 }));
    expect(call?.[1]).not.toHaveProperty('elo_delta');
  });
});

// ---------------------------------------------------------------------------
// Free-pool reminder — every 20 answered logos, non-Pro only
// ---------------------------------------------------------------------------

describe('LogoQuizComponent — free-pool reminder (every 20 logos)', () => {
  /** Drive N full anon rounds (submit → dismiss-if-shown → next). */
  async function playRounds(
    component: LogoQuizComponent,
    fixture: ComponentFixture<LogoQuizComponent>,
    n: number,
    onReveal?: (answered: number) => void,
  ) {
    for (let i = 0; i < n; i++) {
      await component.submitAnswer('Wrong Team FC');
      fixture.detectChanges();
      onReveal?.(component.questionsAnswered());
      if (component.showPoolReminder()) component.dismissPoolReminder();
      await component.nextQuestion();
      fixture.detectChanges();
    }
  }

  it('stays hidden for the first 19 answers', async () => {
    const { component, fixture } = setup();
    fixture.detectChanges();
    await component.startPlaying();
    fixture.detectChanges();

    const seen: number[] = [];
    await playRounds(component, fixture, 19, (answered) => {
      if (component.showPoolReminder()) seen.push(answered);
    });

    expect(seen).toEqual([]);
    expect(component.showPoolReminder()).toBe(false);
  });

  it('shows on the 20th and 40th answer of a session, not in between', async () => {
    const { component, fixture, stubs } = setup();
    fixture.detectChanges();
    await component.startPlaying();
    fixture.detectChanges();

    const seen: number[] = [];
    await playRounds(component, fixture, 40, (answered) => {
      if (component.showPoolReminder()) seen.push(answered);
    });

    expect(seen).toEqual([20, 40]);
    expect(stubs.analyticsStub.track).toHaveBeenCalledWith(
      'logo_pool_reminder_shown',
      expect.objectContaining({ answered: 20, pool_size: 300, anon: true }),
    );
  });

  it('never shows for Pro players', async () => {
    const { component, fixture, stubs } = setup();
    stubs.proStub.isPro = () => true;
    fixture.detectChanges();
    await component.startPlaying();
    fixture.detectChanges();

    const seen: number[] = [];
    await playRounds(component, fixture, 20, (answered) => {
      if (component.showPoolReminder()) seen.push(answered);
    });

    expect(seen).toEqual([]);
  });

  it('resets when a new session starts', async () => {
    const { component, fixture } = setup();
    fixture.detectChanges();
    await component.startPlaying();
    fixture.detectChanges();

    await playRounds(component, fixture, 19);
    await component.submitAnswer('Wrong Team FC');
    fixture.detectChanges();
    expect(component.showPoolReminder()).toBe(true);

    await component.startPlaying();
    fixture.detectChanges();
    expect(component.showPoolReminder()).toBe(false);
    expect(component.questionsAnswered()).toBe(0);
  });

  it('CTA sends anon players to /login (they cannot buy Pro signed out)', async () => {
    const { component, fixture } = setup();
    fixture.detectChanges();
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    component.showPoolReminder.set(true);
    component.poolReminderGoPro();

    expect(component.showPoolReminder()).toBe(false);
    expect(navigate).toHaveBeenCalledWith(['/login']);
  });

  it('CTA opens the upgrade modal in the logo context for signed-in players', async () => {
    const { component, fixture, stubs } = setup({ authed: true });
    fixture.detectChanges();

    component.showPoolReminder.set(true);
    component.poolReminderGoPro();

    expect(component.showPoolReminder()).toBe(false);
    expect(stubs.proStub.triggerContext()).toBe('logo');
    expect(stubs.proStub.showUpgradeModal()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Streak redesign (unrated logo quiz)
// ---------------------------------------------------------------------------

function answerResponse(overrides: Partial<LogoAnswerResponse> = {}): LogoAnswerResponse {
  return {
    correct: true,
    timed_out: false,
    correct_answer: 'Ajax',
    original_image_url: '/logos/orig.png',
    elo_before: 1000,
    elo_after: 1000,
    elo_change: 0,
    ...overrides,
  };
}

const STREAK_Q: LogoQuestionResponse = { id: 'q-streak', difficulty: 'EASY', image_url: '/logos/q.png' };
const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** Authed component with a question on screen and a prefetch stub. */
function authedOnQuestion() {
  const ctx = setup({ authed: true });
  ctx.component.currentQuestion.set(STREAK_Q);
  ctx.component.phase.set('question');
  ctx.stubs.logoApiStub.getQuestion.mockReturnValue(of(STREAK_Q));
  return ctx;
}

describe('LogoQuizComponent — streak', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends the run session id on question and answer calls', async () => {
    const { component, stubs } = setup({ authed: true });
    stubs.logoApiStub.getQuestion.mockReturnValue(of(STREAK_Q));
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse()));

    await component.startPlaying();
    await component.submitAnswer('Ajax');

    const sid = stubs.logoApiStub.getQuestion.mock.calls[0][2];
    expect(sid).toMatch(SESSION_ID);
    expect(stubs.logoApiStub.submitAnswer).toHaveBeenCalledWith('q-streak', 'Ajax', false, false, sid);
  });

  it('the server streak overrides the local counter', async () => {
    const { component, stubs } = authedOnQuestion();
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ streak: 7, best_streak: 9 })));

    await component.submitAnswer('Ajax');

    expect(component.currentStreak()).toBe(7);
    expect(component.runBestStreak()).toBe(7);
  });

  it('counts locally when the response carries no streak (older backend)', async () => {
    const { component, stubs } = authedOnQuestion();
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse()));
    await component.submitAnswer('Ajax');
    expect(component.currentStreak()).toBe(1);

    await component.nextQuestion();
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ correct: false })));
    await component.submitAnswer('Wrong');
    expect(component.currentStreak()).toBe(0);
    expect(component.runBestStreak()).toBe(1);
  });

  it('the reveal carries no ELO line', async () => {
    const { component, stubs } = authedOnQuestion();
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ elo_change: 0, streak: 1 })));
    await component.submitAnswer('Ajax');
    expect(component.revealResultData()!.elo_change).toBeUndefined();
    expect(component.revealResultData()!.score_change).toBeUndefined();
  });

  it('milestones are 3, 5, 10 and every 5 after', () => {
    expect([1, 2, 3, 4, 5, 6, 9, 10, 11, 15, 20].filter(isStreakMilestone)).toEqual([3, 5, 10, 15, 20]);
  });

  it('fires a particle burst on a milestone correct answer only', async () => {
    const { component, stubs } = authedOnQuestion();
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ streak: 4 })));
    await component.submitAnswer('Ajax');
    expect(stubs.particlesStub.burst).not.toHaveBeenCalled();

    await component.nextQuestion();
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ streak: 5 })));
    await component.submitAnswer('Ajax');
    expect(stubs.particlesStub.burst).toHaveBeenCalledTimes(1);
  });

  it('shows the "+N XP Streak!" float when a streak bonus was paid', async () => {
    const { component, stubs } = authedOnQuestion();
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ streak: 5, streak_bonus_xp: 15 })));
    await component.submitAnswer('Ajax');
    expect(component.lastXpGain()).toBe(15);
    vi.advanceTimersByTime(1500);
    expect(component.lastXpGain()).toBeNull();
  });

  it('no XP float when streak_bonus_xp is 0', async () => {
    const { component, stubs } = authedOnQuestion();
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ streak: 2, streak_bonus_xp: 0 })));
    await component.submitAnswer('Ajax');
    expect(component.lastXpGain()).toBeNull();
  });

  it('nudge: "N more for a new record" only within 3 of beating a saved best of 3+', () => {
    const { component } = setup({ authed: true });
    component.savedBestStreak.set(5);
    const nudgeAt = (streak: number) => {
      component.currentStreak.set(streak);
      component.runBestStreak.set(streak);
      return component.recordNudge();
    };
    expect(nudgeAt(2)).toBeNull(); // 4 away
    expect(nudgeAt(3)).toBe(3);
    expect(nudgeAt(5)).toBe(1);
    expect(nudgeAt(6)).toBeNull(); // passed the best

    component.savedBestStreak.set(2);
    expect(nudgeAt(1)).toBeNull(); // best below 3 — no nudge
  });

  it('NEW RECORD shows once, on the answer that first passes the saved best', async () => {
    const { component, stubs } = authedOnQuestion();
    component.savedBestStreak.set(2);
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ streak: 3 })));
    await component.submitAnswer('Ajax');
    expect(component.newRecordFlash()).toBe(true);

    await component.nextQuestion();
    expect(component.newRecordFlash()).toBe(false);
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ streak: 4 })));
    await component.submitAnswer('Ajax');
    expect(component.newRecordFlash()).toBe(false);
    expect(component.runBeatBest()).toBe(true);
  });

  it('a saved best of 0 (no backfill) still gets NEW RECORD, from 3 in a row', async () => {
    const { component, stubs } = authedOnQuestion();
    component.savedBestStreak.set(0);
    for (const streak of [1, 2]) {
      stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ streak })));
      await component.submitAnswer('Ajax');
      expect(component.newRecordFlash()).toBe(false);
      await component.nextQuestion();
    }
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ streak: 3 })));
    await component.submitAnswer('Ajax');
    expect(component.newRecordFlash()).toBe(true);
    expect(component.runBeatBest()).toBe(true);
  });

  it('a run started before the profile loaded takes the saved best from the server', async () => {
    const { component, stubs } = authedOnQuestion();
    component.savedBestStreak.set(0); // snapshot taken before the profile arrived
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ streak: 3, best_streak: 20 })));
    await component.submitAnswer('Ajax');
    expect(component.savedBestStreak()).toBe(20);
    expect(component.newRecordFlash()).toBe(false);
    expect(component.runBeatBest()).toBe(false);

    // Passing it: the server best now equals the run's best, so the baseline stays at 20.
    await component.nextQuestion();
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ streak: 21, best_streak: 21 })));
    await component.submitAnswer('Ajax');
    expect(component.savedBestStreak()).toBe(20);
    expect(component.newRecordFlash()).toBe(true);

    // After a break the server best equals the run's best: the record must survive.
    await component.nextQuestion();
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ correct: false, streak: 0, best_streak: 21 })));
    await component.submitAnswer('Ajax');
    expect(component.runBeatBest()).toBe(true);
  });

  it('anon play counts the streak locally and never announces a record', async () => {
    const { component, fixture } = setup();
    fixture.detectChanges();
    await component.startPlaying();
    const id = component.currentQuestion()!.id;
    await component.submitAnswer(ANON_POOL.find(e => e.id === id)!.correct_answer);
    expect(component.currentStreak()).toBe(1);
    expect(component.newRecordFlash()).toBe(false);
    expect(component.revealResultData()!.elo_change).toBeUndefined();
  });
});

describe('LogoQuizComponent — streak saver', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const OFFER = { lost_streak: 8, cost: 30, beats_percent: null };

  async function breakWithOffer(offer: { lost_streak: number; cost: number; beats_percent: number | null } = OFFER) {
    const ctx = authedOnQuestion();
    ctx.stubs.logoApiStub.submitAnswer.mockReturnValue(
      of(answerResponse({ correct: false, streak: 0, streak_save: offer })),
    );
    await ctx.component.submitAnswer('Wrong');
    return ctx;
  }

  it('appears only when the answer carries streak_save', async () => {
    const plain = authedOnQuestion();
    plain.stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ correct: false, streak: 0 })));
    await plain.component.submitAnswer('Wrong');
    expect(plain.component.streakSave()).toBeNull();
    TestBed.resetTestingModule();

    const { component } = await breakWithOffer();
    expect(component.streakSave()).toEqual(OFFER);
  });

  it('blocks the next question and any answer while open', async () => {
    const { component, stubs } = await breakWithOffer();
    stubs.logoApiStub.getQuestion.mockClear();
    stubs.logoApiStub.submitAnswer.mockClear();

    await component.nextQuestion();
    expect(component.revealing()).toBe(true); // still on the reveal
    expect(component.currentQuestion()!.id).toBe('q-streak');

    component.revealing.set(false);
    await component.submitAnswer('Ajax');
    await component.onTimeout();
    expect(stubs.logoApiStub.submitAnswer).not.toHaveBeenCalled();
  });

  it('Keep streak spends Points, restores the streak and refreshes the balance', async () => {
    const { component, stubs } = await breakWithOffer();
    stubs.profileStoreStub.stepOvrPoints.set(100);
    stubs.logoApiStub.saveStreak.mockReturnValue(of({ streak: 8, points_balance: 70 }));

    await component.keepStreak();

    const sid = stubs.logoApiStub.submitAnswer.mock.calls[0][4];
    expect(stubs.logoApiStub.saveStreak).toHaveBeenCalledWith(sid);
    expect(component.currentStreak()).toBe(8);
    expect(component.streakSave()).toBeNull();
    expect(stubs.profileStoreStub.refresh).toHaveBeenCalled();
  });

  it('no_streak_to_save closes the sheet quietly', async () => {
    const { component, stubs } = await breakWithOffer();
    stubs.profileStoreStub.stepOvrPoints.set(100);
    stubs.logoApiStub.saveStreak.mockReturnValue(
      throwError(() => ({ status: 409, error: { error: 'no_streak_to_save' } })),
    );

    await component.keepStreak();

    expect(component.streakSave()).toBeNull();
    expect(stubs.toastStub.show).not.toHaveBeenCalled();
  });

  it('insufficient_points flips the action to Get Points, which earns in place via a rewarded ad', async () => {
    const { component, stubs } = await breakWithOffer();
    stubs.profileStoreStub.stepOvrPoints.set(100); // stale-high client balance
    stubs.logoApiStub.saveStreak.mockReturnValue(
      throwError(() => ({ status: 409, error: { error: 'insufficient_points' } })),
    );

    await component.keepStreak();
    expect(component.streakSave()).not.toBeNull();
    expect(component.streakSaveNeedsPoints()).toBe(true);

    stubs.logoApiStub.saveStreak.mockClear();
    await component.keepStreak(); // now "Get Points"
    expect(stubs.adStub.showRewardedAd).toHaveBeenCalledWith('points_topup', expect.anything());
    expect(stubs.profileStoreStub.awaitPointsIncrease).toHaveBeenCalled();
    expect(stubs.logoApiStub.saveStreak).not.toHaveBeenCalled();
    expect(component.streakSaveNeedsPoints()).toBe(false); // Keep is offered again
    expect(component.streakSave()).not.toBeNull();
  });

  it('Get Points after a late ad credit offers Keep instead of another ad', async () => {
    const { component, stubs } = await breakWithOffer();
    stubs.profileStoreStub.stepOvrPoints.set(10);
    stubs.profileStoreStub.awaitPointsIncrease.mockResolvedValueOnce(false); // credit misses the poll window

    await component.keepStreak();
    expect(stubs.adStub.showRewardedAd).toHaveBeenCalledTimes(1);
    expect(component.streakSaveNeedsPoints()).toBe(true);

    stubs.profileStoreStub.refresh.mockImplementation(async () => stubs.profileStoreStub.stepOvrPoints.set(30));
    await component.keepStreak();
    expect(stubs.adStub.showRewardedAd).toHaveBeenCalledTimes(1);
    expect(component.streakSaveNeedsPoints()).toBe(false);
  });

  it('personal-best line counts a higher best set earlier in the same run', async () => {
    const { component, stubs } = authedOnQuestion();
    component.savedBestStreak.set(5);
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ streak: 9 })));
    await component.submitAnswer('Ajax');
    await component.nextQuestion();
    stubs.logoApiStub.submitAnswer.mockReturnValue(
      of(answerResponse({ correct: false, streak: 0, streak_save: { lost_streak: 9, cost: 30, beats_percent: null } })),
    );
    await component.submitAnswer('Wrong');
    expect(component.streakSaveLine()).toBe('Your best run yet.');
    component.declineStreakSave();

    await component.nextQuestion();
    stubs.logoApiStub.submitAnswer.mockReturnValue(of(answerResponse({ streak: 7 })));
    await component.submitAnswer('Ajax');
    await component.nextQuestion();
    stubs.logoApiStub.submitAnswer.mockReturnValue(
      of(answerResponse({ correct: false, streak: 0, streak_save: { lost_streak: 7, cost: 30, beats_percent: null } })),
    );
    await component.submitAnswer('Wrong');
    expect(component.streakSaveLine()).toBe('2 short of your best (9 in a row).');
  });

  it('a balance below the cost renders "Get Points" and a pack purchase when the store has one', async () => {
    const { component, fixture, stubs } = await breakWithOffer();
    stubs.profileStoreStub.stepOvrPoints.set(10);
    stubs.iapStub.products.set([{ id: 'stepovr_points_100', type: 'consumable', price: '$0.99' }]);
    fixture.detectChanges();

    const sheet: HTMLElement = fixture.nativeElement.querySelector('[aria-labelledby="lq-streak-save-title"]');
    expect(sheet.textContent).toContain('Get Points');
    expect(sheet.textContent).toContain('$0.99');
    expect(sheet.textContent).not.toContain('Keep streak');

    await component.buyPackForSave('stepovr_points_100');
    expect(stubs.iapStub.purchasePointsPack).toHaveBeenCalledWith('stepovr_points_100');
  });

  it('never renders a percentage when beats_percent is null — personal-best line instead', async () => {
    const { component, fixture, stubs } = await breakWithOffer();
    component.savedBestStreak.set(10);
    stubs.profileStoreStub.stepOvrPoints.set(100);
    fixture.detectChanges();

    const sheet: HTMLElement = fixture.nativeElement.querySelector('[aria-labelledby="lq-streak-save-title"]');
    expect(sheet.textContent).toContain('Keep your 8 in a row?');
    expect(sheet.textContent).toContain('2 short of your best');
    expect(sheet.textContent).toContain('Keep streak · 30 Points');
    expect(sheet.textContent).not.toContain('%');
  });

  it('shows the server percentile when present', async () => {
    const { component } = await breakWithOffer({ lost_streak: 8, cost: 30, beats_percent: 42 });
    expect(component.streakSaveLine()).toBe('That run beats 42% of players.');
  });

  it('No thanks dismisses and unblocks the next question', async () => {
    const { component } = await breakWithOffer();
    component.declineStreakSave();
    expect(component.streakSave()).toBeNull();
    await component.nextQuestion();
    expect(component.revealing()).toBe(false);
  });
});

describe('LogoQuizComponent — unrated lobby + end screen', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('lobby shows best streak + accuracy per mode, following the hardcore toggle', () => {
    const { component, fixture, stubs } = setup({ authed: true });
    stubs.profileStoreStub.logoQuizBestStreak.set(7);
    stubs.profileStoreStub.logoQuizNormalCorrect.set(15);
    stubs.profileStoreStub.logoQuizAnswered.set(20);
    stubs.profileStoreStub.logoQuizHardcoreBestStreak.set(2);
    fixture.detectChanges();

    let text: string = fixture.nativeElement.textContent;
    expect(text).toContain('BEST STREAK');
    expect(text).toContain('75%');
    expect(text).toContain('15 / 20');
    expect(text).not.toContain('ELO');

    component.toggleHardcore();
    fixture.detectChanges();
    text = fixture.nativeElement.textContent;
    expect(component.lobbyBestStreak()).toBe(2);
    expect(text).toContain('NO ANSWERS YET');
  });

  it('signed-out lobby has no stat cards and the sign-up hint', () => {
    const { fixture } = setup();
    fixture.detectChanges();
    const text: string = fixture.nativeElement.textContent;
    expect(text).not.toContain('BEST STREAK');
    expect(text).toContain('Sign up to save your best streak');
  });

  it('end screen is flat with no ELO, adds the best streak and the NEW RECORD ribbon', async () => {
    const { component, fixture } = setup({ authed: true });
    component.savedBestStreak.set(4);
    component.runBestStreak.set(6);
    component.questionsAnswered.set(8);
    component.correctAnswers.set(7);
    component.phase.set('finished');

    const cfg = component.endConfig();
    expect(cfg.outcome).toBe('flat');
    expect(cfg.eloFrom).toBeUndefined();
    expect(cfg.eloTo).toBeUndefined();
    expect(cfg.tierTo).toBeUndefined();
    expect(cfg.bestStreak).toBe(6);
    expect(cfg.newRecord).toBe(true);

    fixture.detectChanges();
    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain('NEW RECORD');
    expect(text).toContain('BEST STREAK');
    expect(text).not.toContain('ELO');
    expect(fixture.nativeElement.querySelector('app-endscreen-confetti')).not.toBeNull();
  });

  it('no ribbon when the run did not beat the saved best; share text leads with the streak', async () => {
    const { component } = setup({ authed: true });
    component.savedBestStreak.set(9);
    component.runBestStreak.set(6);
    component.questionsAnswered.set(8);
    component.correctAnswers.set(7);
    expect(component.endConfig().newRecord).toBe(false);

    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    await component.shareResult();
    expect(share).toHaveBeenCalledWith({ text: '6 in a row · 7/8 · Stepover Logo Quiz' });
    delete (navigator as { share?: unknown }).share;
  });
});
