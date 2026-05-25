/**
 * OnboardingComponent — unit specs.
 *
 * Covered:
 *   1. Initial state — phase='lobby', categoryChips, questionCountLabel
 *   2. startOnboarding() with questions prefetched → phase='playing'
 *   3. startOnboarding() before questions land → phase='loading', then 'playing'
 *   4. startOnboarding() on load failure → router.navigate(['/'])
 *   5. selectChoice(correct) → score+1, streak+1, revealing=true
 *   6. selectChoice(wrong) → streak=0, score unchanged, revealing=true
 *   7. selectChoice() no-op when already revealing
 *   8. advanceQuestion() advances currentIndex, clears revealing
 *   9. advanceQuestion() at last index → phase='finished', sets localStorage onboarding_done
 *  10. skip() navigates to '/'
 *  11. goToNext() high score → routes to /solo with authContext state
 *  12. goToNext() low score → routes to /daily (no extra state arg)
 *  13. nextRoute() computed: ratio ≥ 0.6 → '/solo', else '/daily'
 *  14. revealResultData() reflects correct/incorrect selection
 *  15. questionCountLabel computed
 *
 * Strategy: prefetchQuestions() uses firstValueFrom() which resolves as a
 * Promise microtask. We trigger ngOnInit via fixture.detectChanges() then
 * await fixture.whenStable() to drain all pending microtasks before asserting.
 */

import { vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Observable, EMPTY, of, Subject } from 'rxjs';

import { OnboardingComponent } from './onboarding';
import { OnboardingApiService, type OnboardingQuestion } from '../../core/onboarding-api.service';
import { AnalyticsService } from '../../core/analytics.service';
import { FeedbackService } from '../../core/feedback.service';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeQuestion(partial: Partial<OnboardingQuestion> = {}): OnboardingQuestion {
  return {
    category: 'HISTORY',
    prompt: 'Which team won the 2006 World Cup?',
    choices: ['Italy', 'France', 'Germany', 'Brazil'],
    correct_answer: 'Italy',
    explanation: 'Italy beat France on penalties.',
    ...partial,
  };
}

const QUESTIONS: OnboardingQuestion[] = [
  makeQuestion({ prompt: 'Q1', correct_answer: 'Italy',   choices: ['Italy', 'France', 'Germany', 'Brazil'] }),
  makeQuestion({ category: 'GEOGRAPHY', prompt: 'Q2', correct_answer: 'Spain',   choices: ['Spain', 'England', 'Argentina', 'Portugal'] }),
  makeQuestion({ category: 'LOGO_QUIZ', prompt: 'Q3', correct_answer: 'Arsenal', choices: ['Arsenal', 'Chelsea', 'Liverpool', 'Spurs'], image_url: '/logos/arsenal.png' }),
  makeQuestion({ category: 'PLAYER_ID', prompt: 'Q4', correct_answer: 'Messi',   choices: ['Messi', 'Ronaldo', 'Neymar', 'Mbappe'] }),
  makeQuestion({ category: 'HIGHER_OR_LOWER', prompt: 'Q5', correct_answer: 'Higher', choices: ['Higher', 'Lower'] }),
];

// ---------------------------------------------------------------------------
// Setup helper
// ---------------------------------------------------------------------------

type QuestionsMode = OnboardingQuestion[] | 'loading' | 'error';

function setup(questionsMode: QuestionsMode = QUESTIONS) {
  const routerStub   = { navigate: vi.fn() };
  const analyticsStub = { track: vi.fn() };
  const feedbackStub  = { tapSuccess: vi.fn(), tapError: vi.fn(), tapMedium: vi.fn() };

  let apiSubject: Subject<{ questions: OnboardingQuestion[] }> | null = null;
  let apiStub: { getQuestions: ReturnType<typeof vi.fn> };

  if (questionsMode === 'loading') {
    apiSubject = new Subject();
    apiStub    = { getQuestions: vi.fn().mockReturnValue(apiSubject.asObservable()) };
  } else if (questionsMode === 'error') {
    // Return an observable that emits an empty questions array (not an RxJS
    // error). This triggers the component's "empty_response" load-failure
    // branch without any zone.js unhandled-error noise.
    apiStub = { getQuestions: vi.fn().mockReturnValue(of({ questions: [] })) };
  } else {
    apiStub = { getQuestions: vi.fn().mockReturnValue(of({ questions: questionsMode })) };
  }

  TestBed.configureTestingModule({
    imports: [OnboardingComponent],
    providers: [
      { provide: Router,               useValue: routerStub },
      { provide: OnboardingApiService, useValue: apiStub },
      { provide: AnalyticsService,     useValue: analyticsStub },
      { provide: FeedbackService,      useValue: feedbackStub },
    ],
  });

  const fixture   = TestBed.createComponent(OnboardingComponent);
  const component = fixture.componentInstance;

  return { fixture, component, routerStub, apiStub, analyticsStub, feedbackStub, apiSubject };
}

/** Trigger ngOnInit and wait for the firstValueFrom() Promise to settle. */
async function init(fixture: ReturnType<typeof TestBed.createComponent<OnboardingComponent>>) {
  fixture.detectChanges();            // triggers ngOnInit → kicks off prefetchQuestions()
  await fixture.whenStable();         // drains promise microtasks (firstValueFrom resolves)
  fixture.detectChanges();            // flush any pending signal / CD updates
}

// ---------------------------------------------------------------------------
// Helpers for multi-step quiz flows
// ---------------------------------------------------------------------------

function selectAndAdvance(
  component: OnboardingComponent,
  fixture: ReturnType<typeof TestBed.createComponent<OnboardingComponent>>,
  answer: string,
) {
  component.selectChoice(answer);
  fixture.detectChanges();
  component.advanceQuestion();
  fixture.detectChanges();
}

function scoreQuiz(
  component: OnboardingComponent,
  fixture: ReturnType<typeof TestBed.createComponent<OnboardingComponent>>,
  correctCount: number,
) {
  for (let i = 0; i < QUESTIONS.length; i++) {
    const answer = i < correctCount ? QUESTIONS[i].correct_answer : 'WrongAnswer';
    selectAndAdvance(component, fixture, answer);
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('OnboardingComponent', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── 1. Initial state ──────────────────────────────────────────────────────

  describe('initial state', () => {
    it('starts in lobby phase', async () => {
      const { component, fixture } = setup();
      await init(fixture);
      expect(component.phase()).toBe('lobby');
    });

    it('categoryChips has 5 entries (fallback while questions still loading)', () => {
      // Do NOT call init() — we want the pre-fetch state
      const { component, fixture } = setup('loading');
      fixture.detectChanges(); // ngOnInit runs but subject has not emitted
      expect(component.categoryChips().length).toBe(5);
    });

    it('questionCountLabel returns "Five" for fallback order', () => {
      const { component, fixture } = setup('loading');
      fixture.detectChanges();
      expect(component.questionCountLabel()).toBe('Five');
    });
  });

  // ── 2. startOnboarding() with questions prefetched ─────────────────────

  describe('startOnboarding() — questions already prefetched', () => {
    it('transitions to playing phase', async () => {
      const { component, fixture } = setup();
      await init(fixture);
      component.startOnboarding();
      fixture.detectChanges();
      expect(component.phase()).toBe('playing');
    });

    it('sets currentIndex to 0', async () => {
      const { component, fixture } = setup();
      await init(fixture);
      component.startOnboarding();
      fixture.detectChanges();
      expect(component.currentIndex()).toBe(0);
    });

    it('exposes first question via currentQuestion()', async () => {
      const { component, fixture } = setup();
      await init(fixture);
      component.startOnboarding();
      fixture.detectChanges();
      expect(component.currentQuestion()).not.toBeNull();
      expect(component.currentQuestion()!.prompt).toBe('Q1');
    });

    it('tracks tutorial_begin analytics', async () => {
      const { component, fixture, analyticsStub } = setup();
      await init(fixture);
      component.startOnboarding();
      expect(analyticsStub.track).toHaveBeenCalledWith('tutorial_begin');
    });
  });

  // ── 3. startOnboarding() before questions land ─────────────────────────

  describe('startOnboarding() — questions still loading', () => {
    it('transitions to loading phase immediately', () => {
      const { component, fixture } = setup('loading');
      fixture.detectChanges(); // ngOnInit, subject hasn't emitted
      component.startOnboarding();
      fixture.detectChanges();
      expect(component.phase()).toBe('loading');
    });

    it('transitions to playing when questions arrive after loading', async () => {
      const { component, fixture, apiSubject } = setup('loading');
      fixture.detectChanges();
      component.startOnboarding();
      fixture.detectChanges();
      expect(component.phase()).toBe('loading');

      apiSubject!.next({ questions: QUESTIONS });
      apiSubject!.complete();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(component.phase()).toBe('playing');
    });
  });

  // ── 4. Load failure ────────────────────────────────────────────────────

  describe('startOnboarding() — load failure', () => {
    it('navigates to "/" on load failure', async () => {
      const { component, fixture, routerStub } = setup('error');
      await init(fixture); // prefetch fails immediately
      component.startOnboarding();
      expect(routerStub.navigate).toHaveBeenCalledWith(['/']);
    });
  });

  // ── 5. selectChoice() — correct answer ───────────────────────────────

  describe('selectChoice() — correct answer', () => {
    async function ready() {
      const ctx = setup();
      await init(ctx.fixture);
      ctx.component.startOnboarding();
      ctx.fixture.detectChanges();
      return ctx;
    }

    it('sets revealing=true', async () => {
      const { component, fixture } = await ready();
      component.selectChoice('Italy');
      fixture.detectChanges();
      expect(component.revealing()).toBe(true);
    });

    it('increments score by 1', async () => {
      const { component, fixture } = await ready();
      component.selectChoice('Italy');
      fixture.detectChanges();
      expect(component.score()).toBe(1);
    });

    it('increments streak', async () => {
      const { component, fixture } = await ready();
      component.selectChoice('Italy');
      fixture.detectChanges();
      expect(component.streak()).toBe(1);
    });

    it('revealResultData().correct is true', async () => {
      const { component, fixture } = await ready();
      component.selectChoice('Italy');
      fixture.detectChanges();
      expect(component.revealResultData()!.correct).toBe(true);
    });

    it('calls feedbackService.tapSuccess()', async () => {
      const { component, feedbackStub, fixture } = await ready();
      component.selectChoice('Italy');
      fixture.detectChanges();
      expect(feedbackStub.tapSuccess).toHaveBeenCalledOnce();
    });
  });

  // ── 6. selectChoice() — wrong answer ──────────────────────────────────

  describe('selectChoice() — wrong answer', () => {
    async function ready() {
      const ctx = setup();
      await init(ctx.fixture);
      ctx.component.startOnboarding();
      ctx.fixture.detectChanges();
      return ctx;
    }

    it('does not increment score', async () => {
      const { component, fixture } = await ready();
      component.selectChoice('France');
      fixture.detectChanges();
      expect(component.score()).toBe(0);
    });

    it('resets streak to 0 after a correct then wrong answer', async () => {
      const { component, fixture } = await ready();
      component.selectChoice('Italy'); // correct → streak=1
      fixture.detectChanges();
      expect(component.streak()).toBe(1);

      component.advanceQuestion(); fixture.detectChanges(); // Q2
      component.selectChoice('England'); // wrong on Q2
      fixture.detectChanges();
      expect(component.streak()).toBe(0);
    });

    it('revealResultData().correct is false', async () => {
      const { component, fixture } = await ready();
      component.selectChoice('Brazil');
      fixture.detectChanges();
      expect(component.revealResultData()!.correct).toBe(false);
    });

    it('calls feedbackService.tapError()', async () => {
      const { component, feedbackStub, fixture } = await ready();
      component.selectChoice('Brazil');
      fixture.detectChanges();
      expect(feedbackStub.tapError).toHaveBeenCalledOnce();
    });
  });

  // ── 7. selectChoice() no-op when already revealing ─────────────────────

  describe('selectChoice() — no-op guard', () => {
    it('does not change score when called a second time while revealing', async () => {
      const { component, fixture } = setup();
      await init(fixture);
      component.startOnboarding(); fixture.detectChanges();

      component.selectChoice('Italy'); fixture.detectChanges(); // correct → score=1
      expect(component.score()).toBe(1);

      component.selectChoice('France'); fixture.detectChanges(); // already revealing
      expect(component.score()).toBe(1); // unchanged
    });
  });

  // ── 8. advanceQuestion() — mid-quiz ───────────────────────────────────

  describe('advanceQuestion() — advancing to next question', () => {
    async function readyWithAnswer() {
      const ctx = setup();
      await init(ctx.fixture);
      ctx.component.startOnboarding();
      ctx.fixture.detectChanges();
      ctx.component.selectChoice('Italy');
      ctx.fixture.detectChanges();
      return ctx;
    }

    it('increments currentIndex', async () => {
      const { component, fixture } = await readyWithAnswer();
      component.advanceQuestion(); fixture.detectChanges();
      expect(component.currentIndex()).toBe(1);
    });

    it('clears revealing flag', async () => {
      const { component, fixture } = await readyWithAnswer();
      expect(component.revealing()).toBe(true);
      component.advanceQuestion(); fixture.detectChanges();
      expect(component.revealing()).toBe(false);
    });

    it('clears revealResultData', async () => {
      const { component, fixture } = await readyWithAnswer();
      component.advanceQuestion(); fixture.detectChanges();
      expect(component.revealResultData()).toBeNull();
    });

    it('is a no-op when not yet revealing', async () => {
      const { component, fixture } = setup();
      await init(fixture);
      component.startOnboarding(); fixture.detectChanges();
      const before = component.currentIndex();
      component.advanceQuestion(); fixture.detectChanges();
      expect(component.currentIndex()).toBe(before);
    });
  });

  // ── 9. advanceQuestion() at last index → finished ─────────────────────

  describe('advanceQuestion() — last question', () => {
    it('transitions to finished phase', async () => {
      const { component, fixture } = setup();
      await init(fixture);
      component.startOnboarding(); fixture.detectChanges();
      scoreQuiz(component, fixture, QUESTIONS.length); // all correct
      expect(component.phase()).toBe('finished');
    });

    it('sets localStorage onboarding_done=true', async () => {
      const { component, fixture } = setup();
      await init(fixture);
      component.startOnboarding(); fixture.detectChanges();
      scoreQuiz(component, fixture, QUESTIONS.length);
      expect(localStorage.getItem('onboarding_done')).toBe('true');
    });

    it('tracks tutorial_complete with method=finished', async () => {
      const { component, fixture, analyticsStub } = setup();
      await init(fixture);
      component.startOnboarding(); fixture.detectChanges();
      scoreQuiz(component, fixture, QUESTIONS.length);
      expect(analyticsStub.track).toHaveBeenCalledWith(
        'tutorial_complete',
        expect.objectContaining({ method: 'finished' }),
      );
    });
  });

  // ── 10. skip() ────────────────────────────────────────────────────────

  describe('skip()', () => {
    it('navigates to "/"', async () => {
      const { component, fixture, routerStub } = setup();
      await init(fixture);
      component.startOnboarding(); fixture.detectChanges();
      component.skip();
      // completeOnboarding() → router.navigate(['/'], undefined) when no state
      expect(routerStub.navigate).toHaveBeenCalledWith(['/'], undefined);
    });

    it('tracks tutorial_complete with method=skipped', async () => {
      const { component, fixture, analyticsStub } = setup();
      await init(fixture);
      component.startOnboarding(); fixture.detectChanges();
      component.skip();
      expect(analyticsStub.track).toHaveBeenCalledWith(
        'tutorial_complete',
        expect.objectContaining({ method: 'skipped' }),
      );
    });
  });

  // ── 11-12. goToNext() routing ─────────────────────────────────────────

  describe('goToNext() routing', () => {
    it('routes to /solo with authContext state when score ratio ≥ 0.6', async () => {
      const { component, fixture, routerStub } = setup();
      await init(fixture);
      component.startOnboarding(); fixture.detectChanges();
      scoreQuiz(component, fixture, 4); // 4/5 = 0.8 ≥ 0.6
      component.goToNext();
      expect(routerStub.navigate).toHaveBeenCalledWith(
        ['/solo'],
        expect.objectContaining({ state: expect.objectContaining({ authContext: expect.any(Object) }) }),
      );
    });

    it('routes to /daily with no extra state when score ratio < 0.6', async () => {
      const { component, fixture, routerStub } = setup();
      await init(fixture);
      component.startOnboarding(); fixture.detectChanges();
      scoreQuiz(component, fixture, 2); // 2/5 = 0.4 < 0.6
      component.goToNext();
      expect(routerStub.navigate).toHaveBeenCalledWith(['/daily'], undefined);
    });
  });

  // ── 13. nextRoute() computed ──────────────────────────────────────────

  describe('nextRoute() computed', () => {
    it('returns "/solo" when score ratio ≥ 0.6 (3/5 correct)', async () => {
      const { component, fixture } = setup();
      await init(fixture);
      component.startOnboarding(); fixture.detectChanges();
      scoreQuiz(component, fixture, 3); // 3/5 = 0.6 exactly
      expect(component.nextRoute()).toBe('/solo');
    });

    it('returns "/daily" when score ratio < 0.6 (2/5 correct)', async () => {
      const { component, fixture } = setup();
      await init(fixture);
      component.startOnboarding(); fixture.detectChanges();
      scoreQuiz(component, fixture, 2); // 2/5 = 0.4 < 0.6
      expect(component.nextRoute()).toBe('/daily');
    });
  });

  // ── 14. revealResultData() ────────────────────────────────────────────

  describe('revealResultData()', () => {
    async function readyPlaying() {
      const ctx = setup();
      await init(ctx.fixture);
      ctx.component.startOnboarding();
      ctx.fixture.detectChanges();
      return ctx;
    }

    it('includes the correct_answer from the question', async () => {
      const { component, fixture } = await readyPlaying();
      component.selectChoice('France'); // wrong answer on Q1
      fixture.detectChanges();
      expect(component.revealResultData()!.correct_answer).toBe('Italy');
    });

    it('includes the user_answer', async () => {
      const { component, fixture } = await readyPlaying();
      component.selectChoice('Germany');
      fixture.detectChanges();
      expect(component.revealResultData()!.user_answer).toBe('Germany');
    });

    it('is null before any answer is submitted', async () => {
      const { component } = await readyPlaying();
      expect(component.revealResultData()).toBeNull();
    });
  });

  // ── 15. questionCountLabel ────────────────────────────────────────────

  describe('questionCountLabel()', () => {
    it('returns "Five" for a 5-question pack', async () => {
      const { component, fixture } = setup();
      await init(fixture);
      component.startOnboarding(); fixture.detectChanges();
      expect(component.questionCountLabel()).toBe('Five');
    });
  });
});
