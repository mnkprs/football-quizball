import {
  Component,
  ChangeDetectionStrategy,
  OnDestroy,
  inject,
  input,
  signal,
  computed,
  effect,
} from '@angular/core';
import { Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { GameQuestionComponent } from '../../shared/game-question/game-question';
import type { QuestionData, RevealResult } from '../../shared/game-question/game-question';
import { ScreenComponent } from '../../shared/screen/screen';
import { LobbyHeaderComponent } from '../../shared/lobby-header/lobby-header';
import { PrimaryBtnComponent } from '../../shared/primary-btn/primary-btn';
import { QuestionChromeComponent, CorrectCellComponent, StatCellComponent, type Difficulty } from '../../shared/question-chrome';
import { AdService } from '../../core/ad.service';
import { AnalyticsService } from '../../core/analytics.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { createGameTimer } from '../../core/game-timer';
import type { EventQuizConfig, EventQuizQuestion } from './event-quiz.config';

/**
 * REUSABLE TEMPORARY-EVENT-QUIZ ENGINE.
 *
 * Drives a self-contained, unranked trivia run from an EventQuizConfig + a
 * static questions JSON (public/<event>-questions.json). It plays 100%
 * client-side and deliberately does NOT touch the shared question_pool / draw
 * RPCs / duel layer, so there's zero shared-state risk and the `used`-cursor
 * recycling dead-end can't apply.
 *
 * The in-game question screen reuses the canonical <so-question-chrome> +
 * <app-game-question hostsChrome> exactly like solo/ranked, so the timer,
 * meta-strip, difficulty pill, particle burst and reveal all match the rest of
 * the app for free. A `category:'CLASSIC'` question WITH options dispatches to
 * <so-body-mc> (multiple choice) via game-question's @default branch.
 *
 * This engine is permanent shared infrastructure. Individual events are the
 * removable part — each is a thin wrapper component + config + dataset + route +
 * home card (see features/ucl-2026/ for the reference event).
 */
@Component({
  selector: 'app-event-quiz',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    GameQuestionComponent,
    ScreenComponent,
    LobbyHeaderComponent,
    PrimaryBtnComponent,
    QuestionChromeComponent,
    CorrectCellComponent,
    StatCellComponent,
  ],
  host: { class: 'event-quiz-host' },
  templateUrl: './event-quiz.html',
  styleUrl: './event-quiz.css',
})
export class EventQuizComponent implements OnDestroy {
  /** Per-event configuration, supplied by the thin per-event wrapper. */
  config = input.required<EventQuizConfig>();

  private router = inject(Router);
  private http = inject(HttpClient);
  private adService = inject(AdService);
  private analytics = inject(AnalyticsService);
  private shellUi = inject(ShellUiService);

  phase = signal<'intro' | 'question' | 'finished'>('intro');
  loading = signal(false);
  loadError = signal<string | null>(null);

  /** Full curated pool, loaded once per dataset URL. */
  private allQuestions = signal<EventQuizQuestion[]>([]);
  poolSize = computed(() => this.allQuestions().length);
  runLength = computed(() => Math.min(this.config().perRun, this.poolSize()));

  /** Shuffled slice selected for the current run. */
  private runQuestions = signal<EventQuizQuestion[]>([]);
  private index = signal(0);

  questionNumber = computed(() => Math.min(this.index() + 1, this.runQuestions().length));
  totalInRun = computed(() => this.runQuestions().length);
  score = signal(0);
  answered = signal(0);

  revealing = signal(false);
  revealResult = signal<RevealResult | null>(null);

  private timer = createGameTimer();
  /** Seconds remaining — fed to <so-question-chrome> exactly like solo. */
  timeLeft = this.timer.timeLeft;

  private currentQuestion = computed<EventQuizQuestion | null>(() => {
    const run = this.runQuestions();
    const i = this.index();
    return i >= 0 && i < run.length ? run[i] : null;
  });

  /** body-mc payload — category CLASSIC + options dispatches to multiple choice. */
  questionData = computed<QuestionData | null>(() => {
    const q = this.currentQuestion();
    if (!q) return null;
    return {
      question_id: q.id,
      category: 'CLASSIC',
      difficulty: q.difficulty,
      question_text: q.question_text,
      options: q.options,
    };
  });

  chromeDifficulty = computed<Difficulty | null>(() => this.currentQuestion()?.difficulty ?? null);

  accuracy = computed(() => {
    const a = this.answered();
    return a === 0 ? 0 : Math.round((this.score() / a) * 100);
  });

  /** Guards against reloading the same dataset when CD re-runs the load effect. */
  private loadedUrl: string | null = null;

  constructor() {
    // Lobby keeps the app nav; an active run hides it like solo/logo-quiz.
    effect(() => {
      const inLobby = this.phase() === 'intro';
      this.shellUi.hideBottomNav.set(!inLobby);
      this.shellUi.showTopNavBar.set(inLobby);
    });
    // Load the dataset once the config (and thus its questionsUrl) is bound.
    effect(() => {
      const url = this.config().questionsUrl;
      if (url && url !== this.loadedUrl) {
        this.loadedUrl = url;
        void this.loadQuestions(url);
      }
    });
  }

  private async loadQuestions(url: string): Promise<void> {
    this.loading.set(true);
    this.loadError.set(null);
    try {
      const data = await firstValueFrom(this.http.get<EventQuizQuestion[]>(url));
      this.allQuestions.set(Array.isArray(data) ? data : []);
      if (this.allQuestions().length === 0) {
        this.loadError.set('No questions available yet.');
      }
    } catch {
      this.loadError.set('Could not load the quiz. Please try again.');
    } finally {
      this.loading.set(false);
    }
  }

  startRun(): void {
    const pool = this.allQuestions();
    if (pool.length === 0) {
      void this.loadQuestions(this.config().questionsUrl);
      return;
    }
    this.adService.onGameStart();
    void this.adService.hideBanner(); // tear down any prior end-screen banner
    this.runQuestions.set(this.pickRun(pool));
    this.index.set(0);
    this.score.set(0);
    this.answered.set(0);
    this.revealing.set(false);
    this.revealResult.set(null);
    this.analytics.track('game_mode_started', { mode: this.config().id });
    this.phase.set('question');
    this.startTimer();
  }

  /**
   * Shuffle the pool, take up to perRun, and shuffle each question's options.
   * Curated datasets tend to list the correct answer first, so without the
   * per-option shuffle the answer would always be "A".
   */
  private pickRun(pool: EventQuizQuestion[]): EventQuizQuestion[] {
    const perRun = this.config().perRun;
    return this.shuffle([...pool])
      .slice(0, Math.min(perRun, pool.length))
      .map((q) => ({ ...q, options: this.shuffle([...q.options]) }));
  }

  /** In-place Fisher-Yates shuffle; returns the same array for chaining. */
  private shuffle<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  private startTimer(): void {
    this.timer.start(this.config().questionTime, () => this.onTimeout());
  }

  /** An option was tapped in body-mc (bubbled by app-game-question's optionSelected). */
  answerOption(answer: string): void {
    if (this.revealing()) return;
    const q = this.currentQuestion();
    if (!q) return;
    this.timer.stop();
    this.reveal(q, answer, false);
    void this.adService.onAnswerSubmitted();
  }

  private onTimeout(): void {
    if (this.revealing()) return;
    const q = this.currentQuestion();
    if (!q) return;
    this.reveal(q, undefined, true);
  }

  private reveal(q: EventQuizQuestion, answer: string | undefined, timedOut: boolean): void {
    const correct = answer !== undefined && answer === q.correct_answer;
    this.answered.update((v) => v + 1);
    if (correct) this.score.update((v) => v + 1);
    this.revealResult.set({
      correct,
      correct_answer: q.correct_answer,
      user_answer: answer,
      explanation: q.explanation,
      timed_out: timedOut || undefined,
    });
    this.revealing.set(true);
  }

  next(): void {
    if (this.index() + 1 >= this.runQuestions().length) {
      void this.finish();
      return;
    }
    this.index.update((v) => v + 1);
    this.revealing.set(false);
    this.revealResult.set(null);
    this.startTimer();
  }

  private async finish(): Promise<void> {
    this.timer.stop();
    this.revealing.set(false);
    this.phase.set('finished');
    this.analytics.track('session_ended', {
      mode: this.config().id,
      total_questions: this.answered(),
      correct: this.score(),
      accuracy: this.accuracy(),
    });
    await this.adService.onGameEnd();
    // End-screen banner after the (gated) interstitial resolves; before
    // markFirstSessionComplete() so the first session stays fully ad-free.
    void this.adService.showEndScreenBanner();
    this.adService.markFirstSessionComplete();
  }

  playAgain(): void {
    void this.adService.hideBanner();
    this.startRun();
  }

  quitToIntro(): void {
    this.timer.stop();
    void this.adService.hideBanner();
    this.revealing.set(false);
    this.phase.set('intro');
  }

  goHome(): void {
    this.timer.stop();
    void this.adService.hideBanner();
    this.router.navigate(['/']);
  }

  ngOnDestroy(): void {
    this.timer.destroy();
    void this.adService.hideBanner();
    this.shellUi.hideBottomNav.set(false);
    this.shellUi.showTopNavBar.set(false);
  }
}
