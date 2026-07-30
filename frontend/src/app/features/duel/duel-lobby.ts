import { Component, inject, signal, computed, OnInit, OnDestroy, ChangeDetectionStrategy, DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule, Location, NgOptimizedImage } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { DuelApiService, DuelGameSummary, DuelGameType } from './duel-api.service';
import { AuthService } from '../../core/auth.service';
import { LanguageService } from '../../core/language.service';
import { LeaderboardApiService } from '../../core/leaderboard-api.service';
import { MatchHistoryApiService } from '../../core/match-history-api.service';
import { ProService } from '../../core/pro.service';
import { DuelQuotaService } from '../../core/duel-quota.service';
import { AdService } from '../../core/ad.service';
import { AnalyticsService } from '../../core/analytics.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { RefreshService } from '../../core/refresh.service';
import { QueueStateService } from '../../core/queue-state.service';
import { ToastService } from '../../core/toast.service';
import { ProfileStore } from '../../core/profile-store.service';
import { EmptyStateComponent } from '../../shared/empty-state/empty-state';
import { LobbyHeaderComponent } from '../../shared/lobby-header/lobby-header';

@Component({
  selector: 'app-duel-lobby',
  standalone: true,
  imports: [CommonModule, FormsModule, NgOptimizedImage, EmptyStateComponent, LobbyHeaderComponent],
  host: { class: 'duel-lobby-host' },
  templateUrl: './duel-lobby.html',
  styleUrl: './duel-lobby.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DuelLobbyComponent implements OnInit, OnDestroy {
  private api = inject(DuelApiService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private location = inject(Location);
  private matchHistory = inject(MatchHistoryApiService);
  private leaderboardApi = inject(LeaderboardApiService);
  private shellUi = inject(ShellUiService);
  private refreshSvc = inject(RefreshService);
  private queueState = inject(QueueStateService);
  private toast = inject(ToastService);
  protected duelQuota = inject(DuelQuotaService);
  protected pro = inject(ProService);
  private ad = inject(AdService);
  private analytics = inject(AnalyticsService);
  private profileStore = inject(ProfileStore);
  private destroyRef = inject(DestroyRef);
  auth = inject(AuthService);
  lang = inject(LanguageService);

  activeGames = signal<DuelGameSummary[]>([]);
  loading = signal(false);
  error = signal<string | null>(null);
  inviteCode = '';
  gameType = signal<DuelGameType>('standard');
  isLogoMode = signal(false);
  showPlaySheet = signal(false);

  // --- Rewarded "+1 duel" play-button state machine ---------------------
  /** True once a rewarded ad is preloaded and showable (polled in ngOnInit). */
  rewardedReady = signal(false);
  /** True while the rewarded ad is on screen / the SSV credit is being awaited. */
  watchingAd = signal(false);
  /** Gates the 0-duels branch until the first /status load resolves, so the
   *  button doesn't flash PLAY (default remaining=1) before the real count. */
  quotaLoaded = signal(false);
  /** True once the rewarded-ad readiness probe has run (whether or not an ad
   *  loaded). Until then a 0-duel button shows 'checking', not 'exhausted', so
   *  we never flash "come back tomorrow" during the preload. */
  rewardedProbed = signal(false);

  /**
   * Drives the primary lobby button. Derived from daily-duel quota so it
   * auto-flips back to 'play' the moment an SSV credit lands (DuelQuotaService
   * updates → this recomputes). `dailyDuelsRemaining() < 0` means Pro/unlimited.
   *   play         → normal PLAY (opens the play sheet)
   *   watch-ad     → 0 duels left + a rewarded ad is ready
   *   exhausted    → 0 duels left + no ad available (disabled, "come back tomorrow")
   *   login        → not signed in
   */
  playButtonState = computed<'login' | 'play' | 'checking' | 'watch-ad' | 'exhausted'>(() => {
    if (!this.auth.isLoggedIn()) return 'login';
    const remaining = this.duelQuota.dailyDuelsRemaining();
    // Pro (unlimited, -1) or still has duels, or quota not yet loaded → PLAY.
    if (remaining !== 0 || !this.quotaLoaded()) return 'play';
    // At 0 duels: while the rewarded ad is still being probed, show a neutral
    // 'checking' state — NOT 'exhausted' — so we don't flash "come back
    // tomorrow" for the seconds the preload takes, then snap to "Watch an ad".
    if (!this.rewardedProbed()) return 'checking';
    return this.rewardedReady() ? 'watch-ad' : 'exhausted';
  });

  // Rank
  myRank = signal<number | null>(null);

  // Win ratio stats
  wins = signal(0);
  draws = signal(0);
  losses = signal(0);
  totalGames = computed(() => this.wins() + this.draws() + this.losses());
  winRatio = computed(() => {
    const total = this.totalGames();
    if (total === 0) return null;
    return Math.round((this.wins() / total) * 100);
  });

  ngOnInit(): void {
    const mode = this.route.snapshot.queryParamMap.get('mode');
    if (mode === 'logo') {
      this.gameType.set('logo');
      this.isLogoMode.set(true);
    }
    this.shellUi.showTopNavBar.set(true);
    if (!this.auth.isLoggedIn()) return;
    this.refreshSvc.register(() => this.refreshAll());
    this.refreshAll();
    // Resolve the real duel quota before trusting the 0-duels branch, then warm
    // a rewarded ad if the user is out of duels so the button can offer "Watch
    // an ad" instead of a dead "come back tomorrow".
    void this.pro.ensureLoaded().then(() => {
      this.quotaLoaded.set(true);
      this.maybeWarmRewarded();
    });
  }

  /** Preload a rewarded ad + probe readiness when the user is out of duels.
   *  Always flips `rewardedProbed` so the button can leave the 'checking'
   *  state (to 'watch-ad' or 'exhausted') exactly once the probe resolves. */
  private async maybeWarmRewarded(): Promise<void> {
    if (this.duelQuota.dailyDuelsRemaining() !== 0) return;
    try {
      await this.ad.warmRewardedAd();
      this.rewardedReady.set(this.ad.isRewardedReady());
    } finally {
      this.rewardedProbed.set(true);
    }
  }

  /**
   * Out-of-duels CTA (Monetization v2 Phase 3): the +1 duel is a Points
   * purchase. When the balance is short, watch a rewarded ad first — the
   * +20 Points credit is applied server-side via AdMob SSV (async), so we poll
   * the profile until it lands, then complete the purchase. Net effect matches
   * the old flow (one ad ⇒ one duel) while all value moves through the ledger.
   * DuelQuotaService updates on refreshStatus and playButtonState recomputes
   * back to 'play'.
   */
  async watchForExtraDuel(): Promise<void> {
    if (this.watchingAd()) return;
    this.watchingAd.set(true);
    this.error.set(null);
    try {
      const DUEL_BONUS_COST = 20;
      if (this.profileStore.stepOvrPoints() < DUEL_BONUS_COST) {
        const baseline = this.profileStore.stepOvrPoints();
        const watched = await this.ad.showRewardedAd('points_topup', {
          ssvUserId: this.auth.user()?.id,
        });
        if (!watched) {
          this.toast.show('No ad available right now. Please try again.', 'error');
          return;
        }
        this.analytics.track('rewarded_grant_requested', { reward: 'points_topup', surface: 'duel_lobby' });
        const landed = await this.profileStore.awaitPointsIncrease(baseline);
        if (!landed) {
          this.toast.show("Points are on the way — try again in a moment.", 'error');
          return;
        }
      }
      await firstValueFrom(this.api.purchaseBonus());
      this.analytics.track('points_spent', { sink: 'duel_bonus', amount: DUEL_BONUS_COST, surface: 'duel_lobby' });
      await Promise.all([this.pro.refreshStatus(), this.profileStore.refresh()]);
      // Refresh rewarded readiness for the next attempt either way.
      this.rewardedReady.set(this.ad.isRewardedReady());
    } catch (err) {
      const code = (err as { error?: { error?: string } })?.error?.error;
      if (code === 'bonus_already_active') {
        // The bonus already landed (e.g. SSV credit + earlier purchase) — treat
        // as success and let the quota refresh flip the button back to 'play'.
        await this.pro.refreshStatus();
      } else if (code === 'insufficient_points') {
        this.toast.show('Not enough Points yet — watch an ad to earn more.', 'error');
      } else {
        this.toast.show('Something went wrong. Please try again.', 'error');
      }
    } finally {
      this.watchingAd.set(false);
    }
  }

  ngOnDestroy(): void {
    this.shellUi.showTopNavBar.set(false);
    this.refreshSvc.unregister();
  }

  private async refreshAll(): Promise<void> {
    await Promise.all([this.loadGames(), this.loadWinStats(), this.loadRank()]);
  }

  private async loadRank(): Promise<void> {
    try {
      const res = await firstValueFrom(
        this.leaderboardApi.getMyLeaderboardEntries().pipe(takeUntilDestroyed(this.destroyRef)),
      );
      const entry = this.isLogoMode() ? res.logoDuelMe : res.duelMe;
      this.myRank.set(entry?.rank ?? null);
    } catch {
      // ignore — rank just stays as-is
    }
  }

  private async loadGames(): Promise<void> {
    try {
      const games = await firstValueFrom(this.api.listMyGames(this.gameType()));
      this.activeGames.set(games);
    } catch {
      // ignore
    }
  }

  private async loadWinStats(): Promise<void> {
    const userId = this.auth.user()?.id;
    if (!userId) return;
    try {
      const history = await firstValueFrom(this.matchHistory.getHistory(userId));
      // Duel lobby H2H reflects the CURRENT mode's record. When the user is
      // in the logo-duel lobby (?mode=logo), the card shows their logo-duel
      // W/D/L; in the standard-duel lobby it shows standard-duel W/D/L.
      // Other match_mode values (local, online, battle_royale, team_logo_battle)
      // are always excluded — they belong to different modes entirely.
      const targetMode = this.isLogoMode() ? 'logo_duel' : 'duel';
      const record = history.reduce(
        (acc, m) => {
          if (m.match_mode !== targetMode) return acc;
          if (m.winner_id === null) acc.draws++;
          else if (m.winner_id === userId) acc.wins++;
          else acc.losses++;
          return acc;
        },
        { wins: 0, draws: 0, losses: 0 },
      );
      this.wins.set(record.wins);
      this.draws.set(record.draws);
      this.losses.set(record.losses);
    } catch {
      // ignore — card will show "—"
    }
  }

  openPlaySheet(): void {
    this.error.set(null);
    this.showPlaySheet.set(true);
  }

  closePlaySheet(): void {
    this.showPlaySheet.set(false);
  }

  async createGame(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const game = await firstValueFrom(this.api.createGame(this.gameType()));
      this.router.navigate(['/duel', game.id]);
    } catch {
      this.error.set('Failed to create duel. Please try again.');
    } finally {
      this.loading.set(false);
    }
  }

  async joinQueue(): Promise<void> {
    if (this.duelQuota.isDuelQueueBlocked()) return;
    this.loading.set(true);
    this.error.set(null);
    try {
      // Hand off to QueueStateService so the floating queue widget owns the
      // searching / reserved UI (matches Logo Duel behaviour). startQueue
      // already calls applyDuelQueueBlockFromError on 429, so the cooldown
      // countdown stays accurate without an extra catch here.
      await this.queueState.startQueue(this.gameType());
      this.closePlaySheet();
    } catch (err: unknown) {
      const msg = (err as { error?: { message?: string } })?.error?.message ?? '';
      if (this.duelQuota.isDuelQueueBlocked()) {
        this.toast.show(
          'Duel queue temporarily unavailable. Please wait for the cooldown to elapse.',
          'error',
        );
      } else {
        this.toast.show(msg || 'Failed to join queue. Please try again.', 'error');
      }
    } finally {
      this.loading.set(false);
    }
  }

  async joinByCode(): Promise<void> {
    if (!this.inviteCode.trim()) return;
    this.loading.set(true);
    this.error.set(null);
    try {
      const game = await firstValueFrom(this.api.joinByCode(this.inviteCode.trim(), this.gameType()));
      this.router.navigate(['/duel', game.id]);
    } catch (err: unknown) {
      const msg = (err as { error?: { message?: string } })?.error?.message ?? '';
      if (msg.toLowerCase().includes('not found')) {
        this.error.set('Invite code not found. Check and try again.');
      } else if (msg.toLowerCase().includes('full') || msg.toLowerCase().includes('taken')) {
        this.error.set('This duel is already full.');
      } else if (msg.toLowerCase().includes('invite code is for a')) {
        // game_type mismatch — surface a clear message
        const modeLabel = this.isLogoMode() ? 'Logo Duel' : 'Standard Duel';
        this.error.set(`This code is not valid for ${modeLabel}. Check you are in the right mode.`);
      } else {
        this.error.set('Failed to join. Please try again.');
      }
    } finally {
      this.loading.set(false);
    }
  }

  resumeDuel(gameId: string): void {
    this.router.navigate(['/duel', gameId]);
  }

  goBack(): void {
    this.location.back();
  }

  scoreLine(game: DuelGameSummary): string {
    return `${game.scores.host} – ${game.scores.guest}`;
  }

  statusLabel(game: DuelGameSummary): string {
    if (game.status === 'waiting') {
      if (game.opponentUsername) return 'Ready Up';
      return game.inviteCode ? 'Invite' : 'Searching';
    }
    if (game.status === 'active') return 'In Progress';
    return game.status;
  }
}
