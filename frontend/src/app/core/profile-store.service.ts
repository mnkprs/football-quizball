import { Injectable, Injector, inject, signal, computed, effect } from '@angular/core';
import { Router, NavigationEnd } from '@angular/router';
import { firstValueFrom, filter } from 'rxjs';
import { AuthService } from './auth.service';
import { SoloApiService, LeaderboardEntry } from './solo-api.service';
import { BlitzApiService } from '../_legacy/blitz/blitz-api.service';
import { getEloTier, tierProgress, nextTierThreshold, xpProgressPct, xpToNextLevel } from './elo-tier';

@Injectable({ providedIn: 'root' })
export class ProfileStore {
  private auth = inject(AuthService);
  private soloApi = inject(SoloApiService);
  private blitzApi = inject(BlitzApiService);
  private router = inject(Router);
  private injector = inject(Injector);

  readonly profile = signal<LeaderboardEntry | null>(null);
  readonly blitzStats = signal<{ bestScore: number; totalGames: number; rank: number | null } | null>(null);
  readonly duelStats = signal<{ wins: number; losses: number; rank: number | null } | null>(null);
  readonly sessionDelta = signal<number>(0);
  readonly correctStreak = signal<number>(0);
  readonly loading = signal(false);
  readonly error = signal(false);

  private loaded = false;

  readonly elo = computed(() => this.profile()?.elo ?? 1000);
  readonly logoQuizBestStreak = computed(() => this.profile()?.logo_quiz_best_streak ?? 0);
  readonly logoQuizHardcoreBestStreak = computed(() => this.profile()?.logo_quiz_hardcore_best_streak ?? 0);
  readonly logoQuizNormalCorrect = computed(() => this.profile()?.logo_quiz_normal_correct ?? 0);
  readonly logoQuizHardcoreCorrect = computed(() => this.profile()?.logo_quiz_hardcore_correct ?? 0);
  readonly logoQuizAnswered = computed(() => this.profile()?.logo_quiz_games_played ?? 0);
  readonly logoQuizHardcoreAnswered = computed(() => this.profile()?.logo_quiz_hardcore_games_played ?? 0);
  readonly rank = computed(() => this.profile()?.rank ?? null);
  readonly tier = computed(() => getEloTier(this.elo()));
  readonly tierProgressPct = computed(() => tierProgress(this.elo()));
  readonly eloToNextTier = computed(() => {
    const next = nextTierThreshold(this.elo());
    return next !== null ? next - this.elo() : 0;
  });
  readonly xp = computed(() => this.profile()?.xp ?? 0);
  readonly level = computed(() => this.profile()?.level ?? 1);
  readonly xpProgressPct = computed(() => xpProgressPct(this.xp(), this.level()));
  readonly xpToNextLevel = computed(() => xpToNextLevel(this.xp(), this.level()));
  readonly dailyStreak = computed(() => this.profile()?.current_daily_streak ?? 0);
  /** Stepover Points balance — soft currency earned by streaking. */
  readonly stepOvrPoints = computed(() => this.profile()?.stepovr_points ?? 0);
  /** Keys of themed quizzes the user has unlocked. Sibling of `profile` in the
   *  solo-profile envelope, so it gets its own signal rather than a computed. */
  readonly unlockedQuizKeys = signal<string[]>([]);

  /** Whether the user owns (has unlocked) a given themed quiz. */
  isQuizUnlocked(quizKey: string): boolean {
    return this.unlockedQuizKeys().includes(quizKey);
  }

  /** Daily streak Stepover Points reward state — envelope siblings of `profile`. */
  readonly streakRewardClaimable = signal(false);
  readonly streakRewardClaimedToday = signal(false);

  /** Tracks which user id the cached profile belongs to, so a different
   *  account signing in (after a sign-out) invalidates the stale snapshot
   *  instead of being short-circuited by the `loaded` guard. */
  private loadedForUserId: string | null = null;

  /** The active _fetch(), if any. Concurrent loadProfile()/refresh() callers (and
   *  the identity effect) await THIS same promise, so they only resolve once the
   *  profile + unlockedQuizKeys are populated. The quizUnlockGuard relies on that
   *  contract — without it a cold deep-link could read empty keys mid-fetch and
   *  wrongly redirect an owner. */
  private inFlight: Promise<void> | null = null;

  constructor() {
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      filter(e => e.urlAfterRedirects === '/'),
    ).subscribe(() => {
      if (this.auth.isLoggedIn()) this.refresh();
    });

    // React to identity changes: clear on sign-out, refetch when a different
    // user signs in (e.g. account-switching). Without this the top-nav keeps
    // showing the previous account's username/level until a manual refresh.
    effect(() => {
      const userId = this.auth.user()?.id ?? null;
      if (userId === this.loadedForUserId) return;
      this.resetState();
      if (userId) {
        this.loadedForUserId = userId;
        void this.runFetch();
      }
    }, { injector: this.injector });
  }

  private resetState(): void {
    this.profile.set(null);
    this.blitzStats.set(null);
    this.duelStats.set(null);
    this.sessionDelta.set(0);
    this.correctStreak.set(0);
    this.unlockedQuizKeys.set([]);
    this.streakRewardClaimable.set(false);
    this.streakRewardClaimedToday.set(false);
    this.loaded = false;
    this.loadedForUserId = null;
    // Drop any in-flight fetch for the previous identity so a new user gets a
    // fresh one (the orphaned _fetch discards its result via the userId guard).
    this.inFlight = null;
  }

  async loadProfile(): Promise<void> {
    if (this.loaded) return;
    await this.runFetch();
  }

  async refresh(): Promise<void> {
    await this.runFetch();
  }

  /**
   * Wait for the async SSV Points credit to land (Monetization v2 Phase 3).
   * The rewarded ad's grant is applied server-side by AdMob's verified
   * callback, so after a fully-watched ad we poll the profile until
   * stepovr_points rises above the pre-watch baseline, or give up after a
   * bounded window (mirrors the old duel-bonus claim/poll contract).
   * Returns true when the credit was observed.
   */
  async awaitPointsIncrease(
    baseline: number,
    tries = 6,
    delayMs = 1500,
  ): Promise<boolean> {
    for (let i = 0; i < tries; i++) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      await this.refresh();
      if (this.stepOvrPoints() > baseline) return true;
    }
    return false;
  }

  /** Coalesce concurrent fetches onto one in-flight round-trip so every caller
   *  resolves only after profile + unlockedQuizKeys are populated. */
  private runFetch(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    const p = this._fetch().finally(() => {
      if (this.inFlight === p) this.inFlight = null;
    });
    this.inFlight = p;
    return p;
  }

  private async _fetch(): Promise<void> {
    const userId = this.auth.user()?.id;
    if (!userId) return;
    this.loadedForUserId = userId;
    this.loading.set(true);
    this.error.set(false);
    try {
      const [profileRes, blitzRes] = await Promise.all([
        firstValueFrom(this.soloApi.getProfile(userId)).catch(() => null),
        firstValueFrom(this.blitzApi.getMyStats()).catch(() => null),
      ]);
      // Guard against account-switch races: if the signed-in user changed
      // while the network call was in flight, discard these stale results
      // rather than overwriting the new user's (possibly already-loaded) data.
      if (userId !== this.auth.user()?.id) return;
      if (profileRes?.profile) {
        this.profile.set(profileRes.profile);
        this.sessionDelta.set((profileRes as any).session_elo_delta ?? 0);
        this.correctStreak.set((profileRes as any).correct_streak ?? 0);
        this.unlockedQuizKeys.set((profileRes as any).unlocked_quiz_keys ?? []);
        this.streakRewardClaimable.set(
          (profileRes as any).streak_reward_claimable ?? false,
        );
        this.streakRewardClaimedToday.set(
          (profileRes as any).streak_reward_claimed_today ?? false,
        );
      }
      this.duelStats.set(profileRes?.duel_stats ?? null);
      this.blitzStats.set(blitzRes);
      this.loaded = true;
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}
