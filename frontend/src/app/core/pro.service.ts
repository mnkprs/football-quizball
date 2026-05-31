import { Injectable, Injector, inject, signal, effect } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from './auth.service';
import { DuelQuotaService } from './duel-quota.service';

/**
 * Owns Pro-entitlement state for the current signed-in user.
 *
 * Source of truth for: `isPro`, `purchaseType`, `subscriptionExpiresAt`,
 * upgrade-modal state, and BR trial counters. Hydrates from
 * `GET /api/subscription/status` and dispatches duel-quota fields to
 * DuelQuotaService — those concerns share the HTTP envelope but not the
 * domain (cooldown applies to free users too).
 *
 * Auth header is attached by `auth-token.interceptor` — never build one
 * manually here, the interceptor will overwrite it with a fresh JWT anyway.
 */
@Injectable({ providedIn: 'root' })
export class ProService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private duelQuota = inject(DuelQuotaService);
  private injector = inject(Injector);
  private base = `${environment.apiUrl}/api/subscription`;

  readonly isPro = signal(false);
  /** True only between the very first doLoadStatus() call and its completion.
   *  Foreground refreshes (loadedForUserId already non-null) do NOT re-trigger
   *  this so Pro users don't see their gold crown flicker on every app resume. */
  readonly statusLoading = signal(false);
  readonly trialBattleRoyaleUsed = signal(0);
  readonly showUpgradeModal = signal(false);
  /** How the user purchased Pro: subscription, lifetime, or null (not pro). */
  readonly purchaseType = signal<'subscription' | 'lifetime' | null>(null);
  /** ISO date string for when the subscription expires (null for lifetime or non-pro). */
  readonly subscriptionExpiresAt = signal<string | null>(null);
  /** Which mode triggered the upgrade modal — used for contextual CTA in the modal. */
  readonly triggerContext = signal<'duel' | 'battle-royale' | 'general' | 'logo'>('general');

  /**
   * BR trial remaining is computed inline by callers today; keep it as a
   * cheap method so the (out-of-scope) BR module doesn't break. Once BR
   * ships, this whole pair should move to a BattleRoyaleQuotaService.
   */
  trialBattleRoyaleRemaining(): number {
    return Math.max(0, 1 - this.trialBattleRoyaleUsed());
  }

  private inflight: Promise<void> | null = null;
  /** User id whose Pro status is currently cached. Lets us detect account
   *  switches (sign-out → sign-in as different user) and clear stale state
   *  so the previous user's Pro signals don't bleed across. */
  private loadedForUserId: string | null = null;
  /** Wall-clock timestamp (ms) of the last successful status load. Used to
   *  enforce a client-side TTL on web builds so subscription cancellations
   *  or upgrades reflect within TTL_MS instead of requiring re-login. */
  private loadedAt: number | null = null;
  /** Client-side TTL for cached Pro status on web builds (5 minutes).
   *  Native builds rely on bindForegroundRefresh() instead. */
  private static readonly TTL_MS = 5 * 60 * 1000;

  constructor() {
    effect(() => {
      const userId = this.auth.user()?.id ?? null;
      if (userId === this.loadedForUserId) return;
      this.resetState();
      if (userId) {
        // doLoadStatus() owns the loadedForUserId assignment so the
        // statusLoading first-load invariant (loadedForUserId === null at
        // entry) holds. Setting it here would make isFirstLoad always false.
        void this.loadStatus();
      }
    }, { injector: this.injector });

    this.bindForegroundRefresh();
  }

  private resetState(): void {
    this.isPro.set(false);
    this.trialBattleRoyaleUsed.set(0);
    this.purchaseType.set(null);
    this.subscriptionExpiresAt.set(null);
    this.statusLoading.set(false);
    this.duelQuota.reset();
    this.inflight = null;
    this.loadedForUserId = null;
    this.loadedAt = null;
  }

  async ensureLoaded(): Promise<void> {
    if (this.inflight) return this.inflight;
    if (this.isWebTtlExpired()) return this.refreshStatus();
    // Already loaded once and still within TTL — serve from cache, do not
    // re-fetch. This is the web-build entitlement freshness guarantee:
    // cancellations/upgrades reflect within TTL_MS without a new HTTP hit
    // on every ensureLoaded() call.
    if (this.loadedAt !== null) return;
    return this.loadStatus();
  }

  /**
   * Web-only TTL check. Returns true when:
   *   - we are on a web (non-native) build,
   *   - a successful load has already occurred (loadedAt is set), AND
   *   - more than TTL_MS has elapsed since that load.
   *
   * Native builds always return false because bindForegroundRefresh()
   * already covers the cancellation/upgrade-mid-session case.
   */
  private isWebTtlExpired(): boolean {
    if (Capacitor.isNativePlatform()) return false;
    if (this.loadedAt === null) return false;
    return Date.now() - this.loadedAt > ProService.TTL_MS;
  }

  async loadStatus(): Promise<void> {
    if (!this.auth.isLoggedIn()) return;
    if (this.inflight) return this.inflight;
    this.inflight = this.doLoadStatus();
    return this.inflight;
  }

  /**
   * Force a fresh `/status` fetch even if a cached load already completed.
   * Used after a successful IAP receipt-validation, where the backend has
   * just flipped `is_pro` and the frontend cache is otherwise stale until
   * the next sign-in.
   */
  async refreshStatus(): Promise<void> {
    this.inflight = null;
    return this.loadStatus();
  }

  /**
   * Claim a +1-duel reward after a fully-watched rewarded ad, then wait for the
   * AdMob SSV callback to credit it server-side. SSV is async, so we poll
   * /status (force-refreshing each tick) until daily_duels_remaining rises above
   * the pre-watch baseline, or give up after a bounded window.
   *
   * Shared by the upgrade modal and the duel lobby so the claim/poll contract
   * lives in one place. Returns true if the credit landed within the window.
   * The actual grant is server-side (SSV) — this only observes the result.
   */
  async claimDuelBonusViaAd(): Promise<boolean> {
    const before = this.duelQuota.dailyDuelsRemaining();
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await this.refreshStatus(); // force-refresh: bypass the inflight cache each tick
      if (this.duelQuota.dailyDuelsRemaining() > before) return true;
    }
    return false;
  }

  private async doLoadStatus(): Promise<void> {
    const userId = this.auth.user()?.id;
    if (!userId) return;
    const isFirstLoad = this.loadedForUserId === null;
    this.loadedForUserId = userId;
    if (isFirstLoad) this.statusLoading.set(true);
    try {
      const status = await firstValueFrom(
        this.http.get<{
          is_pro: boolean;
          trial_battle_royale_used: number;
          daily_duels_remaining: number;
          duel_queue_blocked_until: string | null;
          purchase_type: 'subscription' | 'lifetime' | null;
          subscription_expires_at: string | null;
        }>(`${this.base}/status`),
      );
      // Discard stale results if the user switched accounts mid-request.
      if (userId !== this.auth.user()?.id) return;
      this.isPro.set(status.is_pro);
      this.trialBattleRoyaleUsed.set(status.trial_battle_royale_used ?? 0);
      this.purchaseType.set(status.purchase_type ?? null);
      this.subscriptionExpiresAt.set(status.subscription_expires_at ?? null);
      this.duelQuota.applyStatus(status);
      this.loadedAt = Date.now();
    } catch {
      // Non-fatal: defaults stay. Foreground refresh will retry on next
      // app activation, which covers transient network blips.
    } finally {
      this.inflight = null;
      if (isFirstLoad) this.statusLoading.set(false);
    }
  }

  resetLoaded(): void {
    this.inflight = null;
  }

  /**
   * On Capacitor, refresh Pro state every time the app returns to the
   * foreground. Two reasons:
   *   1. Subscription could have expired while backgrounded — UI needs to
   *      reflect the gate.
   *   2. Belt-and-suspenders for the IAP→refreshStatus path: if the post-
   *      purchase reload fails (network blip), foregrounding will recover
   *      the new entitlement state on next app activation.
   *
   * Web builds skip this — the page reload itself rehydrates state.
   */
  private bindForegroundRefresh(): void {
    if (!Capacitor.isNativePlatform()) return;
    CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) return;
      if (!this.auth.isLoggedIn()) return;
      void this.refreshStatus();
    }).catch(() => {
      // Capacitor App plugin not available — no-op.
    });
  }
}
