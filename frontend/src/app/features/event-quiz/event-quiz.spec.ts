/**
 * EventQuizComponent — engine unit specs (reusable temporary-event-quiz engine).
 *
 * Covers the config-driven run lifecycle: load → start (shuffle + slice) →
 * answer (score / reveal) → advance → finish (end-of-game ad pattern) → goHome.
 *
 * Test runner: Vitest (globals: true). Services are stubbed and the template is
 * blanked via TestBed.overrideComponent, so methods are driven directly on the
 * instance (the reused <so-question-chrome>/<app-game-question> children need no
 * providers here). The shipped UCL dataset is validated separately in
 * features/ucl-2026/ucl-2026.spec.ts.
 */

import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { of } from 'rxjs';
import { signal } from '@angular/core';

import { EventQuizComponent } from './event-quiz';
import type { EventQuizConfig, EventQuizQuestion } from './event-quiz.config';
import { AdService } from '../../core/ad.service';
import { AnalyticsService } from '../../core/analytics.service';
import { ShellUiService } from '../../core/shell-ui.service';

const CONFIG: EventQuizConfig = {
  id: 'test_event',
  modeLabel: 'TEST EVENT',
  title: 'Test Event',
  subtitle: 'A test event quiz',
  heroImage: '/test.webp',
  badge: 'TEST',
  questionsUrl: 'test-questions.json',
  perRun: 12,
  questionTime: 25,
};

const FIXTURE: EventQuizQuestion[] = [
  {
    id: 'evq-001',
    question_text: 'Which club won the test final?',
    options: ['Alpha', 'Bravo', 'Charlie', 'Delta'],
    correct_answer: 'Alpha',
    explanation: 'Alpha won.',
    difficulty: 'EASY',
  },
  {
    id: 'evq-002',
    question_text: 'Where was the test final played?',
    options: ['Athens', 'Berlin', 'Cairo', 'Dublin'],
    correct_answer: 'Athens',
    difficulty: 'MEDIUM',
  },
  {
    id: 'evq-003',
    question_text: 'Who did Alpha beat?',
    options: ['Bravo', 'Charlie', 'Delta', 'Echo'],
    correct_answer: 'Bravo',
    difficulty: 'HARD',
  },
];

function makeAdMock() {
  return {
    onGameStart: vi.fn(),
    onAnswerSubmitted: vi.fn().mockResolvedValue(false),
    onGameEnd: vi.fn().mockResolvedValue(false),
    showEndScreenBanner: vi.fn().mockResolvedValue(undefined),
    hideBanner: vi.fn().mockResolvedValue(undefined),
    markFirstSessionComplete: vi.fn(),
  };
}

function makeShellUiMock() {
  return { hideBottomNav: signal(false), showTopNavBar: signal(true) };
}

function build(questions: EventQuizQuestion[] = FIXTURE, config: EventQuizConfig = CONFIG) {
  const ad = makeAdMock();
  const analytics = { track: vi.fn() };
  const router = { navigate: vi.fn().mockResolvedValue(true) };
  const http = { get: vi.fn().mockReturnValue(of(questions)) };

  TestBed.configureTestingModule({
    imports: [EventQuizComponent],
    providers: [
      { provide: HttpClient, useValue: http },
      { provide: Router, useValue: router },
      { provide: AdService, useValue: ad },
      { provide: AnalyticsService, useValue: analytics },
      { provide: ShellUiService, useValue: makeShellUiMock() },
    ],
  });
  // Blank the template so the canonical chrome children don't render in a unit
  // test; detectChanges() still flushes the dataset-load effect.
  TestBed.overrideComponent(EventQuizComponent, { set: { template: '<div></div>' } });

  const fixture = TestBed.createComponent(EventQuizComponent);
  fixture.componentRef.setInput('config', config);
  fixture.detectChanges();
  return { fixture, component: fixture.componentInstance, ad, analytics, router };
}

/** The current question's correct answer (looked up from the fixture by text). */
function currentCorrect(component: EventQuizComponent): string {
  const text = component.questionData()!.question_text;
  return FIXTURE.find((q) => q.question_text === text)!.correct_answer;
}

function currentWrong(component: EventQuizComponent): string {
  const correct = currentCorrect(component);
  return component.questionData()!.options!.find((o) => o !== correct)!;
}

describe('EventQuizComponent — run flow', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('initialises with phase=intro', () => {
    const { component } = build();
    expect(component.phase()).toBe('intro');
  });

  it('loads the question pool from config.questionsUrl', async () => {
    const { component } = build();
    await vi.waitFor(() => expect(component.poolSize()).toBe(FIXTURE.length));
  });

  it('startRun() flips to question phase and selects a run', async () => {
    const { component, ad, analytics } = build();
    await vi.waitFor(() => expect(component.poolSize()).toBe(FIXTURE.length));

    component.startRun();

    expect(component.phase()).toBe('question');
    expect(component.totalInRun()).toBe(FIXTURE.length); // pool < perRun → all
    expect(component.questionNumber()).toBe(1);
    expect(component.score()).toBe(0);
    expect(ad.onGameStart).toHaveBeenCalled();
    expect(analytics.track).toHaveBeenCalledWith('game_mode_started', { mode: 'test_event' });
  });

  it('answerOption() with the correct answer scores and reveals', async () => {
    const { component, ad } = build();
    await vi.waitFor(() => expect(component.poolSize()).toBe(FIXTURE.length));
    component.startRun();

    component.answerOption(currentCorrect(component));

    expect(component.revealing()).toBe(true);
    expect(component.revealResult()!.correct).toBe(true);
    expect(component.score()).toBe(1);
    expect(component.answered()).toBe(1);
    expect(ad.onAnswerSubmitted).toHaveBeenCalled();
  });

  it('answerOption() with a wrong answer reveals without scoring', async () => {
    const { component } = build();
    await vi.waitFor(() => expect(component.poolSize()).toBe(FIXTURE.length));
    component.startRun();

    component.answerOption(currentWrong(component));

    expect(component.revealing()).toBe(true);
    expect(component.revealResult()!.correct).toBe(false);
    expect(component.score()).toBe(0);
    expect(component.answered()).toBe(1);
  });

  it('ignores a second answer while revealing', async () => {
    const { component } = build();
    await vi.waitFor(() => expect(component.poolSize()).toBe(FIXTURE.length));
    component.startRun();

    component.answerOption(currentCorrect(component));
    component.answerOption(currentWrong(component)); // should be ignored

    expect(component.score()).toBe(1);
    expect(component.answered()).toBe(1);
  });

  it('next() advances through the run and then finishes', async () => {
    const { component, ad, analytics } = build();
    await vi.waitFor(() => expect(component.poolSize()).toBe(FIXTURE.length));
    component.startRun();

    for (let i = 0; i < FIXTURE.length; i++) {
      component.answerOption(currentCorrect(component));
      component.next();
    }

    expect(component.phase()).toBe('finished');
    expect(component.score()).toBe(FIXTURE.length);
    expect(component.accuracy()).toBe(100);
    expect(ad.onGameEnd).toHaveBeenCalled();
    expect(analytics.track).toHaveBeenCalledWith(
      'session_ended',
      expect.objectContaining({ mode: 'test_event', correct: FIXTURE.length }),
    );
    // finish() is async (awaits onGameEnd before the end-screen banner).
    await vi.waitFor(() => expect(ad.showEndScreenBanner).toHaveBeenCalled());
    expect(ad.markFirstSessionComplete).toHaveBeenCalled();
  });

  it('shuffles option order so the correct answer is not always first', async () => {
    const { component } = build();
    await vi.waitFor(() => expect(component.poolSize()).toBe(FIXTURE.length));

    // Datasets list the correct answer first; the per-run option shuffle must
    // scatter it. Sample across several runs — P(all index 0) is (1/4)^24.
    const indices: number[] = [];
    for (let run = 0; run < 8; run++) {
      component.startRun();
      for (let i = 0; i < component.totalInRun(); i++) {
        const correct = currentCorrect(component);
        indices.push(component.questionData()!.options!.indexOf(correct));
        component.answerOption(correct);
        component.next();
      }
    }
    expect(indices.every((idx) => idx >= 0)).toBe(true); // answer always present
    expect(indices.some((idx) => idx !== 0)).toBe(true); // not always first
  });

  it('goHome() navigates to root and hides the banner', () => {
    const { component, router, ad } = build();

    component.goHome();

    expect(router.navigate).toHaveBeenCalledWith(['/']);
    expect(ad.hideBanner).toHaveBeenCalled();
  });
});
