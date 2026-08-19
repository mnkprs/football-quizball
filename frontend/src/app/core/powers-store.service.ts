import { Injectable, Injector, computed, effect, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  PowersApiService,
  PowersInventory,
  PowerBundle,
  PowerKey,
  PowerMode,
  UsePowerResult,
} from './powers-api.service';
import { AdService } from './ad.service';
import { AuthService } from './auth.service';
import { ConfigApiService } from './config-api.service';
import { ProfileStore } from './profile-store.service';
import { AnalyticsService } from './analytics.service';

/** Outcome of the watch-ad-for-a-charge intent request. */
export type PowerAdIntentOutcome =
  | { intentId: string; remainingToday: number }
  | 'cap_reached'
  | null;

/**
 * Powers state (Monetization v2 Phase 5): charge inventory + catalog, flag
 * gating, and the use/recharge orchestration shared by every mode host.
 * Effects come back to the CALLER (the mode component applies them); this
 * store owns charges, busy-state, and Points-balance refresh after a spend.
 */
@Injectable({ providedIn: 'root' })
export class PowersStoreService {
  private api = inject(PowersApiService);
  private ad = inject(AdService);
  private auth = inject(AuthService);
  private config = inject(ConfigApiService);
  private profileStore = inject(ProfileStore);
  private analytics = inject(AnalyticsService);
  private injector = inject(Injector);

  readonly charges = signal<Record<string, number>>({});
  readonly catalog = signal<PowersInventory['catalog'] | null>(null);
  readonly loaded = signal(false);
  readonly busy = signal(false);

  /** Combined-bundle catalog (server-filtered by powers.duel). null until the
   *  first load resolves — the shop renders nothing rather than a flash of an
   *  empty state. */
  readonly bundles = signal<PowerBundle[] | null>(null);

  /** Which user id the cached inventory/bundles belong to (mirror of
   *  ProfileStore.loadedForUserId — same account-switch invalidation). */
  private loadedForUserId: string | null = null;

  constructor() {
    // React to identity changes: ensureLoaded()/loadBundles() silently no-op
    // while signed out, so a user who signs in ON a surface that already
    // called them (the shop's hero CTA, a cold deep-link that renders before
    // getSession() resolves) would otherwise stare at a powers section that
    // never populates until they navigate away and back. Clear on sign-out,
    // (re)load whenever a user id appears or changes.
    effect(() => {
      const userId = this.auth.user()?.id ?? null;
      if (userId === this.loadedForUserId) return;
      this.loadedForUserId = userId;
      this.charges.set({});
      this.catalog.set(null);
      this.loaded.set(false);
      this.bundles.set(null);
      if (userId) {
        void this.ensureLoaded();
        void this.loadBundles();
      }
    }, { injector: this.injector });
  }

  /** Flag gate per mode. Hardcore is NEVER enabled regardless of flags. */
  powersEnabledFor(mode: PowerMode): boolean {
    if (mode === 'logo_quiz_hardcore' || mode === 'solo_hardcore') return false;
    const powers = this.config.featureFlags().powers;
    if (!powers) return false;
    // Monetization v3 re-key: mode 'solo' is now solo NORMAL — the non-ELO
    // ±Score mode where powers are the core loop → powers.normal. logo_quiz
    // is still an ELO surface → powers.ranked until its own split is decided.
    // Duels ship dark on their own flag (and the server enforces it too — a
    // client-only gate is decoration).
    if (mode === 'duel' || mode === 'duel_logo') return powers.duel === true;
    return mode === 'logo_quiz' ? powers.ranked : powers.normal;
  }

  chargesFor(power: PowerKey): number {
    return this.charges()[power] ?? 0;
  }

  readonly pointsBalance = computed(() => this.profileStore.stepOvrPoints());

  async ensureLoaded(): Promise<void> {
    if (this.loaded() || !this.auth.isLoggedIn()) return;
    try {
      const inv = await firstValueFrom(this.api.getInventory());
      this.charges.set(inv.charges ?? {});
      this.catalog.set(inv.catalog ?? null);
      this.loaded.set(true);
    } catch {
      // Non-fatal: the bar simply stays hidden until a later retry.
    }
  }

  /**
   * Use a power; returns the applied effect for the host to render, or null
   * when refused (no charges / offline). Charge counts update optimistically
   * from the server's authoritative response.
   */
  async use(
    power: PowerKey,
    mode: PowerMode,
    questionId?: string,
  ): Promise<UsePowerResult | null> {
    if (this.busy()) return null;
    this.busy.set(true);
    try {
      const res = await firstValueFrom(this.api.use(power, mode, questionId));
      if (res.charges >= 0) {
        this.charges.update((c) => ({ ...c, [power]: res.charges }));
      }
      this.analytics.track('power_used', {
        power,
        mode,
        ranked: mode === 'solo' || mode === 'logo_quiz',
      });
      return res;
    } catch {
      return null;
    } finally {
      this.busy.set(false);
    }
  }

  /** Recharge a bundle; returns the new charge count or null on refusal. */
  async recharge(power: PowerKey, bundle: 1 | 5 | 15): Promise<number | null> {
    if (this.busy()) return null;
    this.busy.set(true);
    try {
      const res = await firstValueFrom(
        this.api.recharge(power, bundle, this.newRequestId()),
      );
      this.charges.update((c) => ({ ...c, [power]: res.charges }));
      this.analytics.track('power_recharge', { power, bundle });
      void this.profileStore.refresh();
      return res.charges;
    } catch {
      return null;
    } finally {
      this.busy.set(false);
    }
  }

  /** The active bundle fetch, if any — the identity effect and the shop's
   *  ngOnInit can both request a load in the same tick; share one GET. */
  private bundlesInFlight: Promise<void> | null = null;

  /** Fetch the combined-bundle catalog (idempotent; safe to call on every
   *  shop open — the server filters duel bundles by flag, so a flag flip
   *  shows up on the next visit without a client release). */
  loadBundles(): Promise<void> {
    if (!this.auth.isLoggedIn()) return Promise.resolve();
    if (this.bundlesInFlight) return this.bundlesInFlight;
    this.bundlesInFlight = (async () => {
      try {
        const res = await firstValueFrom(this.api.getBundles());
        this.bundles.set(res.bundles ?? []);
      } catch {
        // Leave the previous value (or null) — the shop keeps its last render.
      } finally {
        this.bundlesInFlight = null;
      }
    })();
    return this.bundlesInFlight;
  }

  /**
   * Buy a combined bundle. One idempotent server-side spend delivers every
   * charge line in the same transaction. The success response carries the new
   * per-power charge TOTALS (merged in directly — no follow-up inventory GET);
   * the Points balance refreshes through the profile store. Returns
   * 'insufficient' when the server refuses for balance (409
   * insufficient_points), false on any other refusal — the caller renders the
   * matching inline error.
   */
  async purchaseBundle(bundleId: string): Promise<boolean | 'insufficient'> {
    if (this.busy()) return false;
    const userId = this.auth.user()?.id;
    if (!userId) return false;
    this.busy.set(true);
    try {
      const res = await firstValueFrom(
        this.api.purchaseBundle(userId, bundleId, this.newRequestId()),
      );
      this.analytics.track('shop_bundle_purchased', { bundle_id: bundleId });
      if (res.charges) {
        this.charges.update((c) => ({ ...c, ...res.charges }));
      }
      void this.profileStore.refresh();
      return true;
    } catch (err) {
      // A refusal usually means the client balance signal was stale-high
      // (spend from another device, refund clawback). Refresh so the shop's
      // bundleCards recompute their shortfall and the card flips from a
      // permanently-failing Buy to "Need N more → Get Points".
      void this.profileStore.refresh();
      const e = err as { error?: { error?: string } };
      return e?.error?.error === 'insufficient_points' ? 'insufficient' : false;
    } finally {
      this.busy.set(false);
    }
  }

  // ── Watch-ad-for-a-charge (Monetization v3 Phase 3, advisory §4) ─────────
  // The +1 charge is granted EXCLUSIVELY by AdMob's server-verified SSV
  // callback; this store only registers the intent, shows the ad, and polls
  // the inventory until the (async) grant lands. AdService lives here — not
  // in <so-power-bar> — so component specs that stub PowersStoreService never
  // construct the real AdMob wrapper.

  /**
   * True when the sheet may offer the ad row. Gates on the DEDICATED power
   * rewarded unit (one AdMob unit has one SSV URL — the Points unit's callback
   * would mint +20 Points, never the charge). Pro users see the row too —
   * rewarded ads are user-initiated; Pro removes forced formats only.
   */
  adRechargeReady(): boolean {
    return this.ad.isPowerRewardedAvailable();
  }

  /** "(N left today)" for the sheet's ad row — read-only, creates no intent. */
  async fetchPowerAdRemaining(): Promise<number | null> {
    try {
      const res = await firstValueFrom(this.api.getPowerAdRemaining());
      return res.remaining_today ?? 0;
    } catch {
      return null;
    }
  }

  /**
   * Register the server-side ad-intent for `power` (the token the SSV grant
   * resolves — the client never names a power at grant time). Called only on
   * tap, never when the sheet merely opens.
   */
  async requestPowerAdIntent(power: PowerKey): Promise<PowerAdIntentOutcome> {
    try {
      const res = await firstValueFrom(this.api.requestPowerAdIntent(power));
      return { intentId: res.intent_id, remainingToday: res.remaining_today };
    } catch (err) {
      const code = (err as { status?: number; error?: { error?: string } });
      if (code?.status === 409 || code?.error?.error === 'cap_reached') {
        return 'cap_reached';
      }
      return null;
    }
  }

  /** True while the power-recharge rewarded ad is on screen. The fullscreen
   *  creative covers the running question, so hosts freeze their game timer on
   *  this — otherwise a 30s ad guarantees the question times out behind it. */
  readonly adShowing = signal(false);

  /**
   * Show the rewarded ad for an already-registered intent. The intent id rides
   * SSV customData when the plugin can carry it; the backend falls back to the
   * user's most recent live intent regardless. Returns true when the user
   * watched to the end (the grant itself still arrives async via SSV).
   */
  async showPowerRechargeAd(intentId: string): Promise<boolean> {
    this.adShowing.set(true);
    try {
      return await this.ad.showRewardedAd('power_charge', {
        ssvUserId: this.auth.user()?.id,
        ssvCustomData: intentId,
        // The dedicated unit whose SSV URL is /api/ads/ssv/power — NEVER the
        // Points unit, whose callback would grant the wrong reward.
        purpose: 'power',
      });
    } finally {
      this.adShowing.set(false);
    }
  }

  /**
   * Poll the inventory until `power`'s charge count rises above its current
   * baseline (the SSV grant is async — mirror of ProfileStore.awaitPointsIncrease).
   * Resolves false on timeout; the grant may still land later.
   */
  async awaitChargeIncrease(
    power: PowerKey,
    timeoutMs = 15000,
    pollMs = 2000,
  ): Promise<boolean> {
    const baseline = this.chargesFor(power);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      try {
        const inv = await firstValueFrom(this.api.getInventory());
        this.charges.set(inv.charges ?? {});
        if ((inv.charges?.[power] ?? 0) > baseline) return true;
      } catch {
        // transient — keep polling until the deadline
      }
    }
    return false;
  }

  private newRequestId(): string {
    try {
      return crypto.randomUUID();
    } catch {
      return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
  }
}
