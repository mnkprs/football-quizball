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
  readonly logoQuizElo = computed(() => this.profile()?.logo_quiz_elo ?? 1000);
  readonly logoQuizHardcoreElo = computed(() => this.profile()?.logo_quiz_hardcore_elo ?? 1000);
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

  /** Tracks which user id the cached profile belongs to, so a different
   *  account signing in (after a sign-out) invalidates the stale snapshot
   *  instead of being short-circuited by the `loaded` guard. */
  private loadedForUserId: string | null = null;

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
        void this._fetch();
      }
    }, { injector: this.injector });
  }

  private resetState(): void {
    this.profile.set(null);
    this.blitzStats.set(null);
    this.duelStats.set(null);
    this.sessionDelta.set(0);
    this.correctStreak.set(0);
    this.loaded = false;
    this.loadedForUserId = null;
  }

  async loadProfile(): Promise<void> {
    if (this.loaded || this.loading()) return;
    await this._fetch();
  }

  async refresh(): Promise<void> {
    await this._fetch();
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
