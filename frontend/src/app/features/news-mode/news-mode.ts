import { Component, inject, signal, computed, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { NgOptimizedImage } from '@angular/common';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { LanguageService } from '../../core/language.service';
import { NewsApiService, NewsQuestion, NewsAnswerResponse } from '../../core/news-api.service';
import { ProfileStore } from '../../core/profile-store.service';
import {
  GameQuestionComponent,
  type QuestionData,
  type RevealResult,
} from '../../shared/game-question/game-question';
import { QuestionChromeComponent } from '../../shared/question-chrome';

type NewsPhase = 'loading' | 'empty' | 'question' | 'result' | 'finished';

@Component({
  selector: 'app-news-mode',
  standalone: true,
  imports: [NgOptimizedImage, GameQuestionComponent, QuestionChromeComponent],
  host: { class: 'news-mode-host' },
  templateUrl: './news-mode.html',
  styleUrl: './news-mode.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NewsModeComponent implements OnInit, OnDestroy {
  lang = inject(LanguageService);
  private router = inject(Router);
  private newsApi = inject(NewsApiService);
  private profileStore = inject(ProfileStore);
  auth = inject(AuthService);

  phase = signal<NewsPhase>('loading');
  questions = signal<NewsQuestion[]>([]);
  currentIndex = signal(0);
  userAnswer = signal('');
  submitting = signal(false);
  lastResult = signal<NewsAnswerResponse | null>(null);
  correctCount = signal(0);
  /** Most recent XP award; the UI flashes it for ~1.5s. null when nothing to show. */
  lastXpGain = signal<{ amount: number; streak?: number } | null>(null);
  private xpGainTimeout: ReturnType<typeof setTimeout> | null = null;

  // Round metadata
  roundId = signal<string | null>(null);
  expiresAt = signal<Date | null>(null);
  countdown = signal('');
  streak = signal(0);
  maxStreak = signal(0);
  questionsTotal = signal(0);

  private countdownInterval: ReturnType<typeof setInterval> | null = null;

  total = computed(() => this.questions().length);
  currentQuestion = computed(() => this.questions()[this.currentIndex()] ?? null);
  hasMore = computed(() => this.currentIndex() < this.total() - 1);
  accuracy = computed(() => {
    const answered = this.currentIndex() + (this.phase() === 'finished' ? 1 : 0);
    if (answered === 0) return 0;
    return Math.round((this.correctCount() / answered) * 100);
  });

  /** Adapt NewsQuestion → QuestionData for the shared <app-game-question>. */
  questionData = computed<QuestionData | null>(() => {
    const q = this.currentQuestion();
    if (!q) return null;
    return {
      id: q.id,
      question_id: q.id,
      category: 'CLASSIC',
      question_text: q.question_text,
      options: q.options ?? undefined,
      source_url: q.source_url ?? undefined,
    };
  });

  /** Adapt NewsAnswerResponse → RevealResult for the reveal phase. */
  revealResultData = computed<RevealResult | null>(() => {
    const r = this.lastResult();
    if (!r) return null;
    return {
      correct: r.correct,
      correct_answer: r.correct_answer,
      user_answer: this.userAnswer(),
      explanation: r.explanation,
    };
  });

  ngOnInit(): void {
    this.loadRound();
  }

  ngOnDestroy(): void {
    if (this.countdownInterval) {
      clearInterval(this.countdownInterval);
    }
    if (this.xpGainTimeout) {
      clearTimeout(this.xpGainTimeout);
    }
  }

  private async loadRound(): Promise<void> {
    try {
      // Wait for Supabase session restoration before fetching — `getQuestions`
      // requires a Bearer token and the component can mount before `accessToken`
      // populates on a cold page load.
      await this.auth.sessionReady;

      const metadata = await firstValueFrom(this.newsApi.getMetadata());
      this.roundId.set(metadata.round_id);
      this.streak.set(metadata.streak);
      this.maxStreak.set(metadata.max_streak);
      this.questionsTotal.set(metadata.questions_total);

      if (metadata.expires_at) {
        this.expiresAt.set(new Date(metadata.expires_at));
        this.startCountdown();
      }

      if (!metadata.round_id || metadata.questions_remaining === 0) {
        if (metadata.questions_total > 0 && metadata.questions_remaining === 0) {
          // User already completed today's round
          this.phase.set('finished');
        } else {
          // No active round
          this.phase.set('empty');
        }
        return;
      }

      // `getQuestions` is AuthGuard-protected on the backend. Anonymous
      // visitors land on the 'empty' phase, which now surfaces a disabled
      // "Sign Up/Log In to Play" CTA instead of opening the auth-sheet.
      if (!this.auth.isLoggedIn()) {
        this.phase.set('empty');
        return;
      }

      const qs = await firstValueFrom(this.newsApi.getQuestions());
      this.questions.set(qs ?? []);

      if (qs.length === 0) {
        this.phase.set('finished');
      } else {
        this.phase.set('question');
      }
    } catch {
      this.phase.set('empty');
    }
  }

  private startCountdown(): void {
    this.updateCountdown();
    this.countdownInterval = setInterval(() => this.updateCountdown(), 1000);
  }

  private updateCountdown(): void {
    const expires = this.expiresAt();
    if (!expires) {
      this.countdown.set('');
      return;
    }

    const diff = expires.getTime() - Date.now();
    if (diff <= 0) {
      this.countdown.set('New round soon...');
      if (this.countdownInterval) {
        clearInterval(this.countdownInterval);
        this.countdownInterval = null;
      }
      return;
    }

    const hours = Math.floor(diff / 3600000);
    const minutes = Math.floor((diff % 3600000) / 60000);
    if (hours > 0) {
      this.countdown.set(`${hours}h ${minutes}m`);
    } else {
      const seconds = Math.floor((diff % 60000) / 1000);
      this.countdown.set(`${minutes}m ${seconds}s`);
    }
  }

  /** Triggered by <so-body-classic>'s submit or a <so-body-mc> option tap, through <app-game-question>. */
  async onAnswerSubmitted(answer: string): Promise<void> {
    if (!answer.trim() || this.submitting()) return;
    const q = this.currentQuestion();
    if (!q) return;

    this.submitting.set(true);
    this.userAnswer.set(answer.trim());
    try {
      const result = await firstValueFrom(this.newsApi.checkAnswer(q.id, answer.trim()));
      if (result.correct) this.correctCount.update((v) => v + 1);
      this.lastResult.set(result);
      this.phase.set('result');
      if (result.xp && result.xp.xp_gained > 0) {
        this.lastXpGain.set({ amount: result.xp.xp_gained, streak: result.xp.streak_bonus });
        if (this.xpGainTimeout) clearTimeout(this.xpGainTimeout);
        this.xpGainTimeout = setTimeout(() => this.lastXpGain.set(null), 1500);
        // Refresh profile so the top-nav level/XP bar reflects the award.
        void this.profileStore.loadProfile();
      }
    } catch {
      this.lastResult.set({ correct: false, correct_answer: '...', explanation: 'Could not verify answer.' });
      this.phase.set('result');
    } finally {
      this.submitting.set(false);
    }
  }

  /** Triggered by the shared reveal block's "Next" button. */
  onNextClicked(): void {
    if (this.hasMore()) {
      this.currentIndex.update((v) => v + 1);
      this.lastResult.set(null);
      this.userAnswer.set('');
      this.phase.set('question');
    } else {
      this.phase.set('finished');
    }
  }

  goHome(): void {
    this.router.navigate(['/']);
  }
}
