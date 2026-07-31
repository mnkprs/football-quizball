import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  PowersApiService,
  PowersInventory,
  PowerKey,
  PowerMode,
  UsePowerResult,
} from './powers-api.service';
import { AuthService } from './auth.service';
import { ConfigApiService } from './config-api.service';
import { ProfileStore } from './profile-store.service';
import { AnalyticsService } from './analytics.service';

/**
 * Powers state (Monetization v2 Phase 5): charge inventory + catalog, flag
 * gating, and the use/recharge orchestration shared by every mode host.
 * Effects come back to the CALLER (the mode component applies them); this
 * store owns charges, busy-state, and Points-balance refresh after a spend.
 */
@Injectable({ providedIn: 'root' })
export class PowersStoreService {
  private api = inject(PowersApiService);
  private auth = inject(AuthService);
  private config = inject(ConfigApiService);
  private profileStore = inject(ProfileStore);
  private analytics = inject(AnalyticsService);

  readonly charges = signal<Record<string, number>>({});
  readonly catalog = signal<PowersInventory['catalog'] | null>(null);
  readonly loaded = signal(false);
  readonly busy = signal(false);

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

  private newRequestId(): string {
    try {
      return crypto.randomUUID();
    } catch {
      return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
  }
}
