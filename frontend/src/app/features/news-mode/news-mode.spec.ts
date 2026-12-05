/**
 * NewsModeComponent — unit specs.
 *
 * Task acceptance mapping (plan step 19):
 *   "Rendering news items from the store" — this component has no NgRx/signal
 *   store; questions come from NewsApiService.getQuestions(). We cover the
 *   equivalent: after loadRound() resolves, the component populates
 *   `questions()` and transitions phase to 'question'.
 *
 *   "Selection interaction (user picks an item)" — there is no discrete item-
 *   selection step; the closest analogue is onNextClicked() which advances
 *   currentIndex and emits the phase transition to 'question'. Also covered:
 *   onNextClicked() when there are no more questions → transitions to 'finished'.
 *
 *   "Submit interaction" — onAnswerSubmitted() calls newsApi.checkAnswer with
 *   the right args; covers correct/incorrect branching, XP gain, and the
 *   submitting-guard (idempotency).
 *
 * Strategy: stub all injected services and call methods directly on the
 * component instance. We do NOT render the full template — child components
 * (GameQuestionComponent, QuestionChromeComponent, NgOptimizedImage) require
 * heavy providers and are out of scope for these unit tests.
 *
 * Test runner: Vitest (globals: true).
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of, throwError } from 'rxjs';
import { By } from '@angular/platform-browser';
import { GameQuestionComponent } from '../../shared/game-question/game-question';

import { NewsModeComponent } from './news-mode';
import { NewsApiService, NewsQuestion, NewsMetadata, NewsAnswerResponse } from '../../core/news-api.service';
import { AuthService } from '../../core/auth.service';
import { ProfileStore } from '../../core/profile-store.service';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const MOCK_METADATA: NewsMetadata = {
  round_id: 'round-1',
  questions_total: 3,
  questions_remaining: 3,
  expires_at: null,
  round_created_at: null,
  streak: 0,
  max_streak: 0,
};

const MOCK_QUESTIONS: NewsQuestion[] = [
  { id: 'q1', question_text: 'Who scored?', fifty_fifty_hint: null, wrong_choices: null, source_url: null },
  { id: 'q2', question_text: 'What club?', fifty_fifty_hint: null, wrong_choices: null, source_url: null },
  { id: 'q3', question_text: 'Which year?', fifty_fifty_hint: null, wrong_choices: null, source_url: null },
];

const CORRECT_ANSWER_RESPONSE: NewsAnswerResponse = {
  correct: true,
  correct_answer: 'Mbappe',
  explanation: 'He scored in the 90th minute.',
  xp: undefined,
};

const WRONG_ANSWER_RESPONSE: NewsAnswerResponse = {
  correct: false,
  correct_answer: 'Mbappe',
  explanation: 'He scored in the 90th minute.',
};

// ---------------------------------------------------------------------------
// Mock factories
// ---------------------------------------------------------------------------

function makeNewsApiMock(
  metadataOverride?: Partial<NewsMetadata>,
  questions: NewsQuestion[] = MOCK_QUESTIONS,
  answerResponse: NewsAnswerResponse = CORRECT_ANSWER_RESPONSE,
) {
  return {
    getMetadata: vi.fn().mockReturnValue(of({ ...MOCK_METADATA, ...metadataOverride })),
    getQuestions: vi.fn().mockReturnValue(of(questions)),
    checkAnswer: vi.fn().mockReturnValue(of(answerResponse)),
  };
}

function makeAuthMock(loggedIn = true) {
  return {
    sessionReady: Promise.resolve(),
    isLoggedIn: signal(loggedIn),
    accessToken: signal<string | null>(null),
    user: signal(null),
  };
}

function makeRouterMock() {
  return { navigate: vi.fn().mockResolvedValue(true) };
}

function makeProfileStoreMock() {
  return {
    loadProfile: vi.fn().mockResolvedValue(undefined),
    profile: signal(null),
    loading: signal(false),
    error: signal(false),
  };
}

// ---------------------------------------------------------------------------
// Build helper
// ---------------------------------------------------------------------------

function buildComponent(
  newsApiMock: ReturnType<typeof makeNewsApiMock>,
  authMock = makeAuthMock(),
  routerMock = makeRouterMock(),
  profileStoreMock = makeProfileStoreMock(),
) {
  TestBed.configureTestingModule({
    imports: [NewsModeComponent],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: NewsApiService, useValue: newsApiMock },
      { provide: AuthService, useValue: authMock },
      { provide: Router, useValue: routerMock },
      { provide: ProfileStore, useValue: profileStoreMock },
    ],
  });

  const fixture = TestBed.createComponent(NewsModeComponent);
  const component = fixture.componentInstance;
  return { fixture, component, routerMock, newsApiMock, profileStoreMock };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('NewsModeComponent', () => {
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  // ── Rendering: questions loaded from service ─────────────────────────────

  describe('loadRound — rendering news items', () => {
    it('starts in loading phase before loadRound settles', () => {
      const { component } = buildComponent(makeNewsApiMock());
      // Phase is set synchronously to 'loading' before ngOnInit fires
      expect(component.phase()).toBe('loading');
    });

    it('populates questions() with items returned by getQuestions()', async () => {
      const { component } = buildComponent(makeNewsApiMock());

      component.ngOnInit();
      await vi.waitFor(() => expect(component.questions().length).toBe(3));

      expect(component.questions()[0].id).toBe('q1');
      expect(component.questions()[1].id).toBe('q2');
    });

    it('transitions phase to "question" when questions are available', async () => {
      const { component } = buildComponent(makeNewsApiMock());

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));
    });

    it('sets phase to "empty" when metadata returns no round_id', async () => {
      const mock = makeNewsApiMock({ round_id: null, questions_total: 0, questions_remaining: 0 });
      const { component } = buildComponent(mock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('empty'));
    });

    it('sets phase to "finished" when questions_remaining is 0 but total > 0', async () => {
      const mock = makeNewsApiMock({ questions_total: 3, questions_remaining: 0 });
      const { component } = buildComponent(mock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('finished'));
    });

    it('sets phase to "empty" when user is not logged in', async () => {
      const mock = makeNewsApiMock();
      const authMock = makeAuthMock(false);  // not logged in
      const { component } = buildComponent(mock, authMock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('empty'));
    });

    it('sets phase to "finished" when getQuestions returns an empty array', async () => {
      const mock = makeNewsApiMock({}, []);
      const { component } = buildComponent(mock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('finished'));
    });

    it('sets phase to "empty" when getMetadata throws', async () => {
      const mock = {
        getMetadata: vi.fn().mockReturnValue(throwError(() => new Error('network'))),
        getQuestions: vi.fn(),
        checkAnswer: vi.fn(),
      };
      const { component } = buildComponent(mock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('empty'));
    });

    it('populates round metadata signals (streak, maxStreak, questionsTotal)', async () => {
      const mock = makeNewsApiMock({ streak: 5, max_streak: 10, questions_total: 3 });
      const { component } = buildComponent(mock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      expect(component.streak()).toBe(5);
      expect(component.maxStreak()).toBe(10);
      expect(component.questionsTotal()).toBe(3);
    });
  });

  // ── Selection: onNextClicked (advance / finish) ──────────────────────────

  describe('onNextClicked — selection / navigation between items', () => {
    it('advances currentIndex when there are more questions', async () => {
      const { component } = buildComponent(makeNewsApiMock());

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      // Simulate we've seen the result for q1
      component.phase.set('result');
      component.onNextClicked();

      expect(component.currentIndex()).toBe(1);
      expect(component.phase()).toBe('question');
    });

    it('clears lastResult and userAnswer when moving to next question', async () => {
      const { component } = buildComponent(makeNewsApiMock());

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      // Prime some state to verify it is cleared
      component.lastResult.set({ correct: true, correct_answer: 'Mbappe', explanation: 'Yes' });
      component.userAnswer.set('mbappe');
      component.phase.set('result');

      component.onNextClicked();

      expect(component.lastResult()).toBeNull();
      expect(component.userAnswer()).toBe('');
    });

    it('transitions to "finished" when there are no more questions', async () => {
      const { component } = buildComponent(makeNewsApiMock({}, [MOCK_QUESTIONS[0]]));

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      component.phase.set('result');
      component.onNextClicked();

      expect(component.phase()).toBe('finished');
      // currentIndex should NOT have advanced past the last question
      expect(component.currentIndex()).toBe(0);
    });

    it('currentQuestion() reflects the updated index after advancing', async () => {
      const { component } = buildComponent(makeNewsApiMock());

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      component.phase.set('result');
      component.onNextClicked();

      expect(component.currentQuestion()?.id).toBe('q2');
    });
  });

  // ── Submit: onAnswerSubmitted ────────────────────────────────────────────

  describe('onAnswerSubmitted — submit interaction', () => {
    it('calls newsApi.checkAnswer with the current question id and trimmed answer', async () => {
      const mock = makeNewsApiMock();
      const { component } = buildComponent(mock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      await component.onAnswerSubmitted('  Mbappe  ');

      expect(mock.checkAnswer).toHaveBeenCalledWith('q1', 'Mbappe');
    });

    it('transitions phase to "result" after successful submission', async () => {
      const { component } = buildComponent(makeNewsApiMock());

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      await component.onAnswerSubmitted('Mbappe');

      expect(component.phase()).toBe('result');
    });

    it('stores the answer response in lastResult', async () => {
      const { component } = buildComponent(makeNewsApiMock());

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      await component.onAnswerSubmitted('Mbappe');

      expect(component.lastResult()?.correct).toBe(true);
      expect(component.lastResult()?.correct_answer).toBe('Mbappe');
    });

    it('increments correctCount on a correct answer', async () => {
      const { component } = buildComponent(makeNewsApiMock());

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      expect(component.correctCount()).toBe(0);
      await component.onAnswerSubmitted('Mbappe');
      expect(component.correctCount()).toBe(1);
    });

    it('does NOT increment correctCount on a wrong answer', async () => {
      const mock = makeNewsApiMock({}, MOCK_QUESTIONS, WRONG_ANSWER_RESPONSE);
      const { component } = buildComponent(mock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      await component.onAnswerSubmitted('Nobody');

      expect(component.correctCount()).toBe(0);
    });

    it('is idempotent — a second concurrent call is ignored while submitting is true', async () => {
      let resolveCheck!: (v: NewsAnswerResponse) => void;
      const mock = {
        getMetadata: vi.fn().mockReturnValue(of(MOCK_METADATA)),
        getQuestions: vi.fn().mockReturnValue(of(MOCK_QUESTIONS)),
        checkAnswer: vi.fn().mockReturnValue(
          new Promise<NewsAnswerResponse>((res) => { resolveCheck = res; })
        ),
      };

      // checkAnswer must return an Observable — wrap the promise
      const { from } = await import('rxjs');
      mock.checkAnswer.mockReturnValue(from(new Promise<NewsAnswerResponse>((res) => { resolveCheck = res; })));

      const { component } = buildComponent(mock);
      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      // Start first submission (in-flight)
      const first = component.onAnswerSubmitted('Mbappe');
      expect(component.submitting()).toBe(true);

      // Second call should be a no-op
      await component.onAnswerSubmitted('Mbappe');
      expect(mock.checkAnswer).toHaveBeenCalledTimes(1);

      // Resolve the first
      resolveCheck(CORRECT_ANSWER_RESPONSE);
      await first;
      expect(component.submitting()).toBe(false);
    });

    it('does not submit when answer is empty/whitespace', async () => {
      const mock = makeNewsApiMock();
      const { component } = buildComponent(mock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      // Reset call count after getQuestions (which isn't checkAnswer)
      mock.checkAnswer.mockClear();

      await component.onAnswerSubmitted('   ');

      expect(mock.checkAnswer).not.toHaveBeenCalled();
    });

    it('still transitions to "result" when checkAnswer throws (fallback error result)', async () => {
      const mock = {
        getMetadata: vi.fn().mockReturnValue(of(MOCK_METADATA)),
        getQuestions: vi.fn().mockReturnValue(of(MOCK_QUESTIONS)),
        checkAnswer: vi.fn().mockReturnValue(throwError(() => new Error('server error'))),
      };
      const { component } = buildComponent(mock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      await component.onAnswerSubmitted('SomeAnswer');

      expect(component.phase()).toBe('result');
      expect(component.lastResult()?.correct).toBe(false);
      expect(component.lastResult()?.correct_answer).toBe('...');
    });

    it('resets submitting to false after an error (finally block)', async () => {
      const mock = {
        getMetadata: vi.fn().mockReturnValue(of(MOCK_METADATA)),
        getQuestions: vi.fn().mockReturnValue(of(MOCK_QUESTIONS)),
        checkAnswer: vi.fn().mockReturnValue(throwError(() => new Error('server error'))),
      };
      const { component } = buildComponent(mock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      await component.onAnswerSubmitted('SomeAnswer');

      expect(component.submitting()).toBe(false);
    });

    it('calls profileStore.loadProfile when XP is gained', async () => {
      const answerWithXp: NewsAnswerResponse = {
        ...CORRECT_ANSWER_RESPONSE,
        xp: { xp_gained: 50, total_xp: 150, level: 2, leveled_up: false },
      };
      const mock = makeNewsApiMock({}, MOCK_QUESTIONS, answerWithXp);
      const profileMock = makeProfileStoreMock();
      const { component } = buildComponent(mock, makeAuthMock(), makeRouterMock(), profileMock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      await component.onAnswerSubmitted('Mbappe');

      expect(profileMock.loadProfile).toHaveBeenCalled();
    });

    it('does NOT call profileStore.loadProfile when xp_gained is 0', async () => {
      const answerZeroXp: NewsAnswerResponse = {
        ...CORRECT_ANSWER_RESPONSE,
        xp: { xp_gained: 0, total_xp: 100, level: 1, leveled_up: false },
      };
      const mock = makeNewsApiMock({}, MOCK_QUESTIONS, answerZeroXp);
      const profileMock = makeProfileStoreMock();
      const { component } = buildComponent(mock, makeAuthMock(), makeRouterMock(), profileMock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      await component.onAnswerSubmitted('Mbappe');

      expect(profileMock.loadProfile).not.toHaveBeenCalled();
    });
  });

  // ── Multiple choice vs free text ─────────────────────────────────────────

  describe('multiple-choice questions', () => {
    const MC_QUESTION: NewsQuestion = {
      id: 'q1',
      question_text: 'Who scored?',
      fifty_fifty_hint: null,
      wrong_choices: null,
      source_url: null,
      options: ['Kane', 'Mbappe', 'Haaland', 'Salah'],
    };

    async function render(questions: NewsQuestion[]) {
      const mock = makeNewsApiMock({}, questions);
      const { fixture, component } = buildComponent(mock);
      fixture.detectChanges();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));
      fixture.detectChanges();
      const gameQuestion = fixture.debugElement.query(By.directive(GameQuestionComponent))
        .componentInstance as GameQuestionComponent;
      return { mock, component, gameQuestion };
    }

    it('passes options to the shared question and submits a tapped option', async () => {
      const { mock, component, gameQuestion } = await render([MC_QUESTION]);

      expect(component.questionData()?.options).toEqual(MC_QUESTION.options);
      gameQuestion.optionSelected.emit('Mbappe');

      await vi.waitFor(() => expect(mock.checkAnswer).toHaveBeenCalledWith('q1', 'Mbappe'));
      await vi.waitFor(() => expect(component.phase()).toBe('result'));
    });

    it('keeps the typed path for a question without options', async () => {
      const { mock, component, gameQuestion } = await render([MOCK_QUESTIONS[0]]);

      expect(component.questionData()?.options).toBeUndefined();
      gameQuestion.answerSubmitted.emit(' Mbappe ');

      await vi.waitFor(() => expect(mock.checkAnswer).toHaveBeenCalledWith('q1', 'Mbappe'));
    });
  });

  // ── goHome / ngOnDestroy ─────────────────────────────────────────────────

  describe('goHome', () => {
    it('navigates to / without any API calls', async () => {
      const mock = makeNewsApiMock();
      const routerMock = makeRouterMock();
      const { component } = buildComponent(mock, makeAuthMock(), routerMock);

      component.ngOnInit();
      await vi.waitFor(() => expect(component.phase()).toBe('question'));

      mock.checkAnswer.mockClear();
      component.goHome();

      expect(routerMock.navigate).toHaveBeenCalledWith(['/']);
      expect(mock.checkAnswer).not.toHaveBeenCalled();
    });
  });

  describe('ngOnDestroy', () => {
    it('clears countdownInterval if set', async () => {
      // Use a fake expires_at far in the future to trigger the countdown
      const future = new Date(Date.now() + 3_600_000).toISOString();
      const mock = makeNewsApiMock({ expires_at: future });
      vi.useFakeTimers();

      const { component } = buildComponent(mock);
      component.ngOnInit();
      // Flush the microtask queue so sessionReady + firstValueFrom resolve
      await Promise.resolve();
      await Promise.resolve();

      const clearSpy = vi.spyOn(globalThis, 'clearInterval');
      component.ngOnDestroy();
      expect(clearSpy).toHaveBeenCalled();
      clearSpy.mockRestore();
    });

    it('does not throw when no timers are active', () => {
      const { component } = buildComponent(makeNewsApiMock());
      expect(() => component.ngOnDestroy()).not.toThrow();
    });
  });
});
