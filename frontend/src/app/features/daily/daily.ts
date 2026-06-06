import { Component, inject, signal, computed, effect, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { NgOptimizedImage } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { DailyApiService, DailyMetadata, DailyQuestionRef, dailyCompletedKey } from '../../core/daily-api.service';
import { ProService } from '../../core/pro.service';
import { LanguageService } from '../../core/language.service';
import { AnalyticsService } from '../../core/analytics.service';
import { ProfileStore } from '../../core/profile-store.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { AuthService } from '../../core/auth.service';
import { PrimaryBtnComponent } from '../../shared/primary-btn/primary-btn';
import { SoChipComponent } from '../../shared/ui/so-chip/so-chip';

type DailyPhase = 'idle' | 'loading' | 'playing' | 'flash' | 'finished';

@Component({
  selector: 'app-daily',
  standalone: true,
  imports: [NgOptimizedImage, RouterLink, PrimaryBtnComponent, SoChipComponent],
  host: { class: 'daily-host' },
  templateUrl: './daily.html',
  styleUrl: './daily.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DailyComponent implements OnDestroy {
  private api = inject(DailyApiService);
  private router = inject(Router);
  private pro = inject(ProService);
  private analytics = inject(AnalyticsService);
  private profileStore = inject(ProfileStore);
  private shellUi = inject(ShellUiService);
  private auth = inject(AuthService);
  lang = inject(LanguageService);

  phase = signal<DailyPhase>('idle');

  /** Today's date split into hero parts so the lobby reads like a fixture
   *  date and reinforces the "on this day in football" theme. */
  private readonly todayDate = new Date();
  todayMonth = computed(() =>
    this.todayDate.toLocaleString('en-US', { month: 'short' }).toUpperCase(),
  );
  todayDay = computed(() => String(this.todayDate.getDate()));
  todayWeekday = computed(() =>
    this.todayDate.toLocaleString('en-US', { weekday: 'long' }),
  );
  todayYear = computed(() => String(this.todayDate.getFullYear()));

  /** Honest streak signal: surfaces the user's correct-answer streak when
   *  signed in and meaningful (>=2). Hides otherwise — no fabricated data. */
  streak = computed(() => this.profileStore.correctStreak());
  showStreak = computed(() => this.streak() >= 2);

  /** Lobby metadata (resetsAt, count, headline) loaded once on mount. */
  metadata = signal<DailyMetadata | null>(null);

  /** Server-issued editorial headline; falls back to the localised title
   *  when the cron hasn't generated for today yet. */
  lobbyHeadline = computed(() => {
    const m = this.metadata();
    return m?.headline?.trim() || this.lang.t().dailyTitle;
  });

  /**
   * Local-only "already played today" recap flag, persisted in localStorage when
   * the user finishes today's run. USER-SCOPED (see dailyCompletedKey) so accounts
   * sharing a device don't inherit each other's completion. Re-hydrated whenever
   * the signed-in identity changes (constructor effect below).
   */
  private todayKey(): string {
    return dailyCompletedKey(this.auth.user()?.id);
  }
  alreadyPlayed = signal(false);
  /** Stored result from the last completed daily run for the recap chip. */
  lastResult = signal<{ score: number; total: number } | null>(null);

  /** Re-evaluated every minute by `tickClock`. Drives the reset countdown. */
  now = signal(Date.now());
  resetCountdown = computed(() => {
    const m = this.metadata();
    if (!m?.resetsAt) return '';
    const diffMs = new Date(m.resetsAt).getTime() - this.now();
    if (diffMs <= 0) return 'now';
    const totalMin = Math.floor(diffMs / 60000);
    const h = Math.floor(totalMin / 60);
    const min = totalMin % 60;
    if (h > 0) return `${h}h ${min}m`;
    return `${min}m`;
  });
  private clockInterval: ReturnType<typeof setInterval> | null = null;

  constructor() {
    effect(() => {
      // Mirror blitz/logo-quiz/game pattern: shell top-nav visible while in
      // the lobby (idle/loading), hidden once the quiz is in progress so the
      // gameplay surface owns the viewport.
      const inLobby = this.phase() === 'idle' || this.phase() === 'loading';
      this.shellUi.showTopNavBar.set(inLobby);
    });
    effect(() => {
      if (this.phase() === 'finished') {
        if (!this.pro.isPro()) this.pro.showUpgradeModal.set(true);
        // Persist completion so a return visit gets the recap state.
        this.persistCompletion(this.score(), this.questions().length);
      }
    });

    // Re-hydrate the per-user completion flag whenever the signed-in identity
    // changes (runs once on construction too). Without tracking the user, a
    // different account on the same device would inherit the previous account's
    // "already played today" state.
    effect(() => {
      this.auth.user();
      this.hydrateCompletion();
    });
    this.loadMetadata();
    this.clockInterval = setInterval(() => this.now.set(Date.now()), 60_000);
  }

  ngOnDestroy(): void {
    if (this.advanceTimeout) clearTimeout(this.advanceTimeout);
    if (this.xpGainTimeout) clearTimeout(this.xpGainTimeout);
    if (this.clockInterval) clearInterval(this.clockInterval);
    this.shellUi.showTopNavBar.set(false);
  }

  private async loadMetadata(): Promise<void> {
    try {
      const meta = await firstValueFrom(this.api.getMetadata());
      this.metadata.set(meta);
    } catch {
      // Non-fatal: lobby falls back to local copy without headline/countdown.
    }
  }

  private hydrateCompletion(): void {
    if (typeof localStorage === 'undefined') return;
    // Reset first so switching to an account that hasn't played today clears the
    // previous account's recap rather than leaving it on screen.
    this.alreadyPlayed.set(false);
    this.lastResult.set(null);
    try {
      const raw = localStorage.getItem(this.todayKey());
      if (!raw) return;
      const parsed = JSON.parse(raw) as { score: number; total: number };
      if (typeof parsed?.score === 'number' && typeof parsed?.total === 'number') {
        this.lastResult.set(parsed);
        this.alreadyPlayed.set(true);
      }
    } catch {
      // Corrupted entry — clear and continue.
      try { localStorage.removeItem(this.todayKey()); } catch { /* noop */ }
    }
  }

  private persistCompletion(score: number, total: number): void {
    if (total === 0 || typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(this.todayKey(), JSON.stringify({ score, total }));
      this.lastResult.set({ score, total });
      this.alreadyPlayed.set(true);
    } catch {
      // Storage may be unavailable (private mode, quota); recap simply won't
      // persist across sessions in that case.
    }
  }
  loading = signal(false);
  error = signal<string | null>(null);

  questions = signal<DailyQuestionRef[]>([]);
  currentIndex = signal(0);
  score = signal(0);
  showFlash = signal(false);
  flashCorrect = signal(false);
  flashAnswer = signal('');
  selectedChoice = signal<string | null>(null);
  /** Most recent XP award; the UI flashes it for ~1.5s. null when nothing to show. */
  lastXpGain = signal<{ amount: number; streak?: number } | null>(null);
  private xpGainTimeout: ReturnType<typeof setTimeout> | null = null;
  private advanceTimeout: ReturnType<typeof setTimeout> | null = null;

  currentQuestion = computed(() => {
    const qs = this.questions();
    const idx = this.currentIndex();
    return qs[idx] ?? null;
  });

  accuracy = computed(() => {
    const qs = this.questions();
    const s = this.score();
    return qs.length === 0 ? 0 : Math.round((s / qs.length) * 100);
  });

  choiceClass(choice: string): string {
    const base = 'daily-choice';
    if (!this.showFlash()) return `${base} daily-choice--default`;
    const isSelected = choice === this.selectedChoice();
    const correctAns = this.currentQuestion()?.correct_answer ?? '';
    const isCorrectAnswer = choice.trim().toLowerCase() === correctAns.trim().toLowerCase();
    if (isCorrectAnswer) return `${base} daily-choice--correct`;
    if (isSelected && !this.flashCorrect()) return `${base} daily-choice--wrong`;
    return `${base} daily-choice--dimmed`;
  }

  async startQuiz(): Promise<void> {
    this.phase.set('loading');
    this.error.set(null);
    try {
      const res = await firstValueFrom(this.api.getQuestions());
      const qs = res.questions ?? [];
      if (qs.length === 0) {
        this.error.set(this.lang.t().dailyNoQuestions);
        this.phase.set('idle');
        return;
      }
      this.questions.set(qs);
      this.currentIndex.set(0);
      this.score.set(0);
      this.phase.set('playing');
      this.analytics.track('game_mode_started', { mode: 'daily' });
    } catch (err: any) {
      this.error.set(err?.error?.message ?? this.lang.t().dailyLoadFailed);
      this.phase.set('idle');
    }
  }

  selectChoice(choice: string): void {
    if (this.showFlash()) return;

    const q = this.currentQuestion();
    if (!q) return;

    this.selectedChoice.set(choice);
    this.showFlash.set(true);

    const localCorrect = choice.trim().toLowerCase() === q.correct_answer.trim().toLowerCase();
    // Optimistic local verdict so the chip flashes instantly. The server reply
    // either confirms it or (rarely, if the saved row drifts) corrects below.
    this.flashCorrect.set(localCorrect);
    this.flashAnswer.set(q.correct_answer);
    if (localCorrect) {
      this.score.update((s) => s + 1);
      this.advanceTimeout = setTimeout(() => this.advanceQuestion(), 2000);
    }

    // Authoritative grade + XP. Anonymous users skip — the local verdict stands
    // and they earn no XP (consistent with other anon-playable surfaces).
    if (this.auth.isLoggedIn()) {
      const idx = this.currentIndex();
      void this.gradeAnswer(idx, choice, localCorrect);
    }
  }

  private async gradeAnswer(questionIndex: number, answer: string, optimisticCorrect: boolean): Promise<void> {
    try {
      const result = await firstValueFrom(this.api.submitAnswer(questionIndex, answer));
      if (!result) return;

      // Reconcile with server verdict if it disagrees with the optimistic call.
      if (result.correct !== optimisticCorrect) {
        this.flashCorrect.set(result.correct);
        this.flashAnswer.set(result.correct_answer);
        if (result.correct && !optimisticCorrect) this.score.update((s) => s + 1);
        if (!result.correct && optimisticCorrect) this.score.update((s) => Math.max(0, s - 1));
      }

      if (result.xp && result.xp.xp_gained > 0) {
        this.lastXpGain.set({ amount: result.xp.xp_gained, streak: result.xp.streak_bonus });
        if (this.xpGainTimeout) clearTimeout(this.xpGainTimeout);
        this.xpGainTimeout = setTimeout(() => this.lastXpGain.set(null), 1500);
        // Refresh profile so the top-nav level/XP bar reflects the award.
        void this.profileStore.loadProfile();
      }
    } catch {
      // Network or 401 — keep the optimistic local verdict, no XP.
    }
  }

  dismissFlash(): void {
    if (!this.showFlash()) return;
    if (this.advanceTimeout) {
      clearTimeout(this.advanceTimeout);
      this.advanceTimeout = null;
    }
    this.advanceQuestion();
  }

  private advanceQuestion(): void {
    if (this.advanceTimeout) {
      clearTimeout(this.advanceTimeout);
      this.advanceTimeout = null;
    }
    this.showFlash.set(false);
    this.selectedChoice.set(null);

    const idx = this.currentIndex() + 1;
    const total = this.questions().length;

    if (idx >= total) {
      this.phase.set('finished');
      this.analytics.track('session_ended', { mode: 'daily', score: this.score(), accuracy: this.accuracy() });
    } else {
      this.currentIndex.set(idx);
    }
  }

  resetToIdle(): void {
    this.questions.set([]);
    this.currentIndex.set(0);
    this.score.set(0);
    this.showFlash.set(false);
    this.selectedChoice.set(null);
    this.error.set(null);
    this.phase.set('idle');
  }

  translatedText(q: DailyQuestionRef, field: 'question_text' | 'explanation'): string {
    return q[field];
  }

  goHome(): void {
    this.router.navigate(['/']);
  }
}
