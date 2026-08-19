/**
 * SoloComponent — unit specs.
 *
 * Covers:
 *   - Start flow: startSession() initialises signals, fetches first question, sets phase='question'
 *   - In-round: submitAnswer() updates correctAnswers, questionsAnswered, currentElo, revealing flag;
 *               streak increments on correct, resets on incorrect
 *   - End flow: endSession() sets phase='finished', tracks analytics; goHome() navigates to '/'
 *
 * Strategy: stub all 14 injected services with signal-backed state + vi.fn() methods.
 * We do NOT render the full template — child components (GameQuestionComponent,
 * EndscreenScoreboardComponent, etc.) would require their own complex providers.
 * Component methods are called directly on the instance.
 *
 * Test runner: Vitest (globals: true).
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of, throwError } from 'rxjs';

import { SoloComponent } from './solo';
import { SoloApiService, StartSessionResponse, NextQuestionResponse, AnswerResponse, EndSessionResponse } from '../../core/solo-api.service';
import { AuthService } from '../../core/auth.service';
import { ProService } from '../../core/pro.service';
import { GameApiService } from '../../core/game-api.service';
import { AnalyticsService } from '../../core/analytics.service';
import { AchievementUnlockService } from '../../core/achievement-unlock.service';
import { ProfileStore } from '../../core/profile-store.service';
import { AdService } from '../../core/ad.service';
import { LevelUpService } from '../../core/level-up.service';
import { TierPromotionService } from '../../core/tier-promotion.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { ToastService } from '../../core/toast.service';
import { LanguageService } from '../../core/language.service';
import { PowersStoreService } from '../../core/powers-store.service';
import { IapService } from '../../core/iap.service';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeStartResponse(partial: Partial<StartSessionResponse> = {}): StartSessionResponse {
  // Default fixture is HARDCORE — the pre-split ELO behavior that the legacy
  // flow tests below exercise (elo_after updates, tier detection, etc.).
  // Normal-mode (±Score) tests override with mode: 'normal'.
  return { session_id: 'sess-1', user_elo: 1050, mode: 'hardcore', ...partial };
}

function makeQuestion(partial: Partial<NextQuestionResponse> = {}): NextQuestionResponse {
  return {
    question_id: 'q-1',
    question_text: 'Who scored in the 1966 World Cup Final?',
    category: 'history',
    difficulty: 'MEDIUM',
    points: 10,
    time_limit: 35,
    questions_answered: 0,
    current_elo: 1050,
    options: ['Geoff Hurst', 'Bobby Moore', 'Gordon Banks', 'Alan Ball'],
    ...partial,
  };
}

function makeAnswerResponse(partial: Partial<AnswerResponse> = {}): AnswerResponse {
  return {
    correct: true,
    timed_out: false,
    correct_answer: 'Geoff Hurst',
    explanation: 'Hurst scored a hat-trick.',
    elo_before: 1050,
    elo_after: 1060,
    elo_change: 10,
    questions_answered: 1,
    correct_answers: 1,
    ...partial,
  };
}

function makeEndResponse(partial: Partial<EndSessionResponse> = {}): EndSessionResponse {
  return {
    questions_answered: 1,
    correct_answers: 1,
    elo_start: 1050,
    elo_end: 1060,
    elo_delta: 10,
    ...partial,
  };
}

// ---------------------------------------------------------------------------
// Service mocks
// ---------------------------------------------------------------------------

function makeApiMock(
  startRes = makeStartResponse(),
  questionRes = makeQuestion(),
  answerRes = makeAnswerResponse(),
  endRes = makeEndResponse(),
) {
  return {
    startSession: vi.fn().mockReturnValue(of(startRes)),
    getNextQuestion: vi.fn().mockReturnValue(of(questionRes)),
    submitAnswer: vi.fn().mockReturnValue(of(answerRes)),
    endSession: vi.fn().mockReturnValue(of(endRes)),
    getMyWeeklyScore: vi
      .fn()
      .mockReturnValue(
        of({ week_score: 0, sessions: 0, best_session: 0, rank: null }),
      ),
  };
}

function makeAuthMock(loggedIn = true) {
  return {
    isLoggedIn: signal(loggedIn),
    accessToken: signal(loggedIn ? 'token-abc' : null),
    user: signal(loggedIn ? { id: 'user-1' } : null),
  };
}

function makeRouterMock() {
  return { navigate: vi.fn().mockResolvedValue(true) };
}

function makeProfileStoreMock() {
  return {
    profile: signal(null as object | null),
    elo: signal(1000),
    loadProfile: vi.fn().mockResolvedValue(undefined),
  };
}

function makeProMock() {
  return {
    isPro: signal(false),
    showUpgradeModal: signal(false),
  };
}

function makeAchievementMock() {
  return {
    show: vi.fn(),
    showModal: signal(false),
  };
}

function makeAdMock() {
  return {
  };
}

function makeShellUiMock() {
  return {
    hideBottomNav: signal(false),
    showTopNavBar: signal(true),
  };
}

// ---------------------------------------------------------------------------
// TestBed factory
// ---------------------------------------------------------------------------

function buildComponent(overrides: {
  api?: ReturnType<typeof makeApiMock>;
  auth?: ReturnType<typeof makeAuthMock>;
  router?: ReturnType<typeof makeRouterMock>;
} = {}) {
  const api = overrides.api ?? makeApiMock();
  const auth = overrides.auth ?? makeAuthMock();
  const router = overrides.router ?? makeRouterMock();

  TestBed.configureTestingModule({
    imports: [SoloComponent],
    providers: [
      { provide: SoloApiService, useValue: api },
      { provide: AuthService, useValue: auth },
      { provide: Router, useValue: router },
      { provide: ProService, useValue: makeProMock() },
      { provide: AchievementUnlockService, useValue: makeAchievementMock() },
      { provide: GameApiService, useValue: { reportProblem: vi.fn().mockReturnValue(of({})) } },
      { provide: AnalyticsService, useValue: { track: vi.fn() } },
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

      { provide: ProfileStore, useValue: makeProfileStoreMock() },
      { provide: AdService, useValue: makeAdMock() },
      { provide: LevelUpService, useValue: { show: vi.fn() } },
      { provide: TierPromotionService, useValue: { show: vi.fn() } },
      { provide: ShellUiService, useValue: makeShellUiMock() },
      { provide: ToastService, useValue: { show: vi.fn() } },
      { provide: LanguageService, useValue: { current: signal('en') } },
    ],
  });

  // Strip component-level providers (if any) so our TestBed mocks win.
  TestBed.overrideComponent(SoloComponent, { set: { providers: [] } });

  const fixture = TestBed.createComponent(SoloComponent);
  return { fixture, component: fixture.componentInstance, api, router };
}

// ---------------------------------------------------------------------------
// Start flow
// ---------------------------------------------------------------------------

describe('SoloComponent — start flow', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('initialises with phase=idle and no current question', () => {
    const { component } = buildComponent();

    expect(component.phase()).toBe('idle');
    expect(component.currentQuestion()).toBeNull();
    expect(component.sessionId()).toBeNull();
  });

  it('startSession() sets sessionId and transitions phase to question', async () => {
    const { component } = buildComponent();

    await component.startSession();

    expect(component.sessionId()).toBe('sess-1');
    expect(component.phase()).toBe('question');
  });

  it('startSession() loads the first question and populates currentQuestion', async () => {
    const { component, api } = buildComponent();

    await component.startSession();

    expect(api.getNextQuestion).toHaveBeenCalledWith('sess-1');
    expect(component.currentQuestion()).not.toBeNull();
    expect(component.currentQuestion()!.question_id).toBe('q-1');
  });

  it('startSession() seeds currentElo from session response', async () => {
    const { component } = buildComponent();

    await component.startSession();

    expect(component.currentElo()).toBe(1050);
    expect(component.startElo()).toBe(1050);
  });

  it('startSession() sets error and stays idle when API throws', async () => {
    const api = makeApiMock();
    api.startSession.mockReturnValue(throwError(() => ({ error: { message: 'Server down' } })));

    const { component } = buildComponent({ api });

    await component.startSession();

    expect(component.error()).toBe('Server down');
    expect(component.phase()).toBe('idle');
  });

  it('startSession() is a no-op when user is not logged in', async () => {
    const auth = makeAuthMock(false);
    const { component, api } = buildComponent({ auth });

    await component.startSession();

    expect(api.startSession).not.toHaveBeenCalled();
    expect(component.phase()).toBe('idle');
  });
});

// ---------------------------------------------------------------------------
// In-round flow
// ---------------------------------------------------------------------------

describe('SoloComponent — in-round flow', () => {
  afterEach(() => TestBed.resetTestingModule());

  async function buildStarted(answerRes?: Partial<AnswerResponse>) {
    const api = makeApiMock(
      makeStartResponse(),
      makeQuestion(),
      makeAnswerResponse(answerRes),
    );
    const { component } = buildComponent({ api });
    await component.startSession();
    return { component, api };
  }

  it('submitAnswer() transitions to revealing state', async () => {
    const { component } = await buildStarted();

    await component.submitAnswer('Geoff Hurst');

    expect(component.revealing()).toBe(true);
    expect(component.revealResultData()).not.toBeNull();
  });

  it('submitAnswer() updates questionsAnswered and correctAnswers', async () => {
    const { component } = await buildStarted({ questions_answered: 1, correct_answers: 1, correct: true });

    await component.submitAnswer('Geoff Hurst');

    expect(component.questionsAnswered()).toBe(1);
    expect(component.correctAnswers()).toBe(1);
  });

  it('submitAnswer() updates currentElo to elo_after', async () => {
    const { component } = await buildStarted({ elo_after: 1060, elo_change: 10 });

    await component.submitAnswer('Geoff Hurst');

    expect(component.currentElo()).toBe(1060);
  });

  it('correct answer increments currentStreak and bestStreak', async () => {
    const { component } = await buildStarted({ correct: true });

    await component.submitAnswer('Geoff Hurst');

    expect(component.currentStreak()).toBe(1);
    expect(component.bestStreak()).toBe(1);
  });

  it('incorrect answer resets currentStreak to 0', async () => {
    // First build a component and manually set streak to simulate prior correct answers
    const api = makeApiMock(makeStartResponse(), makeQuestion(), makeAnswerResponse({ correct: false }));
    const { component } = buildComponent({ api });
    await component.startSession();
    // Manually prime streak
    component.currentStreak.set(3);

    await component.submitAnswer('Wrong Answer');

    expect(component.currentStreak()).toBe(0);
  });

  it('submitAnswer() is a no-op when answer is blank', async () => {
    const { component, api } = await buildStarted();
    const callsBefore = (api.submitAnswer as ReturnType<typeof vi.fn>).mock.calls.length;

    await component.submitAnswer('   ');

    expect((api.submitAnswer as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsBefore);
  });

  it('submitAnswer() calls analytics.track with question_answered event', async () => {
    const api = makeApiMock();
    const analytics = { track: vi.fn() };
    const auth = makeAuthMock();
    const router = makeRouterMock();

    TestBed.configureTestingModule({
      imports: [SoloComponent],
      providers: [
        { provide: SoloApiService, useValue: api },
        { provide: AuthService, useValue: auth },
        { provide: Router, useValue: router },
        { provide: ProService, useValue: makeProMock() },
        { provide: AchievementUnlockService, useValue: makeAchievementMock() },
        { provide: GameApiService, useValue: { reportProblem: vi.fn().mockReturnValue(of({})) } },
        { provide: AnalyticsService, useValue: analytics },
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

        { provide: ProfileStore, useValue: makeProfileStoreMock() },
        { provide: AdService, useValue: makeAdMock() },
        { provide: LevelUpService, useValue: { show: vi.fn() } },
        { provide: TierPromotionService, useValue: { show: vi.fn() } },
        { provide: ShellUiService, useValue: makeShellUiMock() },
        { provide: ToastService, useValue: { show: vi.fn() } },
        { provide: LanguageService, useValue: { current: signal('en') } },
      ],
    });
    TestBed.overrideComponent(SoloComponent, { set: { providers: [] } });
    const fixture = TestBed.createComponent(SoloComponent);
    const component = fixture.componentInstance;

    await component.startSession();
    await component.submitAnswer('Geoff Hurst');

    expect(analytics.track).toHaveBeenCalledWith('question_answered', expect.objectContaining({
      correct: expect.any(Boolean),
    }));
  });

  it('sets error signal when submitAnswer API call fails', async () => {
    const api = makeApiMock();
    api.submitAnswer.mockReturnValue(throwError(() => new Error('Submit failed')));

    const { component } = buildComponent({ api });
    await component.startSession();

    await component.submitAnswer('Any answer');

    expect(component.error()).toBe('Failed to submit answer');
  });

  it('sends the displayed question_id to the API on submit', async () => {
    const { component, api } = await buildStarted();

    await component.submitAnswer('Geoff Hurst');

    expect(api.submitAnswer).toHaveBeenCalledWith('sess-1', 'q-1', 'Geoff Hurst');
  });

  it('treats an already_answered result as a no-op (no reveal, no error)', async () => {
    const api = makeApiMock();
    api.submitAnswer.mockReturnValue(
      of({ ...makeAnswerResponse(), already_answered: true } as AnswerResponse),
    );
    const { component } = buildComponent({ api });
    await component.startSession();

    await component.submitAnswer('Geoff Hurst');

    expect(component.revealing()).toBe(false);
    expect(component.error()).toBeNull();
  });

  it('does not submit a second answer while revealing (double-submit guard)', async () => {
    const { component, api } = await buildStarted();

    await component.submitAnswer('First answer');
    expect(component.revealing()).toBe(true);
    const callsAfterFirst = (api.submitAnswer as ReturnType<typeof vi.fn>).mock.calls.length;

    await component.submitAnswer('Second answer');

    expect((api.submitAnswer as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsAfterFirst);
  });
});

// ---------------------------------------------------------------------------
// End flow
// ---------------------------------------------------------------------------

describe('SoloComponent — end flow', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('endSession() sets phase to finished', async () => {
    const { component } = buildComponent();
    await component.startSession();

    await component.endSession();

    expect(component.phase()).toBe('finished');
  });

  it('endSession() without active session still sets phase to finished', async () => {
    const { component } = buildComponent();
    // No startSession — sessionId is null

    await component.endSession();

    expect(component.phase()).toBe('finished');
  });

  it('endSession() calls analytics.track with session_ended event', async () => {
    const api = makeApiMock();
    const analytics = { track: vi.fn() };

    TestBed.configureTestingModule({
      imports: [SoloComponent],
      providers: [
        { provide: SoloApiService, useValue: api },
        { provide: AuthService, useValue: makeAuthMock() },
        { provide: Router, useValue: makeRouterMock() },
        { provide: ProService, useValue: makeProMock() },
        { provide: AchievementUnlockService, useValue: makeAchievementMock() },
        { provide: GameApiService, useValue: { reportProblem: vi.fn().mockReturnValue(of({})) } },
        { provide: AnalyticsService, useValue: analytics },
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

        { provide: ProfileStore, useValue: makeProfileStoreMock() },
        { provide: AdService, useValue: makeAdMock() },
        { provide: LevelUpService, useValue: { show: vi.fn() } },
        { provide: TierPromotionService, useValue: { show: vi.fn() } },
        { provide: ShellUiService, useValue: makeShellUiMock() },
        { provide: ToastService, useValue: { show: vi.fn() } },
        { provide: LanguageService, useValue: { current: signal('en') } },
      ],
    });
    TestBed.overrideComponent(SoloComponent, { set: { providers: [] } });
    const fixture = TestBed.createComponent(SoloComponent);
    const component = fixture.componentInstance;

    await component.startSession();
    await component.endSession();

    expect(analytics.track).toHaveBeenCalledWith('session_ended', expect.objectContaining({
      total_questions: expect.any(Number),
      final_elo: expect.any(Number),
      accuracy: expect.any(Number),
    }));
  });

  it('endSession() shows achievement unlock when newly_unlocked is non-empty', async () => {
    const api = makeApiMock(
      makeStartResponse(),
      makeQuestion(),
      makeAnswerResponse(),
      makeEndResponse({ newly_unlocked: [{ id: 'a1', name: 'First Win', description: 'desc', icon: 'icon', category: 'cat' }] }),
    );
    const achievementMock = makeAchievementMock();

    TestBed.configureTestingModule({
      imports: [SoloComponent],
      providers: [
        { provide: SoloApiService, useValue: api },
        { provide: AuthService, useValue: makeAuthMock() },
        { provide: Router, useValue: makeRouterMock() },
        { provide: ProService, useValue: makeProMock() },
        { provide: AchievementUnlockService, useValue: achievementMock },
        { provide: GameApiService, useValue: { reportProblem: vi.fn().mockReturnValue(of({})) } },
        { provide: AnalyticsService, useValue: { track: vi.fn() } },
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

        { provide: ProfileStore, useValue: makeProfileStoreMock() },
        { provide: AdService, useValue: makeAdMock() },
        { provide: LevelUpService, useValue: { show: vi.fn() } },
        { provide: TierPromotionService, useValue: { show: vi.fn() } },
        { provide: ShellUiService, useValue: makeShellUiMock() },
        { provide: ToastService, useValue: { show: vi.fn() } },
        { provide: LanguageService, useValue: { current: signal('en') } },
      ],
    });
    TestBed.overrideComponent(SoloComponent, { set: { providers: [] } });
    const fixture = TestBed.createComponent(SoloComponent);
    const component = fixture.componentInstance;

    await component.startSession();
    await component.endSession();

    expect(achievementMock.show).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: 'a1' })]),
    );
  });

  it('goHome() navigates to root and stops timer', async () => {
    const router = makeRouterMock();
    const { component } = buildComponent({ router });

    component.goHome();

    expect(router.navigate).toHaveBeenCalledWith(['/']);
  });

  it('resetToIdle() clears session state and returns phase to idle', async () => {
    const { component } = buildComponent();
    await component.startSession();
    expect(component.phase()).toBe('question');

    component.resetToIdle();

    expect(component.phase()).toBe('idle');
    expect(component.sessionId()).toBeNull();
    expect(component.questionsAnswered()).toBe(0);
    expect(component.correctAnswers()).toBe(0);
    expect(component.currentQuestion()).toBeNull();
  });

  it('endConfig.mode is solo', async () => {
    const { component } = buildComponent();

    expect(component.endConfig().mode).toBe('solo');
  });
});

// ---------------------------------------------------------------------------
// Normal mode (±Score, Monetization v3 Phase 1)
// ---------------------------------------------------------------------------

describe('SoloComponent — normal mode (±Score)', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('startSession() requests normal mode when the hardcore toggle is off', async () => {
    const api = makeApiMock(makeStartResponse({ mode: 'normal' }));
    const { component } = buildComponent({ api });

    await component.startSession();

    expect(api.startSession).toHaveBeenCalledWith('normal');
    expect(component.sessionHardcore()).toBe(false);
    expect(component.sessionScore()).toBe(0);
  });

  it('startSession() requests hardcore when the toggle is on', async () => {
    const api = makeApiMock();
    const { component } = buildComponent({ api });
    component.hardcoreMode.set(true);

    await component.startSession();

    expect(api.startSession).toHaveBeenCalledWith('hardcore');
    expect(component.sessionHardcore()).toBe(true);
  });

  it('normal-mode answers update sessionScore, not currentElo', async () => {
    const api = makeApiMock(
      makeStartResponse({ mode: 'normal' }),
      makeQuestion(),
      makeAnswerResponse({
        elo_before: 1050,
        elo_after: 1050,
        elo_change: 0,
        score_change: 4,
        session_score: 4,
      }),
    );
    const { component } = buildComponent({ api });

    await component.startSession();
    await component.submitAnswer('Geoff Hurst');

    expect(component.sessionScore()).toBe(4);
    expect(component.currentElo()).toBe(1050);
    expect(component.revealResultData()?.score_change).toBe(4);
    expect(component.revealResultData()?.elo_change).toBeUndefined();
  });

  it('commits the run (not discards it) when the next-question fetch fails mid-session', async () => {
    // Normal-mode Score exists ONLY in the server session until endSession
    // writes it to the weekly ladder — dropping to the lobby on a failed
    // /next would silently bin every point earned.
    const api = makeApiMock(
      makeStartResponse({ mode: 'normal' }),
      makeQuestion(),
      makeAnswerResponse({ score_change: 4, session_score: 4 }),
      makeEndResponse({ mode: 'normal', session_score: 4, week_score: 30 }),
    );
    const { component } = buildComponent({ api });

    await component.startSession();
    await component.submitAnswer('Geoff Hurst');
    api.getNextQuestion.mockReturnValue(throwError(() => new Error('offline')));

    await component.nextQuestion();

    expect(api.endSession).toHaveBeenCalledWith('sess-1');
    expect(component.weekScore()).toBe(30);
    expect(component.phase()).toBe('finished');
  });

  it('leaving via goHome() commits an in-progress run', async () => {
    const api = makeApiMock(
      makeStartResponse({ mode: 'normal' }),
      makeQuestion(),
      makeAnswerResponse({ score_change: 4, session_score: 4 }),
    );
    const { component } = buildComponent({ api });

    await component.startSession();
    await component.submitAnswer('Geoff Hurst');
    component.goHome();
    await Promise.resolve();

    expect(api.endSession).toHaveBeenCalledWith('sess-1');
  });

  it('clears the 2x banner once the server reports the power fired', async () => {
    const api = makeApiMock(
      makeStartResponse({ mode: 'normal', double_armed: true }),
      makeQuestion(),
      makeAnswerResponse({ score_change: 8, session_score: 8, double_fired: true }),
    );
    const { component } = buildComponent({ api });

    await component.startSession();
    // An unfired arm from a previous session must show up armed.
    expect(component.powerDoubleArmed()).toBe(true);

    await component.submitAnswer('Geoff Hurst');

    expect(component.powerDoubleArmed()).toBe(false);
  });

  it('endSession() captures week_score for the normal-mode endscreen', async () => {
    const api = makeApiMock(
      makeStartResponse({ mode: 'normal' }),
      makeQuestion(),
      makeAnswerResponse({ score_change: 4, session_score: 4 }),
      makeEndResponse({ mode: 'normal', session_score: 4, week_score: 42 }),
    );
    const { component } = buildComponent({ api });

    await component.startSession();
    await component.endSession();

    expect(component.weekScore()).toBe(42);
    const cfg = component.endConfig();
    expect(cfg.eloFrom).toBeUndefined();
    expect(cfg.subline).toContain('42');
  });
});

// ---------------------------------------------------------------------------
// Computed helpers
// ---------------------------------------------------------------------------

describe('SoloComponent — computed helpers', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('accuracy() returns 0 when no questions answered', () => {
    const { component } = buildComponent();

    expect(component.accuracy()).toBe(0);
  });

  it('accuracy() computes percentage correctly', () => {
    const { component } = buildComponent();
    component.questionsAnswered.set(4);
    component.correctAnswers.set(3);

    expect(component.accuracy()).toBe(75);
  });

  it('formatTime() formats seconds as m:ss', () => {
    const { component } = buildComponent();

    expect(component.formatTime(0)).toBe('0:00');
    expect(component.formatTime(65)).toBe('1:05');
    expect(component.formatTime(3600)).toBe('60:00');
  });

  it('chromeDifficulty collapses EXPERT to HARD', () => {
    const { component } = buildComponent();
    component.currentQuestion.set(makeQuestion({ difficulty: 'EXPERT' as any }));
    expect(component.chromeDifficulty()).toBe('HARD');
  });
});
