import {
  Component,
  inject,
  OnInit,
  OnDestroy,
  signal,
  computed,
  ChangeDetectionStrategy,
  effect,
} from '@angular/core';
import { CommonModule, NgOptimizedImage } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DestroyRef } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { DuelStore } from './duel.store';
import { AdService } from '../../core/ad.service';
import { ProService } from '../../core/pro.service';
import { AnalyticsService } from '../../core/analytics.service';
import { ShareService } from '../../core/share.service';
import { LogoQuizApiService } from '../../core/logo-quiz-api.service';
import { GameApiService } from '../../core/game-api.service';
import { createReportCooldown } from '../../core/report-cooldown';
import { TeamLogosService } from '../../core/team-logos.service';
import { LeaderboardApiService } from '../../core/leaderboard-api.service';
import { AuthService } from '../../core/auth.service';
import { AnswerFlashComponent } from '../../shared/answer-flash/answer-flash';
import {
  GameQuestionComponent,
  type PlayerInfo,
  type QuestionData,
} from '../../shared/game-question/game-question';
import {
  QuestionChromeComponent,
  ScoreCellComponent,
  EloCellComponent,
  AvatarScoreCellComponent,
} from '../../shared/question-chrome';
import { EndscreenScoreboardComponent } from '../../shared/endscreen-scoreboard/endscreen-scoreboard';
import type {
  EndscreenConfig,
  EndscreenOutcome,
} from '../../shared/endscreen-scoreboard/endscreen-scoreboard.types';
import { getEloTier, nextTierThreshold, type EloTier } from '../../core/elo-tier';
import { ToastService } from '../../core/toast.service';
import { PowerBarComponent } from '../../shared/power-bar/power-bar';
import type { DuelPowerKey } from './duel-api.service';
import type { PowerKey } from '../../core/powers-api.service';

/** Seconds to wait before a bot is guaranteed to be matched. */
const BOT_MATCH_THRESHOLD = 30;
/** Local clock-tick cadence for re-evaluating the derived countdown. */
const CLOCK_TICK_INTERVAL_MS = 250;
/** How long the queue-elapsed seconds counter ticks. */
const QUEUE_TICK_INTERVAL_MS = 1_000;
/** Duration of the wrong-answer red shake feedback. */
const WRONG_FEEDBACK_MS = 1_200;
/** Duration of the "copied!" badge after invite-code copy. */
const COPIED_FEEDBACK_MS = 2_000;
/** Duration of the "you got it" / "opponent answered" full-screen flash. */
const ANSWER_FLASH_MS = 2_000;
/** Coalesce resume-refresh triggers (visibility/focus/online) within this window. */
const RESUME_REFRESH_DEBOUNCE_MS = 500;
/** Total rounds per duel — mirrors backend's `MAX_QUESTIONS` constant in
 *  duel.service.ts. Drives the `RND X/Y` mode label on the chrome. */
const DUEL_MAX_ROUNDS = 10;

/**
 * Deterministic gradient palette for the avatar-score cells in Logo Duel.
 * Same name always hashes to the same hue so a player's avatar color is
 * stable across rounds without needing a server-side palette field.
 */
function paletteFromName(name: string): readonly [string, string] {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  const hue = Math.abs(hash) % 360;
  return [`hsl(${hue}, 70%, 50%)`, `hsl(${hue}, 70%, 25%)`] as const;
}

@Component({
  selector: 'app-duel-play',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    NgOptimizedImage,
    AnswerFlashComponent,
    GameQuestionComponent,
    QuestionChromeComponent,
    ScoreCellComponent,
    EloCellComponent,
    AvatarScoreCellComponent,
    EndscreenScoreboardComponent,
    PowerBarComponent,
  ],
  providers: [DuelStore],
  templateUrl: './duel-play.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DuelPlayComponent implements OnInit, OnDestroy {
  store = inject(DuelStore);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private adService = inject(AdService);
  private proService = inject(ProService);
  private analytics = inject(AnalyticsService);
  private shareService = inject(ShareService);
  private logoApi = inject(LogoQuizApiService);
  private teamLogos = inject(TeamLogosService);
  private leaderboardApi = inject(LeaderboardApiService);
  private auth = inject(AuthService);
  private destroyRef = inject(DestroyRef);

  answer = signal('');
  copied = signal(false);
  wrongFeedback = signal(false);
  opponentFlash = signal(false);
  myFlash = signal(false);

  // ── Logo-quiz autocomplete state ──────────────────────────────────────────
  // Lazy-loaded team-name dictionary handed to <app-game-question> via
  // [teamNames]. The shell owns the search query / dropdown / filtered list
  // — we just supply the source data here.
  teamNames = signal<string[]>([]);
  private teamNamesRequested = false;

  private readonly gameApi = inject(GameApiService);
  private readonly reportCooldown = createReportCooldown();
  readonly reportDisabled = this.reportCooldown.disabled;
  readonly problemReported = this.reportCooldown.reported;
  private reportToastTimer: ReturnType<typeof setTimeout> | null = null;

  /** Adapt store's question shape → shell's `QuestionData`. The store's
   *  category/difficulty come back as bare strings; QuestionData widens
   *  these via `QuestionCategory = string` so direct assignment is safe.
   *  Duel questions are addressed by `index`, not `id` (server-side
   *  identifier comes back later in `DuelQuestionResult`). */
  questionDataForShell = computed<QuestionData | null>(() => {
    const q = this.store.currentQuestion();
    if (!q) return null;
    return {
      category: q.category,
      difficulty: q.difficulty,
      question_text: q.question_text,
      image_url: q.image_url ?? undefined,
      original_image_url: q.original_image_url ?? undefined,
      // Category payloads live under the question's `meta` (whitelisted
      // server-side). Map them the same way the solo board does:
      //  • GUESS_SCORE — home_team/away_team/competition/date, so the match
      //    card renders real teams instead of "Home/Away" placeholders.
      //  • PLAYER_ID — the club career rail; without it the body fell back to
      //    bare question_text and the round was unanswerable.
      match_meta: this.teamLogos.buildMatchMeta(q.meta),
      career_path: q.meta?.career,
    };
  });

  /** Local-player PlayerInfo for the chrome's left scoreboard cell. */
  currentPlayerInfo = computed<PlayerInfo | null>(() => {
    const name = this.store.myUsername();
    if (!name) return null;
    return { name, index: 0, score: this.store.myScore() };
  });

  /** Opponent PlayerInfo for the chrome's right scoreboard cell. */
  opponentPlayerInfo = computed<PlayerInfo | null>(() => {
    const name = this.store.opponentUsername();
    if (!name) return null;
    return { name, index: 1, score: this.store.opponentScore() };
  });

  /** True when the active duel is the Logo-Quiz variant — switches the chrome's
   *  meta cells from `score-cell + elo-cell` to two `avatar-score-cell`s. */
  isLogoDuel = computed(() => this.store.gameView()?.gameType === 'logo');

  /** Mode label rendered at the top of the chrome — `DUEL · RND X/10` or
   *  `LOGO DUEL · RND X/10`, indexed from 1 to mirror the visible round. */
  chromeModeLabel = computed(() => {
    const round = Math.min(this.store.currentQuestionIndex() + 1, DUEL_MAX_ROUNDS);
    const prefix = this.isLogoDuel() ? 'LOGO DUEL' : 'DUEL';
    return `${prefix} · RND ${round}/${DUEL_MAX_ROUNDS}`;
  });

  /** Pre-game ELO snapshot for the local player — null when the server hasn't
   *  written one yet (legacy rows / pre-finalize). Rendered on the chrome's
   *  right cell for standard duels only. */
  myEloForChrome = computed<number | null>(() => this.store.gameView()?.myEloBefore ?? null);

  /** Stable per-name palette for the Logo-Duel avatar cells. */
  mePalette = computed<readonly [string, string]>(() =>
    paletteFromName(this.store.myUsername() ?? 'You'),
  );
  oppPalette = computed<readonly [string, string]>(() =>
    paletteFromName(this.store.opponentUsername() ?? 'Opp'),
  );

  // ── Server-authoritative countdown ─────────────────────────────────────────
  // The displayed timer is DERIVED from `questionStartedAt + questionTimeMs`
  // exposed by the server, NOT a local counter. Backgrounding the app or
  // losing connectivity cannot pause this — the moment the tick fires (or the
  // user returns), the displayed value reflects the true remaining server
  // time. The server also enforces the deadline via an in-memory setTimeout
  // and a 10s cron sweep, so the question advances even if both clients are
  // offline.
  private nowTick = signal(Date.now());
  private serverClockOffsetMs = 0;
  private tickInterval: ReturnType<typeof setInterval> | null = null;

  timeLeft = computed<number>(() => {
    this.nowTick(); // re-evaluate on tick
    const view = this.store.gameView();
    if (!view?.questionStartedAt || !view.questionTimeMs) return 0;
    if (view.status !== 'active') return 0;
    const startedMs = new Date(view.questionStartedAt).getTime();
    const deadlineMs = startedMs + view.questionTimeMs;
    const nowOnServer = Date.now() + this.serverClockOffsetMs;
    return Math.max(0, Math.ceil((deadlineMs - nowOnServer) / 1000));
  });

  queueSeconds = signal(0);
  queueBotPhase = computed(() => this.queueSeconds() >= BOT_MATCH_THRESHOLD);
  inQueueMode = computed(() => this.store.phase() === 'waiting' && !this.store.inviteCode());

  timerColor = computed(() => {
    const t = this.timeLeft();
    if (t <= 5) return 'text-red-400';
    if (t <= 10) return 'text-orange-400';
    return 'text-accent';
  });

  timerUrgent = computed(() => this.timeLeft() <= 5);

  showProLogoBanner = computed(() => {
    const view = this.store.gameView();
    if (!view || view.gameType !== 'logo') return false;
    if (this.proService.isPro()) return false;
    if (this.store.gameWinner() === 'me') return false;
    return view.questionResults.some(r => r.is_pro_logo);
  });

  // ── End-screen stats (issue #153) ─────────────────────────────────────────
  // Snapshot the user's leaderboard rank for the duel's mode at component
  // mount, then re-fetch when the game finishes — `rankDelta` shows the
  // climbed/dropped positions on the result card. `wdlDeltaLabel` shows the
  // single-game W/D/L change so the user sees the immediate effect on their
  // duel record (the lobby reflects the cumulative count next time they
  // open it). `sessionXpGained` lives on the store; reads pass through.
  rankBefore = signal<number | null>(null);
  rankAfter = signal<number | null>(null);
  /** Positive = climbed up the ladder, negative = dropped, null = unknown. */
  rankDelta = computed<number | null>(() => {
    const before = this.rankBefore();
    const after = this.rankAfter();
    if (before === null || after === null) return null;
    return before - after;
  });
  wdlDeltaLabel = computed<string>(() => {
    const w = this.store.gameWinner();
    if (w === 'me') return '+1 W';
    if (w === 'opponent') return '+1 L';
    return '+1 D';
  });
  /** Class hint for color-coding the W/D/L badge — matches existing
   *  green/red/muted palette used by the result banner above. */
  wdlDeltaClass = computed<string>(() => {
    const w = this.store.gameWinner();
    if (w === 'me') return 'text-green-400';
    if (w === 'opponent') return 'text-red-400';
    return 'text-muted-foreground';
  });

  // ── Endscreen scoreboard inputs ─────────────────────────────────────────
  private toast = inject(ToastService);
  /** Guards the opponent-skip toast against re-firing on every view refresh. */
  private lastSkipToastIndex: number | null = null;

  /** Resolves the four endscreen outcomes for duel:
   *  - 'walkover' for any abandoned row (with or without a known abandoner —
   *    mutual no-show during the reservation window writes abandoned_by=null
   *    deliberately, and legacy pre-migration rows have null too; both cases
   *    should still read as walkover, not "All square");
   *  - win/loss/draw otherwise from the score winner. */
  duelOutcome = computed<EndscreenOutcome>(() => {
    const view = this.store.gameView();
    if (view?.status === 'abandoned') return 'walkover';
    const winner = this.store.gameWinner();
    if (winner === 'me') return 'win';
    if (winner === 'opponent') return 'loss';
    return 'draw';
  });

  duelWalkoverSide = computed<'self-left' | 'opp-left' | undefined>(() => {
    const view = this.store.gameView();
    if (view?.status !== 'abandoned' || view.abandonedBy == null) return undefined;
    return view.abandonedBy === 'me' ? 'self-left' : 'opp-left';
  });

  private tierFromElo(elo: number | null | undefined): EloTier | undefined {
    return elo == null ? undefined : getEloTier(elo);
  }

  endConfig = computed<EndscreenConfig>(() => {
    const view = this.store.gameView();
    const myEloBefore = view?.myEloBefore ?? null;
    const myEloAfter = view?.myEloAfter ?? null;
    const opponentEloAfter = view?.opponentEloAfter ?? null;
    return {
      mode: 'duel',
      outcome: this.duelOutcome(),
      eloFrom: myEloBefore ?? undefined,
      eloTo: myEloAfter ?? undefined,
      tierFrom: this.tierFromElo(myEloBefore),
      tierTo: this.tierFromElo(myEloAfter),
      nextTierAt: myEloAfter != null ? nextTierThreshold(myEloAfter) : undefined,
      me: {
        name: this.store.myUsername() ?? 'You',
        score: this.store.myScore(),
        tier: this.tierFromElo(myEloAfter),
      },
      opponent: {
        name: this.store.opponentUsername() ?? 'Opponent',
        score: this.store.opponentScore(),
        tier: this.tierFromElo(opponentEloAfter),
      },
      xpGained: this.store.sessionXpGained(),
      rankDelta: this.rankDelta(),
      rankAfter: this.rankAfter(),
      walkoverSide: this.duelWalkoverSide(),
      feature: { kind: 'none' },
      contextLabel: view?.gameType === 'logo' ? 'Logo Quiz · Duel' : 'Duel · Ranked',
    };
  });

  /**
   * Endscreen power recap. Powers change duel outcomes, so who used what has
   * to be visible after the fact — a skip that ended a question the opponent
   * was about to win is otherwise indistinguishable from a bug.
   */
  powerRecap = computed<Array<{ label: string; mine: boolean }>>(() => {
    const view = this.store.gameView();
    if (!view) return [];
    const rows: Array<{ label: string; mine: boolean }> = [];
    for (const r of view.questionResults ?? []) {
      if (!r.skipped_by) continue;
      const mine = r.skipped_by === view.myRole;
      rows.push({
        label: `${mine ? 'You' : 'Opponent'} skipped question ${r.index + 1}`,
        mine,
      });
    }
    const used = view.powers?.myUsed ?? {};
    if ((used['double_points'] ?? 0) > 0) {
      rows.push({ label: 'You armed 2× this duel', mine: true });
    }
    if ((used['letter_reveal'] ?? 0) > 0) {
      rows.push({
        label: `You revealed letters ×${used['letter_reveal']}`,
        mine: true,
      });
    }
    return rows;
  });

  findNewDuel(): void {
    this.goToLobby();
  }

  async shareDuel(): Promise<void> {
    const me = this.store.myScore();
    const opp = this.store.opponentScore();
    const opponent = this.store.opponentUsername() ?? 'Opponent';
    const text = `YOU ${me}–${opp} ${opponent} · Stepover Duel`;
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

  goHome(): void {
    this.router.navigate(['/']);
  }

  private opponentFlashTimer: ReturnType<typeof setTimeout> | null = null;
  private myFlashTimer: ReturnType<typeof setTimeout> | null = null;
  private wrongFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;
  private queueTimer: ReturnType<typeof setInterval> | null = null;
  private lastQIndex: number | null = null;
  private timeoutFiredForQIndex: number | null = null;
  private endGameAdTriggeredForGameId: string | null = null;
  private lastResumeRefreshAt = 0;
  private readonly visibilityHandler = (): void => {
    if (document.visibilityState === 'visible') this.refreshOnResume();
  };
  private readonly focusHandler = (): void => this.refreshOnResume();
  private readonly onlineHandler = (): void => this.refreshOnResume();

  constructor() {
    effect(() => {
      const phase = this.store.phase();
      if (phase === 'opponent-answered') {
        this.showOpponentFlash();
      }
    });

    // Show end-game ad when duel finishes (guard prevents re-fire per game)
    effect(() => {
      const phase = this.store.phase();
      const gameId = this.store.gameId();
      if (phase === 'finished' && gameId && this.endGameAdTriggeredForGameId !== gameId) {
        this.endGameAdTriggeredForGameId = gameId;
        const view = this.store.gameView();
        this.analytics.track('game_finished', {
          mode: view?.gameType === 'logo' ? 'logo_duel' : 'duel',
          result: this.store.gameWinner() === 'me' ? 'win' : this.store.gameWinner() === 'opponent' ? 'loss' : 'draw',
        });
        // End-screen banner after the (gated) interstitial; issued before
        // Re-fetch rank so the end-screen delta reflects the win bonus that
        // finalizeDuelGame just applied. There's a small race with the
        // server-side fire-and-forget rank update, but a single best-effort
        // read on phase=finished is correct in the steady state and the UI
        // doesn't suffer if the value is unchanged.
        void this.snapshotRank('after');
      }
    });

    // Tear down the end-screen banner the moment we leave the finished phase.
    // Queue mode reuses this component for the next match without a destroy,
    // so ngOnDestroy alone wouldn't catch the finished → active transition.
    effect(() => {
      if (this.store.phase() !== 'finished') {
      }
    });

    // Stop queue timer once opponent is found
    effect(() => {
      const phase = this.store.phase();
      if (phase !== 'waiting') this.stopQueueTimer();
    });

    // Announce a skip the OPPONENT used. The question visibly vanishes either
    // way, so without this it reads as a bug rather than as a power.
    effect(() => {
      const view = this.store.gameView();
      if (!view) return;
      const results = view.questionResults ?? [];
      const latest = results[results.length - 1];
      if (!latest?.skipped_by || latest.index === this.lastSkipToastIndex) return;
      this.lastSkipToastIndex = latest.index;
      if (latest.skipped_by !== view.myRole) {
        this.toast.show('⏭ Opponent skipped that question', 'info');
      }
    });

    // Recompute server clock offset whenever a fresh view arrives (handles
    // sleep/wake clock drift across long sessions).
    effect(() => {
      const view = this.store.gameView();
      if (view?.serverNow) {
        this.serverClockOffsetMs = new Date(view.serverNow).getTime() - Date.now();
      }
    });

    // Manage the tick interval and per-question fast-path timeout call.
    // Note: timeLeft is a derived computed signal — the tick only forces
    // re-evaluation; it does not "drive" the countdown.
    effect(() => {
      const phase = this.store.phase();
      const qIndex = this.store.currentQuestionIndex();

      if (phase === 'active') {
        if (this.lastQIndex !== qIndex) {
          this.lastQIndex = qIndex;
          this.timeoutFiredForQIndex = null;
        }
        this.startTick();
      } else {
        this.stopTick();
      }
    });

    // Fast-path: when our derived timeLeft hits 0, fire the timeout endpoint
    // once for this question. The server cron + in-memory timer will also
    // fire — this just minimizes the lag for foreground users. Once-per-qIndex
    // guard prevents duplicate fires from re-renders.
    effect(() => {
      const left = this.timeLeft();
      const phase = this.store.phase();
      const qIndex = this.store.currentQuestionIndex();
      if (
        left === 0 &&
        phase === 'active' &&
        this.timeoutFiredForQIndex !== qIndex
      ) {
        this.timeoutFiredForQIndex = qIndex;
        void this.store.timeoutQuestion(qIndex);
      }
    });

    // Lazy-load the team-name dictionary the first time we encounter a logo
    // duel. Non-logo duels never trigger the fetch.
    effect(() => {
      const view = this.store.gameView();
      if (view?.gameType === 'logo' && !this.teamNamesRequested) {
        this.teamNamesRequested = true;
        this.logoApi
          .getTeamNames()
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe((names) => this.teamNames.set(names));
      }
    });

  }

  ngOnInit(): void {
    const gameId = this.route.snapshot.params['id'] as string;
    // Warm the team-logo map so GUESS_SCORE crests resolve on the first round.
    void this.teamLogos.ensureLoaded();
    this.store.loadGame(gameId).then(() => {
      this.store.subscribeRealtime(gameId);
      if (this.inQueueMode()) this.startQueueTimer();
      // Snapshot the user's rank at mount time so the end screen can show
      // a delta. We do this AFTER loadGame so we know the gameType. Logged
      // out users skip this entirely (the end-screen stats hide too).
      void this.snapshotRank('before');
    });
    // Refresh state when the user returns to the app — backgrounded clients
    // may have missed Realtime events while suspended.
    document.addEventListener('visibilitychange', this.visibilityHandler);
    window.addEventListener('focus', this.focusHandler);
    window.addEventListener('online', this.onlineHandler);
  }

  /**
   * Read the user's rank for THIS duel's mode (logo vs standard) and store
   * it as either the pre-match snapshot or the post-match value. The two
   * combine into `rankDelta`. Failures are non-fatal — the end screen falls
   * back to "—" when either snapshot is missing.
   */
  private async snapshotRank(slot: 'before' | 'after'): Promise<void> {
    if (!this.auth.isLoggedIn()) return;
    try {
      const res = await firstValueFrom(this.leaderboardApi.getMyLeaderboardEntries());
      const isLogo = this.store.gameView()?.gameType === 'logo';
      const entry = isLogo ? res.logoDuelMe : res.duelMe;
      const rank = entry?.rank ?? null;
      if (slot === 'before') this.rankBefore.set(rank);
      else this.rankAfter.set(rank);
    } catch {
      // ignore — the end-screen template falls back gracefully
    }
  }

  /** Chrome's report affordance. The button has always rendered here; it just
   *  had no `(reported)` handler, so tapping it did nothing. */
  async onReport(): Promise<void> {
    if (this.reportCooldown.disabled()) return;
    const q = this.store.currentQuestion();
    // LLM-fallback questions never hit the pool, so there is no row to file
    // against (problem_reports.question_id is a NOT NULL uuid FK-shaped id).
    if (!q?.id) return;

    this.reportCooldown.start();
    try {
      await firstValueFrom(
        this.gameApi.reportProblem({
          questionId: q.id,
          category: q.category,
          difficulty: q.difficulty,
          points: 0,
          questionText: q.question_text,
          imageUrl: q.image_url ?? undefined,
        }),
      );
      this.reportCooldown.markReported();
      // The inline confirmation has no tap target of its own, so it has to
      // retire itself. Without this it stayed up under every later question
      // in the duel, reading as though those had been reported too. The 60s
      // report cooldown is unaffected — only the toast clears.
      if (this.reportToastTimer) clearTimeout(this.reportToastTimer);
      this.reportToastTimer = setTimeout(
        () => this.reportCooldown.dismiss(),
        2500,
      );
    } catch {
      this.reportCooldown.cancel();
    }
  }

  dismissProblemReported(): void {
    this.reportCooldown.dismiss();
  }

  ngOnDestroy(): void {
    this.store.unsubscribeRealtime();
    this.reportCooldown.destroy();
    if (this.reportToastTimer) clearTimeout(this.reportToastTimer);
    if (this.opponentFlashTimer) clearTimeout(this.opponentFlashTimer);
    if (this.myFlashTimer) clearTimeout(this.myFlashTimer);
    if (this.wrongFeedbackTimer) clearTimeout(this.wrongFeedbackTimer);
    if (this.copiedTimer) clearTimeout(this.copiedTimer);
    this.stopTick();
    this.stopQueueTimer();
    document.removeEventListener('visibilitychange', this.visibilityHandler);
    window.removeEventListener('focus', this.focusHandler);
    window.removeEventListener('online', this.onlineHandler);
  }

  private startTick(): void {
    if (this.tickInterval) return;
    this.nowTick.set(Date.now());
    this.tickInterval = setInterval(() => this.nowTick.set(Date.now()), CLOCK_TICK_INTERVAL_MS);
  }

  private stopTick(): void {
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
  }

  private refreshOnResume(): void {
    // Coalesce — visibility/focus/online events can fire in quick succession on
    // tab-restore; without this we'd issue 3 back-to-back loadGame requests.
    const now = Date.now();
    if (now - this.lastResumeRefreshAt < RESUME_REFRESH_DEBOUNCE_MS) return;
    this.lastResumeRefreshAt = now;
    // Force a tick + re-fetch to immediately reconcile any missed updates.
    this.nowTick.set(now);
    const gameId = this.store.gameId();
    if (gameId && this.store.phase() === 'active') {
      void this.store.loadGame(gameId);
    }
  }

  private startQueueTimer(): void {
    this.queueSeconds.set(0);
    this.queueTimer = setInterval(() => {
      this.queueSeconds.update((s) => s + 1);
    }, QUEUE_TICK_INTERVAL_MS);
  }

  private stopQueueTimer(): void {
    if (this.queueTimer) {
      clearInterval(this.queueTimer);
      this.queueTimer = null;
    }
  }

  async markReady(): Promise<void> {
    await this.store.markReady();
  }

  async submitAnswer(): Promise<void> {
    await this.submitAnswerWithText(this.answer().trim());
  }

  /** Single entry point from the shared <app-game-question> for every body
   *  (body-classic (submit), body-mc (optionTapped), body-hol (pick), and
   *  body-logo (submit) all route through here). */
  async onAnswerSubmitted(value: string): Promise<void> {
    if (!value?.trim()) return;
    await this.submitAnswerWithText(value.trim());
  }

  /** Body-logo emits the trimmed value via its `(submit)` output. */
  async onLogoSubmit(value: string): Promise<void> {
    this.answer.set(value);
    await this.submitAnswerWithText(value.trim());
  }

  private async submitAnswerWithText(text: string): Promise<void> {
    if (!text || this.store.submitting()) return;

    const result = await this.store.submitAnswer(text);
    if (!result) return;

    if (result.correct && !result.lostRace) {
      // I won — flash "You got it!" and clear input
      this.answer.set('');
      this.wrongFeedback.set(false);
      this.showMyFlash();
    } else if (result.lostRace) {
      // Correct but opponent was fractionally faster
      this.answer.set('');
      this.wrongFeedback.set(false);
    } else {
      // Wrong answer
      this.wrongFeedback.set(true);
      if (this.wrongFeedbackTimer) clearTimeout(this.wrongFeedbackTimer);
      this.wrongFeedbackTimer = setTimeout(() => this.wrongFeedback.set(false), WRONG_FEEDBACK_MS);
    }
  }

  /**
   * Pre-game abandon (waiting / ready-up): cleanup the game, return to lobby.
   * No scores counted, no winner declared — just queue cleanup.
   */
  async abandonAndLeave(): Promise<void> {
    this.analytics.track('duel_abandoned');
    await this.store.abandonGame();
    this.navigateToLobby();
  }

  /**
   * Active-game abandon = forfeit. Backend declares opponent winner via the
   * normal finalize pipeline (match_history, win counter, XP). Stay on the
   * page so the user sees the "Duel Over — You Lost" finished screen.
   * From there they tap "Play Again" to navigate.
   */
  async forfeitAndStay(): Promise<void> {
    this.analytics.track('duel_abandoned');
    await this.store.abandonGame();
    // No navigation — abandonGame sets phase='finished' and the finished
    // template renders the loss banner with current scores.
  }

  goBack(): void {
    const phase = this.store.phase();

    // Active gameplay: leaving = forfeit. Opponent wins. Stay on the duel
    // page so the user sees the loss result before they navigate away.
    if (phase === 'active' || phase === 'answered' || phase === 'opponent-answered') {
      void this.forfeitAndStay();
      return;
    }

    // Pre-game (waiting / ready-up): clean up + return to lobby. No scores
    // counted yet, so no forfeit applies.
    if (phase === 'waiting' || phase === 'ready-up') {
      void this.abandonAndLeave();
      return;
    }

    // Finished / lobby / loading: just navigate.
    this.navigateToLobby();
  }

  goToLobby(): void {
    this.store.reset();
    this.navigateToLobby();
  }

  private navigateToLobby(): void {
    const queryParams = this.store.gameView()?.gameType === 'logo' ? { mode: 'logo' } : undefined;
    this.router.navigate(['/duel'], { queryParams });
  }

  async copyCode(): Promise<void> {
    const code = this.store.inviteCode();
    if (!code) return;
    await this.shareService.copyCode(code);
    this.copied.set(true);
    if (this.copiedTimer) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => this.copied.set(false), COPIED_FEEDBACK_MS);
  }

  async shareLink(): Promise<void> {
    const code = this.store.inviteCode();
    if (!code) return;
    this.analytics.track('share', { content_type: 'duel_invite', method: 'native' });
    await this.shareService.shareCode('duel', code);
  }

  difficultyColor(difficulty: string): string {
    switch (difficulty) {
      case 'EASY': return 'text-green-400';
      case 'MEDIUM': return 'text-yellow-400';
      case 'HARD': return 'text-red-400';
      default: return 'text-muted-foreground';
    }
  }

  openProUpgrade(): void {
    this.proService.triggerContext.set('duel');
    this.proService.showUpgradeModal.set(true);
  }

  private showOpponentFlash(): void {
    this.opponentFlash.set(true);
    this.answer.set('');
    this.wrongFeedback.set(false);
    if (this.opponentFlashTimer) clearTimeout(this.opponentFlashTimer);
    this.opponentFlashTimer = setTimeout(() => {
      this.opponentFlash.set(false);
      this.store.clearAnsweredPhase();
    }, ANSWER_FLASH_MS);
  }

  private showMyFlash(): void {
    this.myFlash.set(true);
    if (this.myFlashTimer) clearTimeout(this.myFlashTimer);
    this.myFlashTimer = setTimeout(() => {
      this.myFlash.set(false);
      this.store.clearAnsweredPhase();
    }, ANSWER_FLASH_MS);
  }

  // ── Powers (Monetization v3 Phase 2) ────────────────────────────────────
  /** Letters the server revealed for the current question (logo duels). */
  powerRevealed = signal<Array<{ index: number; char: string }>>([]);
  /** True while a power request is in flight — blocks double-taps. */
  powerBusy = signal(false);

  /** Which power-bar mode this duel is: logo duels alone allow letter reveal. */
  powerMode = computed<'duel' | 'duel_logo'>(() =>
    this.store.gameView()?.gameType === 'logo' ? 'duel_logo' : 'duel',
  );

  /** My 2x is armed and will double my next correct answer. */
  myArmed2x = computed(() => this.store.gameView()?.powers?.myArmed2x === true);
  /** The OPPONENT's 2x is armed. Deliberately visible: a hidden double reads
   *  as cheating when it lands, and seeing it invites counter-arming. */
  opponentArmed2x = computed(
    () => this.store.gameView()?.powers?.opponentArmed2x === true,
  );

  /** Powers already spent this duel, so a capped chip can be disabled rather
   *  than offering a tap the server will reject. */
  powersUsed = computed<Record<string, number>>(
    () => this.store.gameView()?.powers?.myUsed ?? {},
  );

  /**
   * Spend a charge on a duel power. Every rule (caps, the skip race, refunds)
   * is server-side; this only reflects the outcome. A skip that lost the race
   * is NOT an error — the opponent simply claimed the question first and their
   * point stands.
   */
  async onDuelPower(power: PowerKey): Promise<void> {
    const view = this.store.gameView();
    if (!view || this.powerBusy() || this.store.phase() !== 'active') return;
    const key = power as DuelPowerKey;
    this.powerBusy.set(true);
    try {
      const res = await this.store.usePower(key, view.currentQuestionIndex);
      if (!res) return;
      if (res.lostRace) {
        this.toast.show('Too late — opponent claimed that one', 'info');
        return;
      }
      if (key === 'skip') {
        this.toast.show('⏭ Question skipped', 'success');
      } else if (key === 'double_points') {
        this.toast.show('2× armed — your next correct answer counts double', 'success');
      } else if (res.revealed?.length) {
        this.powerRevealed.set(res.revealed);
      }
      this.analytics.track('power_used', { power: key, mode: this.powerMode() });
    } catch {
      this.toast.show('Could not use that power', 'error');
    } finally {
      this.powerBusy.set(false);
    }
  }

}
