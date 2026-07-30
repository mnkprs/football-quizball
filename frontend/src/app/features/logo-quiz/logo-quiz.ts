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
import { DecimalPipe, UpperCasePipe, PercentPipe, Location } from '@angular/common';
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
import { LogoQuizApiService, type LogoQuestionResponse, type LogoAnonPoolEntry } from '../../core/logo-quiz-api.service';
import { LogoShowcaseService } from '../../core/logo-showcase.service';
import { LeaderboardApiService } from '../../core/leaderboard-api.service';
import { AchievementUnlockService } from '../../core/achievement-unlock.service';
import { AuthService } from '../../core/auth.service';
import { GameApiService } from '../../core/game-api.service';
import { LanguageService } from '../../core/language.service';
import { ProfileStore } from '../../core/profile-store.service';
import { getEloTier, nextTierThreshold, type EloTier, type EloTierId } from '../../core/elo-tier';
import { EndscreenScoreboardComponent } from '../../shared/endscreen-scoreboard/endscreen-scoreboard';
import { deriveOutcome } from '../../shared/endscreen-scoreboard/endscreen-outcome';
import type { EndscreenConfig } from '../../shared/endscreen-scoreboard/endscreen-scoreboard.types';
import { TierPromotionService } from '../../core/tier-promotion.service';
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

@Component({
  selector: 'app-logo-quiz',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    FormsModule,
    DecimalPipe,
    PercentPipe,
    UpperCasePipe,
    GameQuestionComponent,
    QuestionChromeComponent,
    StatCellComponent,
    SoTabStripComponent,
    SoButtonComponent,
    SoChipComponent,
    SoToggleComponent,
    EndscreenScoreboardComponent,
    PowerBarComponent,
  ],
  templateUrl: './logo-quiz.html',
  styleUrl: './logo-quiz.css',
})
export class LogoQuizComponent implements OnDestroy {
  private api = inject(LogoQuizApiService);
  private showcase = inject(LogoShowcaseService);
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
  private tierPromotion = inject(TierPromotionService);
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
  currentElo = signal(1000);
  startElo = signal(1000);
  questionsAnswered = signal(0);
  correctAnswers = signal(0);
  /** Consecutive-correct streak — resets on a wrong/timed-out answer. Drives the
   *  chrome's right-side stat cell during the question phase. */
  currentStreak = signal(0);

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

  // Rank
  myRank = signal<number | null>(null);
  private normalRank = signal<number | null>(null);
  private hardcoreRank = signal<number | null>(null);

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

  // Mastery upsell. Cached at startup — read on every answer otherwise.
  showMasteryUpsell = signal(false);
  private readonly MASTERY_DISMISSED_KEY = 'logo_mastery_upsell_dismissed';
  private masteryDismissed = signal(false);

  // Hardcore mode
  hardcoreMode = signal(false);

  // ─── Anonymous (signed-out) solo play ─────────────────────────────────
  // Anon users get the 100-logo free pool, recycled. No ELO, no leaderboard,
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

  // ─── Bonus-logo showcase (one-shot, UNRANKED, logged-in) ──────────────
  // After a rewarded ad unlocks +N logos, the user is auto-dropped into a finite
  // session of exactly those logos (play once → finished). It behaves like the
  // anon flow (local pool, local validation, no network) BUT the player IS logged
  // in — so auth-gated logic must NOT treat it as a ranked session. No ELO, no
  // streak/StepOvr-points/XP, no achievements, no logo_solo summary (see the
  // endSession guard + the flat endConfig below). The +N logos still widen the
  // ranked pool via logo_bonus_count (handled server-side) — the showcase is an
  // additive reveal, not a replacement for ranked play.
  showcaseMode = signal(false);
  private showcasePool: LogoAnonPoolEntry[] = [];
  private showcaseIndex = 0;
  /** True for any locally-served, unranked session (anon OR bonus showcase). */
  isLocalSession = computed(() => this.isAnon() || this.showcaseMode());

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
    { id: 'solo',   label: 'SOLO',   sublabel: 'Climb ladder', color: 'var(--color-accent)', controls: 'lq-panel-solo' },
    { id: 'duel',   label: 'DUEL',   sublabel: '1v1 ranked',   color: '#ef4444',             controls: 'lq-panel-duel' },
    { id: 'royale', label: 'ROYALE', sublabel: 'Up to 20',     color: 'var(--color-pro)',    controls: 'lq-panel-royale' },
  ];

  private previousTier = signal<string>('');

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
  eloTier = computed<EloTier>(() => getEloTier(this.currentElo()));

  accuracy = computed(() => {
    const q = this.questionsAnswered();
    return q === 0 ? 0 : Math.round((this.correctAnswers() / q) * 100);
  });

  eloDelta = computed(() => this.currentElo() - this.startElo());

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
  /** Set by checkTierPromotion when tier flips up; cleared on resetToIdle. */
  justPromotedTo = signal<EloTierId | null>(null);
  justDemotedTo = signal<EloTierId | null>(null);

  endConfig = computed<EndscreenConfig>(() => {
    const showcase = this.showcaseMode();
    // "ranked" = a real, ELO-bearing session. Both anon (signed-out) and the
    // bonus showcase (signed-in but UNRANKED) render the flat, no-ELO endscreen:
    // forcing 'flat' avoids camera flashes / win-confetti driven by a delta that
    // isn't real, and the copy override below sets context-appropriate messaging.
    const ranked = this.auth.isLoggedIn() && !showcase;
    return {
      mode: 'logo-solo',
      outcome: ranked
        ? deriveOutcome({
            eloDelta: this.eloDelta(),
            promotedTo: this.justPromotedTo(),
            demotedTo: this.justDemotedTo(),
          })
        : 'flat',
      eloFrom: ranked ? this.startElo() : undefined,
      eloTo: ranked ? this.currentElo() : undefined,
      tierFrom: ranked ? getEloTier(this.startElo()) : undefined,
      tierTo: ranked ? this.eloTier() : undefined,
      nextTierAt: ranked ? nextTierThreshold(this.currentElo()) : undefined,
      correct: this.correctAnswers(),
      total: this.questionsAnswered(),
      timeLabel: this.formatTime(this.finalElapsedSec()),
      feature: { kind: 'none' },
      contextLabel: showcase ? 'Logo Quiz · Bonus' : 'Logo Quiz · Solo',
      ...(ranked
        ? {}
        : showcase
          ? {
              headline: 'Bonus logos unlocked!',
              subline: "They're now in your pool — play Solo to climb the ladder.",
            }
          : {
              headline: 'Match complete.',
              subline: 'Sign up to track ELO and climb the ladder.',
            }),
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
    // Cache localStorage read once at startup. Wrapped in try/catch because
    // Capacitor private mode / iframes can throw on access.
    try {
      this.masteryDismissed.set(localStorage.getItem(this.MASTERY_DISMISSED_KEY) === 'true');
    } catch { /* ignore */ }

    // Lobby = bottom nav visible + top nav bar visible. Other phases = hide both.
    effect(() => {
      const inLobby = this.phase() === 'idle';
      this.shellUi.hideBottomNav.set(!inLobby);
      this.shellUi.showTopNavBar.set(inLobby);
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

    // Auto-launch the bonus-logo showcase when the upgrade modal hands off a
    // freshly-unlocked pool. The consume/start writes run in a microtask so we
    // never mutate signals inside the reactive read (and the null reset makes the
    // effect idempotent — it won't relaunch the same pool).
    effect(() => {
      const pool = this.showcase.pendingShowcasePool();
      if (!pool || pool.length === 0) return;
      queueMicrotask(() => {
        if (this.showcase.pendingShowcasePool() !== pool) return;
        this.showcase.pendingShowcasePool.set(null);
        void this.startShowcaseSession(pool);
      });
    });
  }

  private async reloadIdleData(): Promise<void> {
    await Promise.allSettled([this.loadIdleProfile(), this.loadIdleLeaderboard()]);
  }

  private async loadIdleProfile(): Promise<void> {
    try { await this.profileStore.loadProfile(); } catch { /* anon or network */ }
    const elo = this.hardcoreMode()
      ? this.profileStore.logoQuizHardcoreElo()
      : this.profileStore.logoQuizElo();
    this.currentElo.set(elo);
    this.startElo.set(elo);
    this.profileLoaded.set(true);
  }

  private async loadIdleLeaderboard(): Promise<void> {
    try {
      const res = await firstValueFrom(this.leaderboardApi.getMyLeaderboardEntries());
      this.normalRank.set(res.logoQuizMe?.rank ?? null);
      this.hardcoreRank.set(res.logoQuizHardcoreMe?.rank ?? null);
      this.myRank.set(this.hardcoreMode() ? this.hardcoreRank() : this.normalRank());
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
    const isHardcore = this.hardcoreMode();
    // Switch displayed ELO and rank to the correct track
    const elo = isHardcore
      ? this.profileStore.logoQuizHardcoreElo()
      : this.profileStore.logoQuizElo();
    this.currentElo.set(elo);
    this.startElo.set(elo);
    this.myRank.set(isHardcore ? this.hardcoreRank() : this.normalRank());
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
    void this.adService.hideBanner();
    this.shellUi.hideBottomNav.set(false);
    this.shellUi.showTopNavBar.set(false);
    this.refreshSvc.unregister();
  }

  async startPlaying(): Promise<void> {
    this.adService.onGameStart();
    void this.adService.hideBanner(); // tear down any end-screen banner before a new game
    this.error.set(null);
    this.questionsAnswered.set(0);
    this.correctAnswers.set(0);
    this.currentStreak.set(0);
    this.sessionRunId = this.newSessionRunId();
    this.powerRevealed.set(null);
    this.powerDoubleArmed.set(false);
    void this.powersStore.ensureLoaded();
    this.previousTier.set(this.eloTier().tier);
    // Endscreen — start the session clock and clear any prior tier-change flags
    // from the previous run.
    this.sessionStartedAt.set(Date.now());
    this.justPromotedTo.set(null);
    this.justDemotedTo.set(null);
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
   * Bootstrap an anonymous session: lazily load the 100-logo free pool, shuffle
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
   * Launch a one-shot, UNRANKED showcase of the just-unlocked bonus logos.
   * Plays each logo once (no recycle), tracks NO ELO / streak / StepOvr-points /
   * XP / achievements (see the endSession + endConfig guards), then ends. Reuses
   * the anon validation slot (anonCurrent + applyAnonAnswer) since the gameplay is
   * identical — only the session bookkeeping differs.
   */
  private async startShowcaseSession(pool: LogoAnonPoolEntry[]): Promise<void> {
    if (pool.length === 0) return;
    this.adService.onGameStart();
    void this.adService.hideBanner();
    this.error.set(null);
    this.showcaseMode.set(true);
    this.showcasePool = pool;
    this.showcaseIndex = 0;
    // Clear the ranked mastery upsell so its "you've outgrown the free pool"
    // copy can't leak onto a showcase reveal (its Upgrade button would otherwise
    // re-trigger this very flow). Do NOT mutate hardcoreMode here: the band
    // always carries the easy crest (entry.image_url), so the showcase renders
    // correctly regardless — and writing the shared lobby toggle would silently
    // corrupt the user's ranked ELO track when the showcase exits.
    this.showMasteryUpsell.set(false);
    this.questionsAnswered.set(0);
    this.correctAnswers.set(0);
    this.currentStreak.set(0);
    this.sessionStartedAt.set(Date.now());
    this.justPromotedTo.set(null);
    this.justDemotedTo.set(null);
    this.analytics.track('game_mode_started', {
      mode: 'logo_quiz',
      showcase: true,
      count: pool.length,
    });
    this.serveNextShowcaseQuestion();
  }

  /**
   * Serve the next showcase logo. Finite: once the pool is exhausted the session
   * ends (→ finished endscreen) instead of recycling like the anon pool.
   */
  private serveNextShowcaseQuestion(): void {
    if (this.showcaseIndex >= this.showcasePool.length) {
      void this.endSession();
      return;
    }
    const entry = this.showcasePool[this.showcaseIndex++];
    this.anonCurrent = entry; // reuse the local-validation slot (applyAnonAnswer)
    this.powerRevealed.set(null);
    this.currentQuestion.set({
      id: entry.id,
      difficulty: entry.difficulty,
      image_url: entry.image_url,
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
    return firstValueFrom(this.api.getQuestion(diff, hc));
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
    if (!q || this.revealing() || this.loading()) return;
    this.timer.stop();

    if (this.isLocalSession()) {
      this.applyAnonAnswer(answer, false);
      await this.adService.onAnswerSubmitted();
      return;
    }

    this.loading.set(true);
    try {
      const result = await firstValueFrom(
        this.api.submitAnswer(q.id, answer, false, this.hardcoreMode()),
      );
      this.applyAnswerResult(result, answer, false);
      await this.adService.onAnswerSubmitted();
    } catch (err: unknown) {
      await this.recoverFromSubmitFailure(err, false);
    } finally {
      this.loading.set(false);
    }
  }

  async onTimeout(): Promise<void> {
    const q = this.currentQuestion();
    // Bail if a submit is already in flight — the user beat the timer.
    if (!q || this.revealing() || this.loading()) return;
    this.timer.stop();

    // Auto-submit the text the user already typed instead of discarding it
    // with a bare 'TIMEOUT' sentinel. Falls back to TIMEOUT only when empty.
    const typed = this.typedAnswer().trim();
    const hasTyped = typed.length > 0;
    const payload = hasTyped ? typed : 'TIMEOUT';

    if (this.isLocalSession()) {
      this.applyAnonAnswer(hasTyped ? typed : undefined, true);
      return;
    }

    this.loading.set(true);
    try {
      const result = await firstValueFrom(
        this.api.submitAnswer(q.id, payload, true, this.hardcoreMode()),
      );
      this.applyAnswerResult(result, hasTyped ? typed : undefined, true);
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
   * reveal payload (no ELO fields). No backend calls, no animations tied to
   * tier promotion (anon has no ELO).
   */
  private applyAnonAnswer(userAnswer: string | undefined, timedOut: boolean): void {
    const entry = this.anonCurrent;
    if (!entry) return;
    // Validate regardless of the timeout flag — a late-but-correct answer
    // (user typed in time but the local timer fired just as they tapped
    // Submit) still counts. Mirrors the authed-mode + solo fix.
    const correct = userAnswer !== undefined && this.anonFuzzyMatch(userAnswer, entry.correct_answer);
    this.questionsAnswered.update(v => v + 1);
    if (correct) {
      this.correctAnswers.update(v => v + 1);
      this.currentStreak.update(v => v + 1);
    } else {
      this.currentStreak.set(0);
    }
    this.revealResultData.set({
      correct,
      correct_answer: entry.correct_answer,
      user_answer: userAnswer,
      timed_out: timedOut || undefined,
      elo_change: 0,
      elo_after: 0,
      original_image_url: entry.original_image_url,
    });
    this.revealing.set(true);
  }

  /**
   * Shared post-answer pipeline for both submitAnswer and onTimeout.
   * Updates counters, ELO, reveal data, fires animations, and surfaces the
   * mastery upsell if the backend signals the ELO is capped.
   */
  private applyAnswerResult(
    result: Awaited<ReturnType<LogoQuizApiService['submitAnswer']> extends import('rxjs').Observable<infer R> ? R : never>,
    userAnswer: string | undefined,
    timedOut: boolean,
  ): void {
    this.questionsAnswered.update(v => v + 1);
    if (result.correct) {
      this.correctAnswers.update(v => v + 1);
      this.currentStreak.update(v => v + 1);
    } else {
      this.currentStreak.set(0);
    }
    this.currentElo.set(result.elo_after);

    this.revealResultData.set({
      correct: result.correct,
      correct_answer: result.correct_answer,
      user_answer: userAnswer,
      timed_out: timedOut || undefined,
      elo_change: result.elo_change,
      elo_after: result.elo_after,
      // Revealed by the server only on the POST /answer response — it is
      // intentionally absent from the pre-answer GET /question payload.
      original_image_url: result.original_image_url,
    });
    this.revealing.set(true);
    this.checkTierPromotion();
    // Free-tier upsell: fires the first time a non-pro user crosses out of
    // Sunday League (≥750 ELO / Academy tier+). One-shot per user via
    // localStorage. Pro users + already-dismissed users skip.
    if (!this.proService.isPro() && !this.masteryDismissed()) {
      const prevTier = getEloTier(result.elo_before).tier;
      const newTier = getEloTier(result.elo_after).tier;
      if (prevTier === 'sunday_league' && newTier !== 'sunday_league') {
        this.showMasteryUpsell.set(true);
      }
    }
    // Warm the next question while the user reads the reveal — authed path
    // only; anon serves from a local pool and is already instant.
    void this.prefetchNextQuestion();
  }

  dismissMasteryUpsell(): void {
    try { localStorage.setItem(this.MASTERY_DISMISSED_KEY, 'true'); } catch { /* ignore */ }
    this.masteryDismissed.set(true);
    this.showMasteryUpsell.set(false);
  }

  openProUpgrade(): void {
    // 'logo' context surfaces the "watch an ad for +10 logos" rewarded CTA in
    // the upgrade modal alongside the Pro pitch.
    this.proService.triggerContext.set('logo');
    this.proService.showUpgradeModal.set(true);
  }

  async nextQuestion(): Promise<void> {
    // Showcase: finite local pool — advance to the next bonus logo or finish.
    if (this.showcaseMode()) {
      this.serveNextShowcaseQuestion();
      return;
    }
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
      elo_delta: this.eloDelta(),
      anon: this.isAnon(),
      showcase: this.showcaseMode(),
    });
    if (this.isAnon()) {
      this.anonSessionsCompleted.update(v => v + 1);
    }
    await this.adService.onGameEnd();
    // End-screen banner after the (gated) interstitial resolves; before
    // markFirstSessionComplete() so the first session stays fully ad-free.
    void this.adService.showEndScreenBanner();
    this.adService.markFirstSessionComplete();
    // Showcase is UNRANKED: skip the entire end-of-session earn pipeline.
    // checkAchievements() → updateDailyStreak() auto-claims +10 StepOvr Points
    // (and awards XP / achievements / inserts a logo_solo summary) — none of
    // which a freebie bonus-logo reveal should ever trigger.
    if (this.auth.user() && !this.showcaseMode()) {
      this.api.checkAchievements(
        this.correctAnswers(),
        this.questionsAnswered(),
        this.eloDelta(),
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

  /** Fires the shared TierPromotionOverlay (see app.html) when an answer
   *  crosses an ELO tier boundary, and records the direction so the endscreen
   *  ribbon can replay it. Called on every answer regardless of correctness —
   *  a wrong answer that costs ELO can still trigger a demotion ribbon. */
  private checkTierPromotion(): void {
    const newTier = this.eloTier();
    const prev = this.previousTier();
    if (prev && newTier.tier !== prev) {
      const eloGained = this.currentElo() - this.startElo();
      this.tierPromotion.show(newTier, Math.max(1, eloGained));
      if (this.currentElo() >= this.startElo()) {
        this.justPromotedTo.set(newTier.tier);
      } else {
        this.justDemotedTo.set(newTier.tier);
      }
    }
    this.previousTier.set(newTier.tier);
  }

  resetToIdle(): void {
    this.phase.set('idle');
    void this.adService.hideBanner();
    this.powerRevealed.set(null);
    this.currentQuestion.set(null);
    this.prefetchedQuestion = null;
    this.error.set(null);
    // Sync startElo with currentElo for accurate delta on next session
    this.startElo.set(this.currentElo());
    this.sessionStartedAt.set(null);
    this.finalElapsedSec.set(0);
    this.justPromotedTo.set(null);
    this.justDemotedTo.set(null);
    // Clear any bonus-showcase state so the next session is a normal ranked run.
    this.showcaseMode.set(false);
    this.showcasePool = [];
    this.showcaseIndex = 0;
  }

  formatTime(s: number): string {
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  async shareResult(): Promise<void> {
    const text = `${this.currentElo()} ELO · ${this.correctAnswers()}/${this.questionsAnswered()} · StepOver Logo Quiz`;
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
