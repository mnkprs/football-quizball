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
      { provide: IapService, useValue: { products: signal([]), purchasePointsPack: () => Promise.resolve() } },

      { provide: TierPromotionService,   useValue: stubs.tierPromotionStub },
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
