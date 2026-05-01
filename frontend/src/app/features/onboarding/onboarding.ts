import { Component, inject, signal, computed, effect, OnInit, OnDestroy, HostListener, ChangeDetectionStrategy } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { NgOptimizedImage } from '@angular/common';
import { OnboardingApiService, OnboardingQuestion } from '../../core/onboarding-api.service';
import { AnalyticsService } from '../../core/analytics.service';
import { FeedbackService } from '../../core/feedback.service';
import { PrimaryBtnComponent } from '../../shared/primary-btn/primary-btn';
import { SoChipComponent } from '../../shared/ui/so-chip/so-chip';
import { GameQuestionComponent, type QuestionData, type RevealResult } from '../../shared/game-question/game-question';

type OnboardingPhase = 'lobby' | 'loading' | 'playing' | 'finished';

interface PersistedState {
  v: 1;
  ts: number;
  phase: OnboardingPhase;
  questions: OnboardingQuestion[];
  currentIndex: number;
  score: number;
  streak: number;
  bestStreak: number;
}

const STORAGE_KEY = 'onboarding_state_v1';
const STATE_TTL_MS = 30 * 60 * 1000; // 30 minutes

/** Display labels per backend category. Single source of truth for both the
 *  lobby preview chips and the in-game category pill above the card. */
const CATEGORY_LABELS: Record<OnboardingQuestion['category'], string> = {
  LOGO_QUIZ: 'Logo Quiz',
  HIGHER_OR_LOWER: 'Higher / Lower',
  GEOGRAPHY: 'Geography',
  HISTORY: 'History',
  PLAYER_ID: 'Player ID',
};

/** Canonical category order — matches backend `ONBOARDING_CATEGORIES`.
 *  Used as the lobby chip fallback while the prefetch is still in flight. */
const FALLBACK_CATEGORY_ORDER: OnboardingQuestion['category'][] = [
  'LOGO_QUIZ',
  'HIGHER_OR_LOWER',
  'GEOGRAPHY',
  'HISTORY',
  'PLAYER_ID',
];

/** Word forms for small counts so the stake line reads naturally
 *  ("Five questions" rather than "5 questions"). */
const COUNT_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];

@Component({
  selector: 'app-onboarding',
  standalone: true,
  imports: [NgOptimizedImage, PrimaryBtnComponent, SoChipComponent, GameQuestionComponent],
  templateUrl: './onboarding.html',
  styleUrl: './onboarding.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OnboardingComponent implements OnInit, OnDestroy {
  private api = inject(OnboardingApiService);
  private router = inject(Router);
  private analytics = inject(AnalyticsService);
  private feedback = inject(FeedbackService);

  phase = signal<OnboardingPhase>('lobby');
  questions = signal<OnboardingQuestion[]>([]);
  currentIndex = signal(0);
  revealing = signal(false);
  selectedChoice = signal<string | null>(null);
  score = signal(0);
  streak = signal(0);
  bestStreak = signal(0);
  /** True for ~2s after a sessionStorage resume, so the play stage can show
   *  a "Picking up where you left off" toast. Cleared on first interaction
   *  or via the auto-dismiss timer. */
  resumed = signal(false);
  private resumedTimeout: ReturnType<typeof setTimeout> | null = null;
  private loadFailed = false;
  private hydrating = false;

  // Persist quiz state to sessionStorage on every change so a backgrounded
  // webview (iOS WKWebView is aggressive) can resume mid-quiz instead of
  // resetting to lobby with score 0.
  private persistEffect = effect(() => {
    // Read all signals we care about so the effect re-runs when any of them change.
    const snapshot: PersistedState = {
      v: 1,
      ts: Date.now(),
      phase: this.phase(),
      questions: this.questions(),
      currentIndex: this.currentIndex(),
      score: this.score(),
      streak: this.streak(),
      bestStreak: this.bestStreak(),
    };
    if (this.hydrating) return;
    // Only persist mid-flow phase; lobby/finished have nothing useful to restore.
    if (snapshot.phase !== 'playing') return;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    } catch { /* sessionStorage unavailable / quota — best-effort persist */ }
  });

  scoreVerdict = computed(() => {
    const s = this.score();
    const total = this.questions().length || 5;
    const ratio = s / total;
    if (ratio >= 0.8) return { title: 'Top form.',     sub: 'Take it to Solo.' };
    if (ratio >= 0.6) return { title: 'Solid.',        sub: 'Plenty more in the tank.' };
    if (ratio >= 0.4) return { title: 'Warming up.',   sub: 'Few more rounds and it clicks.' };
    return                     { title: 'Rough start.', sub: 'Daily will sharpen you up.' };
  });

  /** Returns the next route based on quiz score: high scorers go competitive, low scorers warm up. */
  nextRoute = computed<string>(() => {
    const ratio = (this.score() / (this.questions().length || 5));
    return ratio >= 0.6 ? '/solo' : '/daily';
  });

  /** Used by the finished phase to swap to the celebratory backdrop image and
   *  amplify the score-pop glow. Mirrors the >=80% "Top form." verdict. */
  isVictory = computed<boolean>(() => {
    const total = this.questions().length || 5;
    return (this.score() / total) >= 0.8;
  });

  nextLabel = computed(() => this.nextRoute() === '/solo' ? 'Claim your rank' : 'Warm up on Daily');
  nextSubtitle = computed(() =>
    this.nextRoute() === '/solo'
      ? 'Solo · climb the leaderboard.'
      : 'Daily · same questions for everyone, every day.',
  );

  currentQuestion = computed(() => {
    const qs = this.questions();
    const idx = this.currentIndex();
    return qs[idx] ?? null;
  });

  /** Adapt OnboardingQuestion → QuestionData for <app-game-question>.
   *  We force category to 'CLASSIC' so the multiple-choice template is used
   *  for every onboarding question, including LOGO_QUIZ — the shared
   *  LOGO_QUIZ template uses text input, but onboarding always presents
   *  options. The crest hero for LOGO_QUIZ is rendered separately above. */
  questionData = computed<QuestionData | null>(() => {
    const q = this.currentQuestion();
    if (!q) return null;
    return {
      category: 'CLASSIC',
      question_text: q.prompt,
      options: q.choices,
      difficulty: 'EASY',
    };
  });

  revealResultData = computed<RevealResult | null>(() => {
    if (!this.revealing()) return null;
    const q = this.currentQuestion();
    if (!q) return null;
    const selected = this.selectedChoice() ?? '';
    const correct = selected.trim().toLowerCase() === q.correct_answer.trim().toLowerCase();
    return {
      correct,
      correct_answer: q.correct_answer,
      user_answer: selected,
      explanation: q.explanation,
      original_image_url: q.original_image_url,
    };
  });

  /** For LOGO_QUIZ: which crest to render in the hero above the shared
   *  question component. Switches to the un-obscured original on reveal. */
  logoHeroSrc = computed<string | null>(() => {
    const q = this.currentQuestion();
    if (!q || q.category !== 'LOGO_QUIZ') return null;
    if (this.revealing() && q.original_image_url) return q.original_image_url;
    return q.image_url ?? null;
  });

  categoryLabel = computed(() => {
    const q = this.currentQuestion();
    if (!q) return '';
    return CATEGORY_LABELS[q.category];
  });

  /** Lobby preview chips — derived from the actual fetched pack so users see
   *  exactly which categories they'll face. Falls back to the canonical 5
   *  while the prefetch is still in flight, so the lobby never renders empty. */
  categoryChips = computed<string[]>(() => {
    const qs = this.questions();
    const cats = qs.length > 0
      ? qs.map(q => q.category)
      : FALLBACK_CATEGORY_ORDER;
    return cats.map(c => CATEGORY_LABELS[c]);
  });

  /** Stake line copy — uses the actual fetched count so we don't lie when
   *  the backend skips a category that couldn't produce a valid question. */
  questionCountLabel = computed<string>(() => {
    const n = this.questions().length || FALLBACK_CATEGORY_ORDER.length;
    return COUNT_WORDS[n] ?? String(n);
  });

  ngOnInit(): void {
    // Try to resume an in-flight quiz before kicking off a fresh prefetch.
    if (this.tryHydrate()) {
      return;
    }
    // Prefetch in the background so the questions are ready when the user taps Start.
    void this.prefetchQuestions();
  }

  ngOnDestroy(): void {
    if (this.resumedTimeout) {
      clearTimeout(this.resumedTimeout);
      this.resumedTimeout = null;
    }
  }

  /** Returns true if a non-stale persisted quiz was restored. */
  private tryHydrate(): boolean {
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem(STORAGE_KEY);
    } catch { return false; }
    if (!raw) return false;
    try {
      const state: PersistedState = JSON.parse(raw);
      if (state.v !== 1) return false;
      if (Date.now() - state.ts > STATE_TTL_MS) {
        this.clearPersistedState();
        return false;
      }
      if (!Array.isArray(state.questions) || state.questions.length === 0) return false;
      if (state.phase !== 'playing') return false;

      this.hydrating = true;
      try {
        this.questions.set(state.questions);
        this.currentIndex.set(state.currentIndex);
        this.score.set(state.score);
        this.streak.set(state.streak);
        this.bestStreak.set(state.bestStreak);
        this.phase.set('playing');
        this.revealing.set(false);
        this.selectedChoice.set(null);
      } finally {
        this.hydrating = false;
      }
      this.analytics.track('tutorial_resumed', {
        index: state.currentIndex,
        score: state.score,
      });
      this.flagResumed();
      return true;
    } catch {
      this.clearPersistedState();
      return false;
    }
  }

  private clearPersistedState(): void {
    try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* noop */ }
  }

  /** Show the "picking up where you left off" toast briefly, then clear it. */
  private flagResumed(): void {
    this.resumed.set(true);
    if (this.resumedTimeout) clearTimeout(this.resumedTimeout);
    this.resumedTimeout = setTimeout(() => {
      this.resumed.set(false);
      this.resumedTimeout = null;
    }, 2400);
  }

  private clearResumedFlag(): void {
    if (!this.resumed()) return;
    this.resumed.set(false);
    if (this.resumedTimeout) {
      clearTimeout(this.resumedTimeout);
      this.resumedTimeout = null;
    }
  }

  // ─── Keyboard support ────────────────────────────────────────
  // Number keys 1-4 (and letters A-D) select the corresponding choice during play.
  // Esc skips onboarding when not revealing; otherwise advances the reveal.
  // Enter / Space advances the reveal once an answer has been submitted.

  @HostListener('document:keydown', ['$event'])
  handleKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    if (this.phase() !== 'playing') return;
    const key = event.key;

    if (key === 'Escape') {
      event.preventDefault();
      this.skip();
      return;
    }

    // Reveal phase: Enter / Space advance to next question.
    if (this.revealing()) {
      if (key === 'Enter' || key === ' ') {
        event.preventDefault();
        this.advanceQuestion();
      }
      return;
    }

    // Selection phase: 1-4 or A-D pick a choice.
    const choices = this.currentQuestion()?.choices ?? [];
    let idx = -1;
    if (/^[1-4]$/.test(key)) {
      idx = parseInt(key, 10) - 1;
    } else if (/^[a-dA-D]$/.test(key)) {
      idx = key.toUpperCase().charCodeAt(0) - 'A'.charCodeAt(0);
    }
    if (idx >= 0 && idx < choices.length) {
      event.preventDefault();
      this.selectChoice(choices[idx]);
    }
  }

  /** Entry point from the lobby Start button. */
  startOnboarding(): void {
    if (this.loadFailed) {
      // Don't mark onboarding done — let the next visit retry the prefetch.
      this.router.navigate(['/']);
      return;
    }
    if (this.questions().length > 0) {
      this.beginPlaying();
    } else {
      // Prefetch still in flight — prefetchQuestions() will call beginPlaying() when it lands.
      this.phase.set('loading');
    }
  }

  private async prefetchQuestions(): Promise<void> {
    try {
      const res = await firstValueFrom(this.api.getQuestions());
      const qs = res.questions ?? [];
      if (qs.length === 0) {
        this.loadFailed = true;
        this.analytics.track('tutorial_failed', { reason: 'empty_response' });
        this.clearPersistedState();
        if (this.phase() === 'loading') this.handleLoadFailure();
        return;
      }
      this.questions.set(qs);
      // If user tapped Start before the fetch completed, jump in now.
      if (this.phase() === 'loading') this.beginPlaying();
    } catch {
      this.loadFailed = true;
      this.analytics.track('tutorial_failed', { reason: 'request_failed' });
      this.clearPersistedState();
      if (this.phase() === 'loading') this.handleLoadFailure();
    }
  }

  /** When questions can't be loaded, drop the user into the app WITHOUT
   *  marking onboarding done — we'll retry on the next visit. */
  private handleLoadFailure(): void {
    this.router.navigate(['/']);
  }

  private beginPlaying(): void {
    this.currentIndex.set(0);
    this.phase.set('playing');
    this.analytics.track('tutorial_begin');
  }

  choiceClass(choice: string): string {
    // Kept only for any external references; the shared <app-game-question>
    // owns the option button styling now.
    return `onboarding-choice ${choice === this.selectedChoice() ? 'onboarding-choice--selected' : ''}`;
  }

  selectChoice(choice: string): void {
    if (this.revealing()) return;
    const q = this.currentQuestion();
    if (!q) return;
    this.clearResumedFlag();

    this.selectedChoice.set(choice);
    this.revealing.set(true);

    const correct = choice.trim().toLowerCase() === q.correct_answer.trim().toLowerCase();

    if (correct) {
      this.score.update(s => s + 1);
      const newStreak = this.streak() + 1;
      this.streak.set(newStreak);
      if (newStreak > this.bestStreak()) this.bestStreak.set(newStreak);
      this.feedback.tapSuccess();
    } else {
      this.streak.set(0);
      this.feedback.tapError();
    }

    this.analytics.track('onboarding_question_answered', {
      category: q.category,
      index: this.currentIndex(),
      correct,
    });
  }

  /** Called when the user taps the "Next Question →" button rendered by
   *  <app-question-reveal> inside <app-game-question>. */
  advanceQuestion(): void {
    if (!this.revealing()) return;
    (document.activeElement as HTMLElement)?.blur();
    this.revealing.set(false);
    this.selectedChoice.set(null);

    const idx = this.currentIndex() + 1;
    const total = this.questions().length;

    if (idx >= total) {
      this.phase.set('finished');
      this.analytics.track('tutorial_complete', {
        method: 'finished',
        score: this.score(),
        total,
        best_streak: this.bestStreak(),
      });
      // Mark onboarding done immediately so a refresh doesn't replay it,
      // but stay on the finished screen so the user can choose where to go next.
      localStorage.setItem('onboarding_done', 'true');
    } else {
      this.currentIndex.set(idx);
    }
  }

  skip(): void {
    this.analytics.track('tutorial_complete', {
      method: 'skipped',
      score: this.score(),
      step: this.currentIndex(),
    });
    this.completeOnboarding();
  }

  /** Finished-screen CTA: route to the score-appropriate next mode. */
  goToNext(): void {
    const route = this.nextRoute();
    this.analytics.track('onboarding_finished_cta', { action: 'next', route, score: this.score() });
    this.feedback.tapMedium();
    // Hand the warm-up score off via router state so the auth modal opened
    // from /solo can render a concrete preview ("You scored 7/10 — Solid.")
    // above its headline. Loss-aversion framing for the highest-intent moment.
    const navState = route === '/solo'
      ? {
          authContext: {
            score: this.score(),
            total: this.questions().length,
            verdict: this.scoreVerdict().title,
          },
        }
      : undefined;
    this.completeOnboarding(0, route, navState);
  }

  /** Finished-screen CTA: invite a friend (viral activation loop). */
  goToInvite(): void {
    this.analytics.track('onboarding_finished_cta', { action: 'invite', score: this.score() });
    this.feedback.tapMedium();
    this.completeOnboarding(0, '/invite');
  }

  private completeOnboarding(delay = 0, route = '/', state?: Record<string, unknown>): void {
    localStorage.setItem('onboarding_done', 'true');
    this.clearPersistedState();
    const navigate = () => this.router.navigate([route], state ? { state } : undefined);
    if (delay > 0) {
      setTimeout(navigate, delay);
    } else {
      navigate();
    }
  }
}
