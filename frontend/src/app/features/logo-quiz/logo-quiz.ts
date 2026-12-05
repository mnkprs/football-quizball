import {
  Component,
  ChangeDetectionStrategy,
  signal,
  computed,
  inject,
  effect,
  DestroyRef,
  OnDestroy,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { PercentPipe, Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { BattleRoyaleStore } from '../../_legacy/battle-royale/battle-royale.store';
import { GameQuestionComponent, type QuestionData, type RevealResult } from '../../shared/game-question/game-question';
import {
  QuestionChromeComponent,
  StatCellComponent,
  type Difficulty,
} from '../../shared/question-chrome';
import {
  SoTabStripComponent,
  type SoTab,
  SoButtonComponent,
  SoChipComponent,
  SoToggleComponent,
} from '../../shared/ui';
import {
  LogoQuizApiService,
  type LogoQuestionResponse,
  type LogoAnonPoolEntry,
  type LogoAnswerResponse,
  type LogoStreakSaveOffer,
} from '../../core/logo-quiz-api.service';
import { LeaderboardApiService } from '../../core/leaderboard-api.service';
import { AchievementUnlockService } from '../../core/achievement-unlock.service';
import { AuthService } from '../../core/auth.service';
import { GameApiService } from '../../core/game-api.service';
import { LanguageService } from '../../core/language.service';
import { ProfileStore } from '../../core/profile-store.service';
import { EndscreenScoreboardComponent } from '../../shared/endscreen-scoreboard/endscreen-scoreboard';
import type { EndscreenConfig } from '../../shared/endscreen-scoreboard/endscreen-scoreboard.types';
import { StreakBadgeComponent } from '../../shared/question-chrome/streak-badge/streak-badge.component';
import { ParticleBurstService } from '../../core/particle-burst.service';
import { IapService } from '../../core/iap.service';
import { createGameTimer } from '../../core/game-timer';
import { createReportCooldown } from '../../core/report-cooldown';
import { AdService } from '../../core/ad.service';
import { ProService } from '../../core/pro.service';
import { DuelQuotaService } from '../../core/duel-quota.service';
import { AnalyticsService } from '../../core/analytics.service';
import { PowerBarComponent } from '../../shared/power-bar/power-bar';
import { PowersStoreService } from '../../core/powers-store.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { RefreshService } from '../../core/refresh.service';
import { QueueStateService } from '../../core/queue-state.service';
import { ToastService } from '../../core/toast.service';

type Phase = 'idle' | 'loading' | 'question' | 'finished';
type SubMode = 'solo' | 'duel' | 'royale';

/** Per-question countdown for solo logo quiz. */
const QUESTION_TIME_SECONDS = 30;
/**
 * Free-tier logo pool size. Mirrors LogoQuizService.FREE_LOGO_POOL_SIZE on the
 * backend (the server enforces the cap; this is copy + reminder cadence only).
 */
export const FREE_LOGO_POOL_SIZE = 300;
/** Every N answered logos in a session, non-Pro players get the pool reminder. */
export const POOL_REMINDER_EVERY = 20;
/** Saved best must be at least this before the "N more for a new record" nudge shows. */
const RECORD_NUDGE_MIN_BEST = 3;
/** The nudge shows when the current streak is within this many answers of beating the best. */
const RECORD_NUDGE_WITHIN = 3;

/** Particle burst at a streak of 3, 5, 10 and every 5 after. */
export function isStreakMilestone(streak: number): boolean {
  return streak === 3 || (streak >= 5 && streak % 5 === 0);
}

@Component({
  selector: 'app-logo-quiz',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    FormsModule,
    PercentPipe,
    GameQuestionComponent,
    QuestionChromeComponent,
    StatCellComponent,
    SoTabStripComponent,
    SoButtonComponent,
    SoChipComponent,
    SoToggleComponent,
    EndscreenScoreboardComponent,
    PowerBarComponent,
    StreakBadgeComponent,
  ],
  templateUrl: './logo-quiz.html',
  styleUrl: './logo-quiz.css',
})
export class LogoQuizComponent implements OnDestroy {
  private api = inject(LogoQuizApiService);
  private leaderboardApi = inject(LeaderboardApiService);
  private achievementUnlock = inject(AchievementUnlockService);
  protected auth = inject(AuthService);
  private gameApi = inject(GameApiService);
  private profileStore = inject(ProfileStore);
  private destroyRef = inject(DestroyRef);
  private adService = inject(AdService);
  protected proService = inject(ProService);
  protected duelQuota = inject(DuelQuotaService);
  private analytics = inject(AnalyticsService);
  private powersStore = inject(PowersStoreService);
  private shellUi = inject(ShellUiService);
  private refreshSvc = inject(RefreshService);
  private particles = inject(ParticleBurstService);
  private iap = inject(IapService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private location = inject(Location);
  private queueState = inject(QueueStateService);
  private toast = inject(ToastService);
  lang = inject(LanguageService);

  /** Local Find-Duel button state — true while waiting for joinQueue to return. */
  findingDuel = signal(false);

  /**
   * Find Duel button handler. Starts a logo-mode queue via QueueStateService;
   * the floating widget then takes over the visible state. On error, surface
   * the backend message via toast (covers the standard-duel-rejection case
   * baked into duel.service ConflictException).
   */
  async onFindDuel(): Promise<void> {
    if (this.findingDuel()) return;
    if (this.duelQuota.isDuelQueueBlocked()) return;
    this.findingDuel.set(true);
    try {
      await this.queueState.startQueue('logo');
    } catch (err: unknown) {
      const msg = (err as { error?: { message?: string } })?.error?.message
        ?? 'Could not start the duel queue. Try again.';
      this.toast.show(msg, 'error');
    } finally {
      this.findingDuel.set(false);
    }
  }

  // State
  phase = signal<Phase>('idle');
  loading = signal(false);
  error = signal<string | null>(null);

  // Session stats
  questionsAnswered = signal(0);
  correctAnswers = signal(0);
  /** Consecutive-correct streak — the server's `streak` when the answer response
   *  carries it, otherwise counted locally (anon play / older backend). */
  currentStreak = signal(0);
  /** Longest streak reached in this run. */
  runBestStreak = signal(0);
  /** The player's saved best for this mode, snapshotted at run start (0 for anon). */
  savedBestStreak = signal(0);
  /** True only during the reveal of the answer that first passed the saved best. */
  newRecordFlash = signal(false);
  private recordAnnounced = false;
  /** Solo's "+N XP Streak!" float. */
  lastXpGain = signal<number | null>(null);
  private xpGainTimeout?: ReturnType<typeof setTimeout>;

  /** The run beat the player's saved best. Signed-in only; the 3-in-a-row floor keeps a
   *  0 best (new players, and everyone before the backend's best_streak column) from
   *  announcing a record on the first correct crest. */
  runBeatBest = computed(() =>
    !this.isAnon()
    && this.runBestStreak() > this.savedBestStreak()
    && this.runBestStreak() >= RECORD_NUDGE_MIN_BEST);

  /** Chrome's BEST cell: the number this run is chasing. */
  bestToBeat = computed(() => Math.max(this.savedBestStreak(), this.runBestStreak()));

  /** "N more for a new record" — only until the run has passed the saved best. */
  recordNudge = computed<number | null>(() => {
    const best = this.savedBestStreak();
    if (best < RECORD_NUDGE_MIN_BEST || this.runBeatBest()) return null;
    const remaining = best + 1 - this.currentStreak();
    return remaining >= 1 && remaining <= RECORD_NUDGE_WITHIN ? remaining : null;
  });

  // Current question
  currentQuestion = signal<LogoQuestionResponse | null>(null);

  // ── Powers (Monetization v2 Phase 5) ────────────────────────────────────
  /** Client session id — keys the server-side Points drip (idempotent). */
  private sessionRunId = this.newSessionRunId();
  /** Letters revealed by the server-side letter_reveal for the CURRENT question. */
  powerRevealed = signal<Array<{ index: number; char: string }> | null>(null);
  powerDoubleArmed = signal(false);
  /** Hint string rendered from the revealed letters, e.g. "A _ _ e _ a _". */
  powerHint = computed<string | null>(() => {
    const revealed = this.powerRevealed();
    const answer = this.currentQuestion();
    if (!revealed?.length || !answer) return null;
    const len = Math.max(...revealed.map((r) => r.index)) + 1;
    const chars: string[] = [];
    for (let i = 0; i < len; i++) {
      const hit = revealed.find((r) => r.index === i);
      chars.push(hit ? hit.char : '_');
    }
    return chars.join(' ') + ' …';
  });

  onPowerRevealed(revealed: Array<{ index: number; char: string }>): void {
    this.powerRevealed.set(revealed);
  }

  onPowerDoubleArmed(): void {
    this.powerDoubleArmed.set(true);
  }

  private newSessionRunId(): string {
    try {
      return crypto.randomUUID();
    } catch {
      return `lq-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
  }
  revealing = signal(false);
  revealResultData = signal<RevealResult | null>(null);
  /**
   * True while we are waiting on a mid-session next-question fetch (prefetch
   * miss). Drives the hero-image-scoped loader inside <so-body-logo> so the
   * session header + game-question chrome stay put.
   */
  loadingNext = signal(false);
  /**
   * Next question fetched in the background while the user reads the reveal.
   * Lets nextQuestion() swap synchronously — no full-screen loader, no
   * phase=loading flip that unmounts the chrome.
   */
  private prefetchedQuestion: LogoQuestionResponse | null = null;
  private prefetchInFlight = false;

  // Team names for searchable select
  teamNames = signal<string[]>([]);

  // Load-completion flags. These flip to true on success OR error so the UI
  // never shows a perpetual skeleton when a request fails. Gated by auth
  // because anonymous visitors never fire either request.
  private profileLoaded = signal(false);
  private leaderboardLoaded = signal(false);
  profileLoading = computed(() => !!this.auth.user() && !this.profileLoaded());
  leaderboardLoading = computed(() => !!this.auth.user() && !this.leaderboardLoaded());

  // Duel-specific stats for the Duel sub-mode versus-card
  // NOTE: backend's duelMe aggregates all duel game_types. A future backend split
  // (game_type='logo') would give logo-duel-only stats; for now this is combined.
  duelStats = signal<{ rank: number; wins: number; games_played: number } | null>(null);
  duelWinRate = computed(() => {
    const d = this.duelStats();
    return d && d.games_played > 0 ? d.wins / d.games_played : 0;
  });

  // Report
  private reportCooldown = createReportCooldown();
  reportDisabled = this.reportCooldown.disabled;
  problemReported = this.reportCooldown.reported;

  // Free-pool reminder (2026-08): every POOL_REMINDER_EVERY answered logos in a
  // session, non-Pro players (authed + anon) get a bottom sheet saying they're
  // drawing from the FREE_LOGO_POOL_SIZE easiest logos and Pro unlocks all of
  // them. Session-scoped — no localStorage, it recurs at 20/40/60… and resets
  // on startPlaying(). Pro users never see it.
  showPoolReminder = signal(false);
  readonly freePoolSize = FREE_LOGO_POOL_SIZE;

  // Hardcore mode
  hardcoreMode = signal(false);

  // Lobby stats for the selected mode (normal vs hardcore track separately).
  lobbyBestStreak = computed(() => this.hardcoreMode()
    ? this.profileStore.logoQuizHardcoreBestStreak()
    : this.profileStore.logoQuizBestStreak());
  lobbyAccuracy = computed<{ pct: number; correct: number; answered: number } | null>(() => {
    const hc = this.hardcoreMode();
    const answered = hc ? this.profileStore.logoQuizHardcoreAnswered() : this.profileStore.logoQuizAnswered();
    if (answered <= 0) return null;
    const correct = hc ? this.profileStore.logoQuizHardcoreCorrect() : this.profileStore.logoQuizNormalCorrect();
    return { pct: Math.round((correct / answered) * 100), correct, answered };
  });

  // ── Streak saver (normal mode) ──────────────────────────────────────────
  /** Offer from the answer response; non-null while the sheet is open. While
   *  open, no next question starts and no answer is submitted — the next
   *  answer closes the save window on the server. */
  streakSave = signal<LogoStreakSaveOffer | null>(null);
  savingStreak = signal(false);
  earningPoints = signal(false);
  /** Server said insufficient_points — trust it over a possibly stale balance. */
  private pointsShort = signal(false);
  readonly pointsBalance = this.profileStore.stepOvrPoints;
  streakSaveNeedsPoints = computed(() => {
    const offer = this.streakSave();
    return !!offer && (this.pointsShort() || this.pointsBalance() < offer.cost);
  });
  /** Cheapest Points pack with store metadata (native only; empty on web). */
  streakSavePack = computed(() =>
    this.iap.products().find((p) => p.type === 'consumable' && !!p.price) ?? null);
  streakSaveLine = computed<string>(() => {
    const offer = this.streakSave();
    if (!offer) return '';
    // Percentile only ever comes from the server (null below its data threshold).
    if (typeof offer.beats_percent === 'number') {
      return `That run beats ${offer.beats_percent}% of players.`;
    }
    // Includes this run: a declined save earlier in the run may already have set a higher best.
    const best = this.bestToBeat();
    if (offer.lost_streak >= best) return 'Your best run yet.';
    const gap = best - offer.lost_streak;
    return `${gap} short of your best (${best} in a row).`;
  });

  // ─── Anonymous (signed-out) solo play ─────────────────────────────────
  // Anon users get the 300-logo free pool, recycled. No ELO, no leaderboard,
  // no achievements — purely client-side. The pool is fetched once via
  // GET /api/logo-quiz/anon-pool and shuffled per session.
  private anonPool = signal<LogoAnonPoolEntry[]>([]);
  /** Active shuffled order; rebuilt on session start and on recycle. */
  private anonOrder: number[] = [];
  private anonOrderIndex = 0;
  /** Currently-served anon entry — held so submitAnswer can validate locally. */
  private anonCurrent: LogoAnonPoolEntry | null = null;
  /** Sessions completed in this app run — used to nudge sign-up after the first. */
  anonSessionsCompleted = signal(0);
  isAnon = computed(() => !this.auth.isLoggedIn());

  // Hero emblem PNG per sub-mode. Hardcore solo gets the desaturated variant.
  // (Filenames: emblem_blue/red/gold use underscore; emblem-hardcore uses dash —
  // matches the actual files in /public.)
  emblemSrc = computed(() => {
    if (this.activeSubMode() === 'solo' && this.hardcoreMode()) return '/emblem-hardcore.png';
    if (this.activeSubMode() === 'duel') return '/emblem_red.png';
    if (this.activeSubMode() === 'royale') return '/emblem_gold.png';
    return '/emblem_blue.png';
  });

  // Royale drawer — replaces the old "route to /battle-royale" redirect so users pick
  // Create Private / Join Code right here. Team Logo Royale is invite-only (no Quick Join).
  private brStore = inject(BattleRoyaleStore);
  showRoyaleSheet = signal(false);
  royaleLoading = signal(false);
  royaleError = signal<string | null>(null);
  royaleInviteCode = signal('');
  openRoyaleSheet(): void { this.showRoyaleSheet.set(true); this.royaleError.set(null); }
  closeRoyaleSheet(): void { this.showRoyaleSheet.set(false); }
  async royaleCreatePrivate(): Promise<void> {
    this.royaleLoading.set(true);
    this.royaleError.set(null);
    const roomId = await this.brStore.createTeamLogoRoom();
    this.royaleLoading.set(false);
    if (roomId) {
      this.closeRoyaleSheet();
      this.router.navigate(['/battle-royale', roomId]);
    } else {
      this.royaleError.set(this.brStore.error() ?? 'Failed to create room');
    }
  }
  async royaleJoinByCode(): Promise<void> {
    const code = this.royaleInviteCode().trim().toUpperCase();
    if (!code) return;
    this.royaleLoading.set(true);
    this.royaleError.set(null);
    const roomId = await this.brStore.joinByCode(code);
    this.royaleLoading.set(false);
    if (roomId) {
      this.closeRoyaleSheet();
      this.router.navigate(['/battle-royale', roomId]);
    } else {
      this.royaleError.set(this.brStore.error() ?? 'Failed to join room');
    }
  }

  // Sub-mode tabs — Solo stays on this page; Duel/Royale route away via routerLink on their CTAs.
  // URL (?tab=duel|royale) is the source of truth so deep-links and back/forward work.
  activeSubMode = signal<SubMode>('solo');
  private static readonly VALID_SUB_MODES: ReadonlyArray<SubMode> = ['solo', 'duel', 'royale'];
  private coerceSubMode(v: string | null | undefined): SubMode {
    return LogoQuizComponent.VALID_SUB_MODES.includes(v as SubMode) ? (v as SubMode) : 'solo';
  }
  setSubMode(id: string): void {
    const next = this.coerceSubMode(id);
    const previous = this.activeSubMode();
    this.trackSubModeSelection(next, previous);
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { tab: next === 'solo' ? null : next },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  // Bridges the `select_content` events that used to fire from home rows
  // ('logo_duel' / 'team_logo_quiz') into the lobby's tab strip. Same event
  // name, same content_type, same item_id strings, so existing dashboards
  // keep working. Solo has no event on purpose: the hero card already fires
  // 'logo_quiz' and Solo is its default landing tab, so adding one here
  // would double-count. Dedup prevents tab-fidgeting noise. Deep-links bypass
  // this (the URL effect sets activeSubMode directly without calling
  // setSubMode), matching the pre-refactor behavior where deep-links to
  // /duel?mode=logo also never fired 'logo_duel' from home.
  private trackSubModeSelection(next: SubMode, previous: SubMode): void {
    if (next === previous) return;
    const itemId: string | null =
      next === 'duel'   ? 'logo_duel' :
      next === 'royale' ? 'team_logo_quiz' :
      null;
    if (!itemId) return;
    this.analytics.track('select_content', { content_type: 'game_mode', item_id: itemId });
  }
  readonly submodeTabs: SoTab[] = [
    { id: 'solo',   label: 'SOLO',   sublabel: 'Beat your streak', color: 'var(--color-accent)', controls: 'lq-panel-solo' },
    { id: 'duel',   label: 'DUEL',   sublabel: '1v1 ranked',   color: '#ef4444',             controls: 'lq-panel-duel' },
    { id: 'royale', label: 'ROYALE', sublabel: 'Up to 20',     color: 'var(--color-pro)',    controls: 'lq-panel-royale' },
  ];

  // Timer
  private timer = createGameTimer();
  timeLeft = this.timer.timeLeft;

  /**
   * Live typed-answer value bubbled from the body-logo text input. When the
   * timer fires with non-empty text here, `onTimeout` submits *that* string
   * instead of the bare `'TIMEOUT'` sentinel — mirrors the solo fix that
   * recovered a "Manchester City" answer lost to the local timer race.
   */
  private typedAnswer = signal('');

  // Computed
  accuracy = computed(() => {
    const q = this.questionsAnswered();
    return q === 0 ? 0 : Math.round((this.correctAnswers() / q) * 100);
  });

  /** Chrome mode label — `LOGO QUIZ · correct/answered`. Static `LOGO QUIZ`
   *  on the first question so the slash separator doesn't read as 0/0. */
  modeLabel = computed(() => {
    const answered = this.questionsAnswered();
    if (answered === 0) return 'LOGO QUIZ';
    return `LOGO QUIZ · ${this.correctAnswers()}/${answered}`;
  });

  /** Narrowed to the chrome's `Difficulty` union. Backend may return lowercase
   *  variants on legacy rows — normalize to uppercase before handing off. */
  chromeDifficulty = computed<Difficulty | null>(() => {
    const raw = this.currentQuestion()?.difficulty;
    if (!raw) return null;
    const up = raw.toUpperCase();
    return up === 'EASY' || up === 'MEDIUM' || up === 'HARD' ? up : null;
  });

  // ── Endscreen scoreboard inputs ─────────────────────────────────────────
  /** Wallclock ms when startPlaying() flipped the session into 'question'. null in idle/finished states. */
  private sessionStartedAt = signal<number | null>(null);
  /** Captured once on the phase → finished transition so the displayed time
   *  doesn't tick after the run is over. */
  private finalElapsedSec = signal(0);

  endConfig = computed<EndscreenConfig>(() => {
    // The logo quiz is unrated: everyone gets the flat, no-ELO endscreen.
    const newRecord = this.runBeatBest();
    return {
      mode: 'logo-solo',
      outcome: 'flat',
      correct: this.correctAnswers(),
      total: this.questionsAnswered(),
      timeLabel: this.formatTime(this.finalElapsedSec()),
      bestStreak: this.runBestStreak(),
      newRecord,
      feature: { kind: 'none' },
      contextLabel: 'Logo Quiz · Solo',
      headline: newRecord ? 'New record.' : 'Match complete.',
      subline: this.isAnon()
        ? 'Sign up to save your best streak.'
        : newRecord
          ? `Your new best: ${this.runBestStreak()} in a row.`
          : '',
    };
  });

  questionData = computed<QuestionData | null>(() => {
    const q = this.currentQuestion();
    if (!q) return null;
    return {
      question_id: q.id,
      category: 'LOGO_QUIZ',
      difficulty: q.difficulty,
      question_text: 'Identify this football club from its logo',
      image_url: q.image_url,
      points: q.difficulty === 'HARD' ? 30 : 10,
    };
  });

  constructor() {
    // Lobby = bottom nav visible + top nav bar visible. Other phases = hide both.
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

    // Endscreen — freeze the session clock the moment we transition to finished
    // so the displayed time doesn't tick after the run is over.
    effect(() => {
      if (this.phase() !== 'finished') return;
      const start = this.sessionStartedAt();
      if (start != null) {
        this.finalElapsedSec.set(Math.floor((Date.now() - start) / 1000));
      }
    });

    // URL → activeSubMode (single direction; setSubMode writes URL, this effect syncs state).
    // Fires on initial mount and on browser back/forward / deep-links.
    this.route.queryParamMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(params => {
        this.activeSubMode.set(this.coerceSubMode(params.get('tab')));
      });

    // Preload team names
    this.api.getTeamNames().pipe(takeUntilDestroyed(this.destroyRef)).subscribe(names => this.teamNames.set(names));
    // Initial idle load — same data path the PTR refresh re-uses.
    this.reloadIdleData();

    // PTR is meaningful only on the lobby/idle screen. Mid-quiz the gesture
    // would be a footgun (could swap data while a question is on screen).
    effect(() => {
      if (this.phase() === 'idle') {
        this.refreshSvc.register(() => this.reloadIdleData());
      } else {
        this.refreshSvc.unregister();
      }
    });

  }

  private async reloadIdleData(): Promise<void> {
    await Promise.allSettled([this.loadIdleProfile(), this.loadIdleLeaderboard()]);
  }

  private async loadIdleProfile(): Promise<void> {
    try { await this.profileStore.loadProfile(); } catch { /* anon or network */ }
    this.profileLoaded.set(true);
  }

  private async loadIdleLeaderboard(): Promise<void> {
    try {
      const res = await firstValueFrom(this.leaderboardApi.getMyLeaderboardEntries());
      this.duelStats.set(res.duelMe
        ? { rank: res.duelMe.rank, wins: res.duelMe.wins, games_played: res.duelMe.games_played }
        : null);
    } catch {
      /* ignore — skeleton clears in finally */
    } finally {
      this.leaderboardLoaded.set(true);
    }
  }

  toggleHardcore(): void {
    this.hardcoreMode.update(v => !v);
  }

  async reportQuestion(): Promise<void> {
    if (this.reportCooldown.disabled()) return;
    const q = this.currentQuestion();
    if (!q) return;

    this.reportCooldown.start();
    try {
      await firstValueFrom(this.gameApi.reportProblem({
        questionId: q.id,
        category: 'LOGO_QUIZ',
        difficulty: q.difficulty,
        points: q.difficulty === 'HARD' ? 30 : 10,
        questionText: 'Identify this football club from its logo',
        imageUrl: q.image_url,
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
    this.timer.destroy();
    this.reportCooldown.destroy();
    if (this.xpGainTimeout) clearTimeout(this.xpGainTimeout);
    this.shellUi.hideBottomNav.set(false);
    this.shellUi.showTopNavBar.set(false);
    this.refreshSvc.unregister();
  }

  async startPlaying(): Promise<void> {
    this.error.set(null);
    this.questionsAnswered.set(0);
    this.correctAnswers.set(0);
    this.currentStreak.set(0);
    this.runBestStreak.set(0);
    this.savedBestStreak.set(this.isAnon() ? 0 : this.lobbyBestStreak());
    this.newRecordFlash.set(false);
    this.recordAnnounced = false;
    this.streakSave.set(null);
    this.pointsShort.set(false);
    this.sessionRunId = this.newSessionRunId();
    this.powerRevealed.set(null);
    this.powerDoubleArmed.set(false);
    this.showPoolReminder.set(false);
    void this.powersStore.ensureLoaded();
    // Endscreen — start the session clock.
    this.sessionStartedAt.set(Date.now());
    this.analytics.track('game_mode_started', {
      mode: 'logo_quiz',
      hardcore: this.hardcoreMode(),
      anon: this.isAnon(),
    });
    if (this.isAnon()) {
      await this.startAnonSession();
      return;
    }
    await this.loadNextQuestion();
  }

  /**
   * Bootstrap an anonymous session: lazily load the 300-logo free pool, shuffle
   * the play order, and serve the first question. Pool is cached in the API
   * service (shareReplay) so subsequent sessions in the same app run skip the
   * network call.
   */
  private async startAnonSession(): Promise<void> {
    this.phase.set('loading');
    this.loading.set(true);
    try {
      let pool = this.anonPool();
      if (pool.length === 0) {
        pool = await firstValueFrom(this.api.getAnonPool());
        this.anonPool.set(pool);
      }
      if (pool.length === 0) {
        // No content to play — stay on the lobby, not the Full-Time endscreen.
        this.error.set('No logos available');
        this.phase.set('idle');
        this.toast.show('No logos available right now. Please try again.', 'error');
        return;
      }
      this.shuffleAnonOrder();
      this.serveNextAnonQuestion();
    } catch {
      this.error.set('Failed to load logos');
      this.phase.set('idle');
      this.toast.show('Could not start the quiz. Please try again.', 'error');
    } finally {
      this.loading.set(false);
    }
  }

  /** Fisher-Yates shuffle of the play-order indices. */
  private shuffleAnonOrder(): void {
    const pool = this.anonPool();
    this.anonOrder = pool.map((_, i) => i);
    for (let i = this.anonOrder.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.anonOrder[i], this.anonOrder[j]] = [this.anonOrder[j], this.anonOrder[i]];
    }
    this.anonOrderIndex = 0;
  }

  /** Serve the next anon question, recycling the pool when exhausted. */
  private serveNextAnonQuestion(): void {
    const pool = this.anonPool();
    if (pool.length === 0) {
      // No content to serve — return to the lobby rather than the endscreen.
      this.error.set('No logos available');
      this.phase.set('idle');
      this.toast.show('No logos available right now. Please try again.', 'error');
      return;
    }
    if (this.anonOrderIndex >= this.anonOrder.length) {
      this.shuffleAnonOrder();
    }
    const entry = pool[this.anonOrder[this.anonOrderIndex++]];
    this.anonCurrent = entry;
    const imageUrl = this.hardcoreMode() ? entry.hard_image_url : entry.image_url;
    this.powerRevealed.set(null);
    this.currentQuestion.set({
      id: entry.id,
      difficulty: this.hardcoreMode() ? 'HARD' : entry.difficulty,
      image_url: imageUrl,
    });
    this.revealing.set(false);
    this.revealResultData.set(null);
    this.typedAnswer.set('');
    this.phase.set('question');
    this.timer.start(QUESTION_TIME_SECONDS, () => void this.onTimeout());
  }

  /**
   * Server-side fuzzyMatch parity (LogoQuizService.fuzzyMatch): normalize both
   * sides (lowercase, NFD, strip diacritics, drop non-alphanumerics, trim) then
   * exact-match. Kept identical so anon validation matches authed validation.
   */
  private anonFuzzyMatch(submitted: string, correct: string): boolean {
    const normalize = (s: string): string =>
      s
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, '')
        .trim();
    const a = normalize(submitted);
    const b = normalize(correct);
    if (!a) return false;
    return a === b;
  }

  async loadNextQuestion(): Promise<void> {
    if (this.isAnon()) {
      this.serveNextAnonQuestion();
      return;
    }
    // First-time entry (no current question yet) is the only path that should
    // flip phase to 'loading' — that's when there is genuinely nothing to
    // show. Mid-session transitions go through nextQuestion() and never hit
    // this path.
    this.phase.set('loading');
    this.loading.set(true);
    this.revealing.set(false);
    this.revealResultData.set(null);

    try {
      const q = await this.fetchQuestion();
      this.powerRevealed.set(null);
      this.currentQuestion.set(q);
      this.typedAnswer.set('');
      this.phase.set('question');
      this.timer.start(QUESTION_TIME_SECONDS, () => void this.onTimeout());
    } catch (err: unknown) {
      // A fresh session that never loaded a single question must NOT land on the
      // Full-Time endscreen — that screen reports a *completed* run (it would show
      // a bogus 0/0). Return to the lobby and surface the failure so the player can
      // retry. (Mid-session next-question failures go through nextQuestion(), not
      // here.) Mirrors solo.ts, which routes a failed load back to 'idle'.
      const msg = (err as { error?: { message?: string } })?.error?.message
        ?? 'Could not start the quiz. Please try again.';
      this.error.set(msg);
      this.phase.set('idle');
      this.toast.show(msg, 'error');
    } finally {
      this.loading.set(false);
    }
  }

  private fetchQuestion(): Promise<LogoQuestionResponse> {
    const hc = this.hardcoreMode();
    const diff = hc ? 'HARD' : undefined;
    return firstValueFrom(this.api.getQuestion(diff, hc, this.sessionRunId));
  }

  /**
   * Warm the next question in the background while the user reads the reveal.
   * Authed-only — anon mode draws from a local pool and is already instant.
   */
  private async prefetchNextQuestion(): Promise<void> {
    if (this.isAnon()) return;
    if (this.prefetchedQuestion || this.prefetchInFlight) return;
    this.prefetchInFlight = true;
    try {
      this.prefetchedQuestion = await this.fetchQuestion();
    } catch {
      this.prefetchedQuestion = null;
    } finally {
      this.prefetchInFlight = false;
    }
  }

  private applyNextQuestion(q: LogoQuestionResponse): void {
    this.newRecordFlash.set(false);
    this.revealing.set(false);
    this.revealResultData.set(null);
    this.typedAnswer.set('');
    this.powerRevealed.set(null);
    this.currentQuestion.set(q);
    this.timer.start(QUESTION_TIME_SECONDS, () => void this.onTimeout());
  }

  async submitAnswer(answer: string): Promise<void> {
    const q = this.currentQuestion();
    // Re-entrancy guard: ignore taps while the reveal is up OR a submit is
    // already in flight (loading). The missing loading() check let a double-tap
    // fire two POSTs — the first won and deleted the served-at key, the second
    // 400'd as "unbound" against the now-missing key (see the Railway logs that
    // surfaced this bug, and recoverFromSubmitFailure below).
    if (!q || this.revealing() || this.loading() || this.streakSave()) return;
    this.timer.stop();

    if (this.isAnon()) {
      this.applyAnonAnswer(answer, false);
      return;
    }

    this.loading.set(true);
    try {
      const result = await firstValueFrom(
        this.api.submitAnswer(q.id, answer, false, this.hardcoreMode(), this.sessionRunId),
      );
      this.applyAnswerResult(result, answer);
    } catch (err: unknown) {
      await this.recoverFromSubmitFailure(err, false);
    } finally {
      this.loading.set(false);
    }
  }

  async onTimeout(): Promise<void> {
    const q = this.currentQuestion();
    // Bail if a submit is already in flight — the user beat the timer.
    if (!q || this.revealing() || this.loading() || this.streakSave()) return;
    this.timer.stop();

    // Auto-submit the text the user already typed instead of discarding it
    // with a bare 'TIMEOUT' sentinel. Falls back to TIMEOUT only when empty.
    const typed = this.typedAnswer().trim();
    const hasTyped = typed.length > 0;
    const payload = hasTyped ? typed : 'TIMEOUT';

    if (this.isAnon()) {
      this.applyAnonAnswer(hasTyped ? typed : undefined, true);
      return;
    }

    this.loading.set(true);
    try {
      const result = await firstValueFrom(
        this.api.submitAnswer(q.id, payload, true, this.hardcoreMode(), this.sessionRunId),
      );
      this.applyAnswerResult(result, hasTyped ? typed : undefined);
    } catch (err: unknown) {
      await this.recoverFromSubmitFailure(err, true);
    } finally {
      this.loading.set(false);
    }
  }

  /**
   * Recover from a failed answer submission instead of dead-ending the UI.
   *
   * The old `catch { this.error.set(...) }` left the quiz frozen: the reveal
   * never showed, the timer stayed stopped, `error` is rendered nowhere in the
   * question phase, and the submit button stayed enabled — so the player could
   * only re-tap (firing more failures) or quit. That is the "tap submit, the UI
   * doesn't respond" report. Two recovery paths:
   *
   *   • Unbound / session-expired 400 — the backend's served-at binding for
   *     this question is gone (key expired, or a replay after a prior success),
   *     so re-submitting THIS question can only 400 again. Skip to a fresh
   *     question rather than stranding the player. (Backend emits the
   *     `logo_answer_unbound_question` warning on this path.)
   *
   *   • Anything else (offline, 5xx, request aborted) — keep the question and
   *     the player's typed answer on screen and surface a retryable toast. The
   *     caller's `finally` clears `loading`, re-enabling the submit button, so
   *     the same tap retries once the blip clears. Timer is intentionally not
   *     re-armed (an offline auto-timeout would loop straight back here).
   */
  private async recoverFromSubmitFailure(err: unknown, timedOut: boolean): Promise<void> {
    const status = (err as { status?: number })?.status;
    const serverMsg =
      (err as { error?: { message?: string } })?.error?.message ?? '';
    const isUnbound =
      status === 400 && /not served|session expired/i.test(serverMsg);

    this.analytics.track('logo_answer_submit_failed', {
      status: status ?? 0,
      unbound: isUnbound,
      timed_out: timedOut,
      hardcore: this.hardcoreMode(),
    });

    if (isUnbound) {
      this.toast.show('That question expired. Loading a fresh one...', 'info');
      await this.nextQuestion();
      return;
    }

    this.toast.show(
      'Could not submit your answer. Check your connection and try again.',
      'error',
    );
  }

  onTypedAnswerChanged(value: string): void {
    this.typedAnswer.set(value);
  }

  /**
   * Anon-mode equivalent of applyAnswerResult — validates locally against the
   * cached pool entry, bumps session counters, and surfaces the standard
   * reveal payload. No backend calls; the streak is counted locally.
   */
  private applyAnonAnswer(userAnswer: string | undefined, timedOut: boolean): void {
    const entry = this.anonCurrent;
    if (!entry) return;
    // Validate regardless of the timeout flag — a late-but-correct answer
    // (user typed in time but the local timer fired just as they tapped
    // Submit) still counts. Mirrors the authed-mode + solo fix.
    const correct = userAnswer !== undefined && this.anonFuzzyMatch(userAnswer, entry.correct_answer);
    this.questionsAnswered.update(v => v + 1);
    if (correct) this.correctAnswers.update(v => v + 1);
    this.applyStreak(correct, undefined);
    this.revealResultData.set({
      correct,
      correct_answer: entry.correct_answer,
      user_answer: userAnswer,
      // A correct buzzer-beater is a plain correct answer — same downgrade
      // the backend applies (effectiveTimedOut = verdict && !correct).
      timed_out: (timedOut && !correct) || undefined,
      original_image_url: entry.original_image_url,
    });
    this.revealing.set(true);
    this.maybeShowPoolReminder();
  }

  /**
   * Streak bookkeeping shared by the authed and anon answer paths: the
   * server's count wins when present, otherwise count locally. Effects are
   * visual only (milestone burst, NEW RECORD once per run).
   */
  private applyStreak(correct: boolean, serverStreak: number | undefined, serverBest?: number): void {
    if (typeof serverStreak === 'number') this.currentStreak.set(serverStreak);
    else this.currentStreak.update(v => (correct ? v + 1 : 0));
    const streak = this.currentStreak();
    this.runBestStreak.update(v => Math.max(v, streak));
    // The run-start snapshot is 0 when the profile had not loaded yet. A server best above
    // this run's best is the real saved best, so a short streak can't announce a record.
    if (typeof serverBest === 'number' && serverBest > this.runBestStreak()) {
      this.savedBestStreak.update(v => Math.max(v, serverBest));
    }
    if (correct && isStreakMilestone(streak)) this.particles.burst();
    if (!this.recordAnnounced && this.runBeatBest()) {
      this.recordAnnounced = true;
      this.newRecordFlash.set(true);
    }
  }

  /**
   * Shared post-answer pipeline for both submitAnswer and onTimeout.
   * Updates counters, streak, reveal data, and surfaces the streak saver.
   */
  private applyAnswerResult(result: LogoAnswerResponse, userAnswer: string | undefined): void {
    this.questionsAnswered.update(v => v + 1);
    if (result.correct) this.correctAnswers.update(v => v + 1);
    this.applyStreak(result.correct, result.streak, result.best_streak);
    if ((result.streak_bonus_xp ?? 0) > 0) {
      this.lastXpGain.set(result.streak_bonus_xp!);
      if (this.xpGainTimeout) clearTimeout(this.xpGainTimeout);
      this.xpGainTimeout = setTimeout(() => this.lastXpGain.set(null), 1500);
    }

    // No elo_change / elo_after: the logo quiz is unrated, so the reveal shows no ELO line.
    this.revealResultData.set({
      correct: result.correct,
      correct_answer: result.correct_answer,
      user_answer: userAnswer,
      // Server verdict, not the local flag: a timed-out auto-submit whose
      // typed text was correct comes back timed_out=false (graded on merit).
      timed_out: result.timed_out || undefined,
      // Revealed by the server only on the POST /answer response — it is
      // intentionally absent from the pre-answer GET /question payload.
      original_image_url: result.original_image_url,
    });
    this.revealing.set(true);
    if (result.streak_save) {
      this.pointsShort.set(false);
      this.streakSave.set(result.streak_save);
      this.analytics.track('logo_streak_save_offered', {
        lost_streak: result.streak_save.lost_streak,
        cost: result.streak_save.cost,
        has_percentile: typeof result.streak_save.beats_percent === 'number',
      });
    } else {
      // One sheet at a time — the saver wins the rare answer where both fire.
      this.maybeShowPoolReminder();
    }
    // Warm the next question while the user reads the reveal — authed path
    // only; anon serves from a local pool and is already instant.
    void this.prefetchNextQuestion();
  }

  /**
   * Surface the free-pool reminder sheet on every POOL_REMINDER_EVERY-th
   * answered logo of the session (20, 40, 60…). Runs during the reveal, so the
   * question clock is already stopped — dismissing it costs the player nothing.
   */
  private maybeShowPoolReminder(): void {
    if (this.proService.isPro()) return;
    const answered = this.questionsAnswered();
    if (answered === 0 || answered % POOL_REMINDER_EVERY !== 0) return;
    this.showPoolReminder.set(true);
    this.analytics.track('logo_pool_reminder_shown', {
      answered,
      pool_size: FREE_LOGO_POOL_SIZE,
      anon: this.isAnon(),
    });
  }

  dismissPoolReminder(): void {
    this.showPoolReminder.set(false);
  }

  /** Reminder CTA: anon players can't buy Pro, so they go to sign-in first. */
  poolReminderGoPro(): void {
    this.showPoolReminder.set(false);
    this.analytics.track('logo_pool_reminder_cta', { anon: this.isAnon() });
    if (this.isAnon()) {
      void this.router.navigate(['/login']);
      return;
    }
    this.openProUpgrade();
  }

  /** "Keep streak": spend Points server-side, or earn them in place when short. */
  async keepStreak(): Promise<void> {
    const offer = this.streakSave();
    if (!offer || this.savingStreak() || this.earningPoints()) return;
    if (this.streakSaveNeedsPoints()) {
      await this.earnPointsForSave(offer.cost);
      return;
    }
    this.savingStreak.set(true);
    try {
      const res = await firstValueFrom(this.api.saveStreak(this.sessionRunId));
      this.currentStreak.set(res.streak);
      this.runBestStreak.update(v => Math.max(v, res.streak));
      this.streakSave.set(null);
      this.analytics.track('points_spent', { sink: 'streak_save', amount: offer.cost });
      void this.profileStore.refresh();
    } catch (err: unknown) {
      const code = (err as { error?: { error?: string } })?.error?.error;
      if (code === 'no_streak_to_save') {
        this.streakSave.set(null);
      } else if (code === 'insufficient_points') {
        this.pointsShort.set(true);
        void this.profileStore.refresh();
      } else {
        this.toast.show("Couldn't keep your streak. Please try again.", 'error');
      }
    } finally {
      this.savingStreak.set(false);
    }
  }

  /**
   * "Get Points" without leaving the screen (leaving ends the run): the
   * rewarded-ad flow the upgrade modal uses — +Points land via the async SSV
   * callback, so poll the profile — then the sheet offers Keep again.
   */
  private async earnPointsForSave(cost: number): Promise<void> {
    this.earningPoints.set(true);
    try {
      // An earlier ad's credit may have landed after its poll window: offer Keep, not another ad.
      if (!this.pointsShort()) {
        await this.profileStore.refresh();
        if (this.pointsBalance() >= cost) return;
      }
      const baseline = this.pointsBalance();
      const watched = await this.adService.showRewardedAd('points_topup', {
        ssvUserId: this.auth.user()?.id,
      });
      if (!watched) {
        this.toast.show('No ad available right now. Please try again.', 'error');
        return;
      }
      this.analytics.track('rewarded_grant_requested', { reward: 'points_topup', surface: 'logo_streak_save' });
      const credited = await this.profileStore.awaitPointsIncrease(baseline);
      // The server is the judge: a 409 insufficient_points flips this back.
      this.pointsShort.set(false);
      if (!credited) this.toast.show('Points are on the way — try again in a moment.', 'info');
    } catch {
      this.toast.show("Couldn't apply the reward. Please try again.", 'error');
    } finally {
      this.earningPoints.set(false);
    }
  }

  /** Points pack purchase in place (native store; credited server-side, which refreshes the balance). */
  async buyPackForSave(productId: string): Promise<void> {
    if (this.earningPoints()) return;
    this.earningPoints.set(true);
    try {
      await this.iap.purchasePointsPack(productId);
      this.pointsShort.set(false);
    } catch {
      this.toast.show("Purchase didn't complete. Please try again.", 'error');
    } finally {
      this.earningPoints.set(false);
    }
  }

  declineStreakSave(): void {
    if (this.savingStreak() || this.earningPoints()) return;
    const offer = this.streakSave();
    this.streakSave.set(null);
    if (offer) this.analytics.track('logo_streak_save_declined', { lost_streak: offer.lost_streak });
  }

  openProUpgrade(): void {
    // 'logo' context tailors the upgrade modal's title/pitch to the logo quiz.
    this.proService.triggerContext.set('logo');
    this.proService.showUpgradeModal.set(true);
  }

  async nextQuestion(): Promise<void> {
    // The streak saver is open: the next answer would close its save window.
    if (this.streakSave()) return;
    // Anon: serve from local pool, instant.
    if (this.isAnon()) {
      this.serveNextAnonQuestion();
      return;
    }
    // Fast path: prefetch is ready → swap synchronously. No phase flip, no
    // unmounting of the session header or game-question chrome.
    if (this.prefetchedQuestion) {
      const q = this.prefetchedQuestion;
      this.prefetchedQuestion = null;
      this.applyNextQuestion(q);
      return;
    }
    // Slow path: prefetch hadn't returned yet. Stay on phase='question',
    // flip loadingNext so the body's hero area can show a scoped spinner.
    this.loadingNext.set(true);
    try {
      const q = await this.fetchQuestion();
      this.applyNextQuestion(q);
    } catch (err: unknown) {
      const msg = (err as { error?: { message?: string } })?.error?.message
        ?? 'No more questions available';
      this.error.set(msg);
      this.phase.set('finished');
    } finally {
      this.loadingNext.set(false);
    }
  }

  async endSession(): Promise<void> {
    this.timer.stop();
    this.phase.set('finished');
    this.analytics.track('session_ended', {
      mode: 'logo_quiz',
      hardcore: this.hardcoreMode(),
      total_questions: this.questionsAnswered(),
      accuracy: this.accuracy(),
      max_streak: this.runBestStreak(),
      anon: this.isAnon(),
    });
    if (this.isAnon()) {
      this.anonSessionsCompleted.update(v => v + 1);
    }
    if (this.auth.user()) {
      // Lobby best streak + accuracy pick up this run on return.
      void this.profileStore.refresh();
      this.api.checkAchievements(
        this.correctAnswers(),
        this.questionsAnswered(),
        0, // unrated: no ELO delta
        this.sessionRunId,
      )
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (res) => {
            if (res.newly_unlocked?.length) {
              this.achievementUnlock.show(res.newly_unlocked);
            }
          },
        });
    }
  }

  resetToIdle(): void {
    this.phase.set('idle');
    this.powerRevealed.set(null);
    this.currentQuestion.set(null);
    this.prefetchedQuestion = null;
    this.error.set(null);
    this.streakSave.set(null);
    this.sessionStartedAt.set(null);
    this.finalElapsedSec.set(0);
  }

  formatTime(s: number): string {
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  async shareResult(): Promise<void> {
    const text = `${this.runBestStreak()} in a row · ${this.correctAnswers()}/${this.questionsAnswered()} · Stepover Logo Quiz`;
    try {
      if (navigator.share) {
        await navigator.share({ text });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        this.toast.show?.('Copied to clipboard');
      }
    } catch {
      /* user cancelled / unsupported — no-op */
    }
  }

  goHome(): void {
    this.timer.stop();
    // Use the Location service rather than window.history.back() — keeps the
    // SPA's router state coherent (e.g., scroll restoration, view-transition
    // hooks).
    this.location.back();
  }

}
