import { Component, ElementRef, inject, signal, computed, effect, OnDestroy, viewChild, ChangeDetectionStrategy, afterNextRender, Injector } from '@angular/core';
import { DecimalPipe, NgOptimizedImage, UpperCasePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { GameQuestionComponent, QuestionData, RevealResult } from '../../shared/game-question/game-question';
import { ScreenComponent } from '../../shared/screen/screen';
import { LobbyHeaderComponent } from '../../shared/lobby-header/lobby-header';
import { PrimaryBtnComponent } from '../../shared/primary-btn/primary-btn';
import {
  QuestionChromeComponent,
  EloCellComponent,
  CorrectCellComponent,
  StatCellComponent,
  StreakBadgeComponent,
  type Difficulty,
} from '../../shared/question-chrome';
import { SoToggleComponent } from '../../shared/ui';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { ProService } from '../../core/pro.service';
import { GameApiService } from '../../core/game-api.service';
import { LanguageService } from '../../core/language.service';
import { SoloApiService, NextQuestionResponse, AnswerResponse, SoloMode, WeeklyScoreMe } from '../../core/solo-api.service';
import { AchievementUnlockService } from '../../core/achievement-unlock.service';
import { AnalyticsService } from '../../core/analytics.service';
import { getEloTier, nextTierThreshold, type EloTier, type EloTierId } from '../../core/elo-tier';
import { EndscreenScoreboardComponent } from '../../shared/endscreen-scoreboard/endscreen-scoreboard';
import { PowerBarComponent } from '../../shared/power-bar/power-bar';
import { PowersStoreService } from '../../core/powers-store.service';
import { deriveOutcome } from '../../shared/endscreen-scoreboard/endscreen-outcome';
import type { EndscreenConfig } from '../../shared/endscreen-scoreboard/endscreen-scoreboard.types';
import { ToastService } from '../../core/toast.service';
import { createGameTimer } from '../../core/game-timer';
import { createReportCooldown } from '../../core/report-cooldown';
import { ProfileStore } from '../../core/profile-store.service';
import { AdService } from '../../core/ad.service';
import { LevelUpService } from '../../core/level-up.service';
import { TierPromotionService } from '../../core/tier-promotion.service';
import { ShellUiService } from '../../core/shell-ui.service';

type SoloPhase = 'idle' | 'loading-question' | 'question' | 'result' | 'finished';

@Component({
  selector: 'app-solo',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    GameQuestionComponent,
    ScreenComponent,
    LobbyHeaderComponent,
    PrimaryBtnComponent,
    DecimalPipe,
    UpperCasePipe,
    NgOptimizedImage,
    QuestionChromeComponent,
    EloCellComponent,
    CorrectCellComponent,
    StatCellComponent,
    StreakBadgeComponent,
    SoToggleComponent,
    EndscreenScoreboardComponent,
    PowerBarComponent,
  ],
  host: { class: 'solo-host' },
  templateUrl: './solo.html',
  styleUrl: './solo.css',
})
export class SoloComponent implements OnDestroy {
  private api = inject(SoloApiService);
  auth = inject(AuthService);
  private router = inject(Router);
  private pro = inject(ProService);
  private achievementUnlock = inject(AchievementUnlockService);
  private gameApi = inject(GameApiService);
  private analytics = inject(AnalyticsService);
  private powersStore = inject(PowersStoreService);
  private profileStore = inject(ProfileStore);
  private adService = inject(AdService);
  private levelUpService = inject(LevelUpService);
  private tierPromotion = inject(TierPromotionService);
  private shellUi = inject(ShellUiService);
  private injector = inject(Injector);
  private toast = inject(ToastService);
  lang = inject(LanguageService);

  phase = signal<SoloPhase>('idle');

  // ── Mode split (Monetization v3 Phase 1) ────────────────────────────────
  /** Idle-screen toggle: OFF = normal (MC ±Score, powers), ON = hardcore
   *  (the ELO mode — free text, zero powers). */
  hardcoreMode = signal(false);
  /** The mode the CURRENT session was started with (toggle is idle-only). */
  sessionMode = signal<SoloMode>('normal');
  sessionHardcore = computed(() => this.sessionMode() === 'hardcore');
  /** Normal mode: running session Score / last committed weekly total. */
  sessionScore = signal(0);
  weekScore = signal<number | null>(null);
  /** Idle card data for normal mode (current-week Score + rank). */
  weeklyMe = signal<WeeklyScoreMe | null>(null);

  toggleHardcore(): void {
    this.hardcoreMode.update(v => !v);
  }

  /** Null = unranked (no games played or profile not loaded yet). */
  myRank = computed<number | null>(() => {
    const profile = this.profileStore.profile();
    if (!profile || (profile.games_played ?? 0) === 0) return null;
    return profile.rank ?? null;
  });

  finishedHeading = viewChild<ElementRef<HTMLElement>>('finishedHeading');

  constructor() {
    effect(() => {
      const inLobby = this.phase() === 'idle';
      this.shellUi.hideBottomNav.set(!inLobby);
      this.shellUi.showTopNavBar.set(inLobby);
    });
    // The power-recharge rewarded ad covers the whole game fullscreen —
    // freeze the question clock while it plays or the question times out
    // behind the creative. resume() no-ops unless pause() froze a run.
    effect(() => {
      if (this.powersStore.adShowing()) this.timer.pause();
      else this.timer.resume();
    });
    // a11y: pull screen-reader focus onto the finished-session heading when
    // phase transitions question -> finished. Without this, focus sits on the
    // now-removed answer button and falls to <body>, losing context.
    let lastPhaseForFocus: SoloPhase | null = null;
    effect(() => {
      const p = this.phase();
      const wasFinished = lastPhaseForFocus === 'finished';
      lastPhaseForFocus = p;
      if (p === 'finished' && !wasFinished) {
        afterNextRender(() => this.finishedHeading()?.nativeElement.focus(), { injector: this.injector });
      }
    });
    // Load profile to get rank (only if logged in)
    if (this.auth.isLoggedIn()) {
      this.profileStore.loadProfile().then(() => {
        const elo = this.profileStore.elo();
        if (elo !== 1000 || this.profileStore.profile() !== null) {
          this.currentElo.set(elo);
          this.displayElo.set(elo);
          this.startElo.set(elo);
        }
      });
      // Weekly Score card for the normal-mode lobby (non-fatal on failure).
      firstValueFrom(this.api.getMyWeeklyScore())
        .then(me => this.weeklyMe.set(me))
        .catch(() => {});
    }
  }
  loading = signal(false);
  submitting = signal(false);
  error = signal<string | null>(null);

  sessionId = signal<string | null>(null);
  startElo = signal(1000);
  currentElo = signal(1000);
  displayElo = signal(1000);
  eloBumping = signal(false);
  questionsAnswered = signal(0);
  correctAnswers = signal(0);
  currentStreak = signal(0);
  bestStreak = signal(0);
  lastXpGain = signal<{ amount: number; streak?: number } | null>(null);
  private xpGainTimeout?: ReturnType<typeof setTimeout>;
  private destroyed = false;

  currentQuestion = signal<NextQuestionResponse | null>(null);

  // ── Powers (Monetization v2 Phase 5) ────────────────────────────────────
  /** Options removed by the server-side 50/50 for the CURRENT question
   *  (normal mode is MC — body-mc hides them via hiddenOptions). */
  powerRemovedOptions = signal<string[]>([]);
  /** 2x armed (server-side; the arm persists until it fires on a correct
   *  answer — the charge is reserved, never lost to a session ending). */
  powerDoubleArmed = signal(false);
  /** Pool id of the current question (null for generator fallbacks). */
  currentQuestionPoolId = computed<string | null>(() => {
    const id = this.currentQuestion()?.question_id ?? null;
    return id && !id.startsWith('solo-') ? id : null;
  });

  onPowerRemovedOptions(removed: string[]): void {
    this.powerRemovedOptions.set(removed);
  }

  onPowerDoubleArmed(): void {
    this.powerDoubleArmed.set(true);
  }
  lastResult = signal<AnswerResponse | null>(null);
  revealing = signal(false);
  revealResultData = signal<RevealResult | null>(null);
  /**
   * True while we are *waiting* on the next-question fetch after the user
   * already clicked Next (prefetch missed or hadn't returned yet).
   */
  loadingNext = signal(false);
  /**
   * Next question fetched in the background while the user is reading the
   * current reveal. Lets nextQuestion() swap instantly, so the built-in
   * <app-game-question> exit/enter animation lines up with a real content
   * change instead of running over a stale question.
   */
  private prefetchedQuestion: NextQuestionResponse | null = null;
  private prefetchInFlight = false;

  private reportCooldown = createReportCooldown();
  reportDisabled = this.reportCooldown.disabled;
  problemReported = this.reportCooldown.reported;
  private timer = createGameTimer();
  timeLeft = this.timer.timeLeft;
  totalTimeLimit = signal(35);

  /**
   * Live typed-answer value bubbled up from the active text-input body
   * (body-classic / body-logo / body-player-id). When the timer expires
   * with non-empty text here, submit *that* instead of the bare 'TIMEOUT'
   * sentinel — otherwise a user mid-typing loses their correct answer.
   */
  private typedAnswer = signal('');

  accuracy = computed(() => {
    const q = this.questionsAnswered();
    if (q === 0) return 0;
    return Math.round((this.correctAnswers() / q) * 100);
  });

  eloTier = computed<EloTier>(() => getEloTier(this.currentElo()));

  eloChange = computed(() => this.currentElo() - this.startElo());

  // ── Endscreen scoreboard inputs ─────────────────────────────────────────
  private sessionStartedAt = signal<number | null>(null);
  private finalElapsedSec = signal(0);
  justPromotedTo = signal<EloTierId | null>(null);
  justDemotedTo = signal<EloTierId | null>(null);

  endConfig = computed<EndscreenConfig>(() => {
    if (!this.sessionHardcore()) {
      // Normal mode — ±Score session onto the weekly ladder; no ELO/tiers.
      const score = this.sessionScore();
      const week = this.weekScore();
      return {
        mode: 'solo',
        outcome: score > 0 ? 'win' : 'flat',
        headline: `+${score} SCORE`,
        subline:
          week !== null ? `Weekly Score: ${week}` : 'Solo · Normal',
        correct: this.correctAnswers(),
        total: this.questionsAnswered(),
        timeLabel: this.formatTime(this.finalElapsedSec()),
        feature: { kind: 'none' },
        contextLabel: 'Weekly Ladder · Solo',
      };
    }
    return {
      mode: 'solo',
      outcome: deriveOutcome({
        eloDelta: this.eloChange(),
        promotedTo: this.justPromotedTo(),
        demotedTo: this.justDemotedTo(),
      }),
      eloFrom: this.startElo(),
      eloTo: this.currentElo(),
      tierFrom: getEloTier(this.startElo()),
      tierTo: this.eloTier(),
      nextTierAt: nextTierThreshold(this.currentElo()),
      correct: this.correctAnswers(),
      total: this.questionsAnswered(),
      timeLabel: this.formatTime(this.finalElapsedSec()),
      feature: { kind: 'none' },
      contextLabel: 'Sunday League · Solo Hardcore',
    };
  });

  /**
   * Difficulty mapped onto the new chrome's narrower union (EASY/MEDIUM/HARD).
   * EXPERT collapses to HARD — same red treatment, matches the visual
   * escalation the legacy chrome already uses.
   */
  chromeDifficulty = computed<Difficulty | null>(() => {
    const d = (this.currentQuestion()?.difficulty ?? '').toUpperCase();
    if (d === 'EASY') return 'EASY';
    if (d === 'MEDIUM') return 'MEDIUM';
    if (d === 'HARD' || d === 'EXPERT') return 'HARD';
    return null;
  });

  questionData = computed<QuestionData | null>(() => {
    const q = this.currentQuestion();
    if (!q) return null;
    return {
      question_id: q.question_id,
      category: q.category,
      difficulty: q.difficulty,
      question_text: q.question_text,
      points: q.points,
      options: q.options,
      image_url: q.image_url,
      career_path: q.career_path,
      match_meta: q.match_meta,
      fifty_fifty_hint: q.fifty_fifty_hint,
    };
  });

  async startSession(): Promise<void> {
    // Powers: warm the inventory (no-op when the flag is off or signed out)
    // and reset session-scoped effect state.
    void this.powersStore.ensureLoaded();
    this.powerRemovedOptions.set([]);
    this.powerDoubleArmed.set(false);
    if (!this.auth.isLoggedIn()) return;
    // Commit any run that was abandoned without an explicit end (a failed
    // /next, a back-out). Normal-mode Score only reaches the weekly ladder via
    // endSession, and the commit RPC is idempotent per session id, so this can
    // only rescue points — never double-count them.
    await this.commitAbandonedSession();
    this.loading.set(true);
    this.error.set(null);
    const mode: SoloMode = this.hardcoreMode() ? 'hardcore' : 'normal';
    try {
      const res = await firstValueFrom(this.api.startSession(mode));
      this.sessionId.set(res.session_id);
      this.sessionMode.set(res.mode ?? mode);
      // An unfired 2x from a previous session is still reserved server-side.
      this.powerDoubleArmed.set(res.double_armed === true);
      this.sessionScore.set(0);
      this.weekScore.set(null);
      this.startElo.set(res.user_elo);
      this.currentElo.set(res.user_elo);
      // Endscreen — start session clock + clear prior tier-change flags
      this.sessionStartedAt.set(Date.now());
      this.justPromotedTo.set(null);
      this.justDemotedTo.set(null);
      this.analytics.track('game_mode_started', {
        mode: 'solo',
        solo_mode: this.sessionMode(),
        starting_elo: res.user_elo,
      });
      await this.loadNextQuestion();
    } catch (err: any) {
      this.error.set(err?.error?.message ?? 'Failed to start session');
      this.loading.set(false);
    }
  }

  /**
   * Fire-and-forget commit of a still-open session id. Normal-mode Score is
   * held only in the server session until endSession writes it to the weekly
   * ladder, so an abandoned run would otherwise expire in Redis and lose every
   * point earned. Idempotent server-side (commit_solo_normal_session is keyed
   * on the session id).
   */
  private async commitAbandonedSession(): Promise<void> {
    const sid = this.sessionId();
    if (!sid || this.questionsAnswered() === 0) return;
    try {
      await firstValueFrom(this.api.endSession(sid));
    } catch {
      /* best effort — never block starting the next run */
    }
    this.sessionId.set(null);
  }

  /**
   * A question fetch failed mid-run. If the player already answered, end the
   * session properly (which commits normal mode's Score to the weekly ladder
   * and shows the endscreen) rather than dumping them back to the lobby with
   * their run silently discarded. An unscored run just returns to idle.
   */
  private async endSessionIfScored(): Promise<void> {
    if (this.sessionId() && this.questionsAnswered() > 0) {
      await this.endSession();
    } else {
      this.phase.set('idle');
    }
  }

  async loadNextQuestion(): Promise<void> {
    const sid = this.sessionId();
    if (!sid) return;
    this.phase.set('loading-question');
    this.loading.set(true);
    try {
      const q = await firstValueFrom(this.api.getNextQuestion(sid));
      this.typedAnswer.set('');
      this.powerRemovedOptions.set([]);
        this.currentQuestion.set(q);
      this.questionsAnswered.set(q.questions_answered);
      this.currentElo.set(q.current_elo);
      if (q.session_score !== undefined) this.sessionScore.set(q.session_score);
      this.totalTimeLimit.set(q.time_limit);
      this.phase.set('question');
      this.timer.start(q.time_limit, () => this.submitTimeout());
    } catch (err: any) {
      this.error.set('Failed to load question');
      // Don't strand a run that already scored — end it so the Score commits.
      await this.endSessionIfScored();
    } finally {
      this.loading.set(false);
    }
  }

  private animateElo(from: number, to: number): void {
    const duration = 600;
    const start = performance.now();
    const diff = to - from;
    this.eloBumping.set(true);

    const step = (now: number) => {
      if (this.destroyed) return;
      const elapsed = now - start;
      const progress = Math.min(elapsed / duration, 1);
      // ease-out-quart
      const eased = 1 - Math.pow(1 - progress, 4);
      this.displayElo.set(Math.round(from + diff * eased));
      if (progress < 1) {
        requestAnimationFrame(step);
      } else {
        this.eloBumping.set(false);
      }
    };
    requestAnimationFrame(step);
  }

  private async submitTimeout(): Promise<void> {
    // If a submit is already in flight or we are already revealing, the user
    // beat the timer — don't pre-empt their answer (or re-submit an
    // already-scored question) with a 'TIMEOUT' sentinel.
    if (this.submitting() || this.revealing()) return;
    // Auto-submit the text the user already typed. Falls back to the
    // 'TIMEOUT' sentinel only when the input is empty.
    const typed = this.typedAnswer().trim();
    await this.doSubmit(typed.length > 0 ? typed : 'TIMEOUT');
  }

  async submitAnswer(answer: string): Promise<void> {
    // `revealing()` guard: once a question is answered we are on the reveal
    // screen — a second submit (double-tap, or type + select firing both the
    // answerSubmitted and optionSelected events) would target an already-scored
    // question and previously surfaced "Failed to submit answer". Block it.
    if (!answer.trim() || this.submitting() || this.revealing()) return;
    this.timer.stop();
    await this.doSubmit(answer.trim());
  }

  onTypedAnswerChanged(value: string): void {
    this.typedAnswer.set(value);
  }

  private async doSubmit(answer: string): Promise<void> {
    const sid = this.sessionId();
    if (!sid) return;
    // Capture the question being answered up-front so a background prefetch or
    // advance can't change it under us mid-submit. Sending it lets the server
    // grade against this exact question instead of whatever was served last —
    // the fix for answers being scored against the wrong (prefetched) question.
    const questionId = this.currentQuestion()?.question_id;
    this.submitting.set(true);
    try {
      const result = await firstValueFrom(this.api.submitAnswer(sid, questionId, answer));
      if (result.already_answered) {
        // Duplicate/stale submit for an already-scored question — treat as a
        // no-op instead of surfacing a confusing "Failed to submit answer".
        return;
      }
      this.lastResult.set(result);
      // The server consumed the 2x on this answer — stop promising a double
      // on the next one (the charge is spent).
      if (result.double_fired) this.powerDoubleArmed.set(false);
      this.correctAnswers.set(result.correct_answers);
      this.questionsAnswered.set(result.questions_answered);
      // Streak tracking
      if (result.correct) {
        this.currentStreak.update(s => s + 1);
        if (this.currentStreak() > this.bestStreak()) {
          this.bestStreak.set(this.currentStreak());
        }
      } else {
        this.currentStreak.set(0);
      }

      if (this.sessionHardcore()) {
        // Tier-up detection — fires the app-shell TierPromotionOverlay AND
        // records the tier change for the endscreen ribbon. We track demotions
        // too even though TierPromotionService only animates upward.
        const oldTier = getEloTier(result.elo_after - result.elo_change);
        const newTier = getEloTier(result.elo_after);
        if (newTier.tier !== oldTier.tier) {
          if (result.elo_change > 0) {
            this.tierPromotion.show(newTier, result.elo_change);
            this.justPromotedTo.set(newTier.tier);
          } else {
            this.justDemotedTo.set(newTier.tier);
          }
        }

        this.currentElo.set(result.elo_after);
        this.animateElo(result.elo_after - result.elo_change, result.elo_after);
      } else if (result.session_score !== undefined) {
        // Normal mode: ±Score instead of ELO — no tier machinery.
        this.sessionScore.set(result.session_score);
      }

      // XP feedback and level-up trigger
      if (result.xp) {
        this.lastXpGain.set({
          amount: result.xp.xp_gained,
          streak: result.xp.streak_bonus,
        });
        if (this.xpGainTimeout) clearTimeout(this.xpGainTimeout);
        this.xpGainTimeout = setTimeout(() => this.lastXpGain.set(null), 1500);

        if (result.xp.leveled_up) {
          this.levelUpService.show(result.xp.level);
        }
      }

      this.analytics.track('question_answered', {
        correct: result.correct,
        elo_change: result.elo_change,
        score_change: result.score_change,
        solo_mode: this.sessionMode(),
        difficulty: this.currentQuestion()?.difficulty,
        timed_out: result.timed_out,
      });
      // In-place reveal: stay on question phase, pass result to component.
      // Normal mode surfaces score_change (labeled SCORE); hardcore keeps the
      // legacy elo_change fields.
      this.revealResultData.set({
        correct: result.correct,
        correct_answer: result.correct_answer,
        user_answer: answer === 'TIMEOUT' ? undefined : answer,
        ...(this.sessionHardcore()
          ? { elo_change: result.elo_change, elo_after: result.elo_after }
          : {
              score_change: result.score_change,
              score_after: result.session_score,
            }),
        explanation: result.explanation,
        timed_out: result.timed_out,
      });
      this.revealing.set(true);
    } catch (err: any) {
      this.error.set('Failed to submit answer');
    } finally {
      this.submitting.set(false);
    }
    // Show ad after submitting flag is cleared (interstitial overlays natively)
    if (this.revealing()) {
      // Warm the next question BEFORE awaiting the ad. A slow/hanging ad must
      // not delay the prefetch — that delay previously forced a slow-path
      // GET /next that raced the deferred prefetch and desynced the served
      // question. Starting the prefetch first also keeps the next swap instant.
      this.prefetchNextQuestion();
    }
  }

  private async prefetchNextQuestion(): Promise<void> {
    const sid = this.sessionId();
    if (!sid || this.prefetchedQuestion || this.prefetchInFlight) return;
    this.prefetchInFlight = true;
    try {
      const q = await firstValueFrom(this.api.getNextQuestion(sid));
      // Only keep if the user hasn't already moved on. nextQuestion() clears
      // prefetchedQuestion when it consumes the cached value.
      this.prefetchedQuestion = q;
    } catch {
      this.prefetchedQuestion = null;
    } finally {
      this.prefetchInFlight = false;
    }
  }

  private applyNextQuestion(q: NextQuestionResponse): void {
    // Reset reveal + swap question + restart timer in a single tick so the
    // game-question fade-in animation plays against fresh content rather than
    // stale data.
    this.revealing.set(false);
    this.revealResultData.set(null);
    this.typedAnswer.set('');
    this.powerRemovedOptions.set([]);
    this.currentQuestion.set(q);
    this.questionsAnswered.set(q.questions_answered);
    this.currentElo.set(q.current_elo);
    if (q.session_score !== undefined) this.sessionScore.set(q.session_score);
    this.totalTimeLimit.set(q.time_limit);
    this.timer.start(q.time_limit, () => this.submitTimeout());
  }

  async nextQuestion(): Promise<void> {
    const sid = this.sessionId();
    if (!sid) return;
    // Fast path: prefetched data is ready → instant swap, no spinner.
    if (this.prefetchedQuestion) {
      const q = this.prefetchedQuestion;
      this.prefetchedQuestion = null;
      this.applyNextQuestion(q);
      return;
    }
    // Slow path: prefetch hadn't returned yet (or failed). Wait on the live
    // call. Chrome stays mounted; only the inner body shows the loading state
    // via [submitting]=loadingNext.
    this.loadingNext.set(true);
    this.loading.set(true);
    try {
      const q = await firstValueFrom(this.api.getNextQuestion(sid));
      this.applyNextQuestion(q);
    } catch {
      this.error.set('Failed to load question');
      // Don't strand a run that already scored — end it so the Score commits.
      await this.endSessionIfScored();
    } finally {
      this.loading.set(false);
      this.loadingNext.set(false);
    }
  }

  async endSession(): Promise<void> {
    const sid = this.sessionId();
    if (!sid) { this.phase.set('finished'); return; }
    this.loading.set(true);
    try {
      const result = await firstValueFrom(this.api.endSession(sid));
      if (result.newly_unlocked?.length) {
        this.achievementUnlock.show(result.newly_unlocked);
      }
      if (result.week_score !== undefined) {
        this.weekScore.set(result.week_score);
        this.weeklyMe.update(me =>
          me ? { ...me, week_score: result.week_score! } : me,
        );
      }
    } catch { /* ignore */ }
    this.loading.set(false);
    this.analytics.track('session_ended', {
      total_questions: this.questionsAnswered(),
      final_elo: this.currentElo(),
      session_score: this.sessionScore(),
      solo_mode: this.sessionMode(),
      accuracy: this.accuracy(),
    });
    // Endscreen — freeze the session clock at the moment we flip to finished
    // so the time field doesn't tick after the screen renders.
    const startedAt = this.sessionStartedAt();
    if (startedAt != null) {
      this.finalElapsedSec.set(Math.floor((Date.now() - startedAt) / 1000));
    }
    this.phase.set('finished');
    // Trigger upgrade modal at the explicit "session ended" moment rather than
    // via an effect on phase — keeps side-effects intentional and avoids
    // re-firing if phase happens to be set elsewhere.
    if (!this.pro.isPro() && !this.achievementUnlock.showModal()) {
      this.pro.showUpgradeModal.set(true);
    }
    // Show the end-screen banner once the (gated) interstitial has resolved.
    // fully ad-free — the banner's own first-session gate suppresses it too.
  }

  formatTime(s: number): string {
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  async shareResult(): Promise<void> {
    const text = this.sessionHardcore()
      ? `${this.currentElo()} ELO · ${this.correctAnswers()}/${this.questionsAnswered()} · Stepover Solo Hardcore`
      : `+${this.sessionScore()} Score · ${this.correctAnswers()}/${this.questionsAnswered()} · Stepover Solo`;
    try {
      if (navigator.share) {
        await navigator.share({ text });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        this.toast.show('Copied to clipboard', 'success');
      }
    } catch {
      /* user cancelled / unsupported */
    }
  }

  resetToIdle(): void {
    this.sessionId.set(null);
    this.questionsAnswered.set(0);
    this.correctAnswers.set(0);
    this.currentStreak.set(0);
    this.bestStreak.set(0);
    this.lastResult.set(null);
    this.currentQuestion.set(null);
    this.prefetchedQuestion = null;
    this.sessionStartedAt.set(null);
    this.finalElapsedSec.set(0);
    this.justPromotedTo.set(null);
    this.justDemotedTo.set(null);
    this.sessionScore.set(0);
    this.weekScore.set(null);
    this.phase.set('idle');
  }

  goHome(): void {
    this.timer.stop();
    // Leaving mid-run must not bin the Score — commit it on the way out
    // (fire-and-forget; navigation shouldn't wait on the network).
    void this.commitAbandonedSession();
    this.router.navigate(['/']);
  }

  async reportQuestion(): Promise<void> {
    if (this.reportCooldown.disabled()) return;
    const q = this.currentQuestion();
    if (!q) return;

    this.reportCooldown.start();
    try {
      await firstValueFrom(this.gameApi.reportProblem({
        questionId: q.question_id,
        category: q.category,
        difficulty: q.difficulty,
        points: q.points,
        questionText: q.question_text,
      }));
      this.reportCooldown.markReported();
    } catch {
      this.reportCooldown.cancel();
    }
  }

  dismissProblemReported(): void {
    this.reportCooldown.dismiss();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.xpGainTimeout) clearTimeout(this.xpGainTimeout);
    this.timer.destroy();
    this.reportCooldown.destroy();
    this.shellUi.hideBottomNav.set(false);
    this.shellUi.showTopNavBar.set(false);
  }
}
