import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  PowersStoreService,
} from '../../core/powers-store.service';
import type { PowerKey, PowerMode } from '../../core/powers-api.service';
import { IapService, IAPProduct } from '../../core/iap.service';

interface PowerChip {
  key: PowerKey;
  label: string;
  title: string;
}

const CHIP_DEFS: Record<string, Omit<PowerChip, 'key'>> = {
  fifty_fifty: { label: '50:50', title: 'Remove two wrong answers' },
  double_points: { label: '2×', title: 'Double the Points you earn this game' },
  letter_reveal: { label: 'A_', title: 'Reveal two letters of the answer' },
  skip: { label: '⏭', title: 'Skip this question — for BOTH players' },
};

/**
 * <so-power-bar> — the powers chip row for the canonical question chrome
 * (Monetization v2 Phase 5). One implementation, every chrome host inherits.
 * Effects are applied SERVER-SIDE; this bar only relays them to the host:
 *   (removed)  → 50/50's removed options (host hides them)
 *   (revealed) → letter-reveal positions (host renders the hint)
 *   (armed)    → 2x armed for this game
 * Hardcore hosts render the bar with [hardcoreBadge]=true — a "no powers"
 * marker (the differentiator), never buttons. Flag-gated via PowersStore.
 */
@Component({
  selector: 'so-power-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './power-bar.html',
  styleUrl: './power-bar.css',
})
export class PowerBarComponent {
  readonly store = inject(PowersStoreService);
  readonly iap = inject(IapService);

  readonly mode = input.required<PowerMode>();
  /** Current question's pool id (required for 50/50 / letter reveal). */
  readonly questionId = input<string | null>(null);
  /** Hardcore: render the powers-free badge instead of chips. */
  readonly hardcoreBadge = input<boolean>(false);
  /** Disable chips (e.g. during reveal or submit). */
  readonly disabled = input<boolean>(false);
  /**
   * Duel host: the DUEL owns the spend (per-duel caps, race arbitration and
   * refunds are all duel-side), so the bar emits (used) instead of calling
   * PowersStore.use. It also suppresses every real-money surface — soliciting
   * a purchase under a running question clock is the dark pattern regulators
   * cite, so cash stays on the post-duel screen.
   */
  readonly inDuel = input<boolean>(false);
  /** Per-duel uses already spent, keyed by power — caps out a chip rather
   *  than offering a tap the server will reject. */
  readonly usedCounts = input<Record<string, number>>({});

  readonly removed = output<string[]>();
  /** Duel host: the caller performs the spend itself. */
  readonly used = output<PowerKey>();
  /** fifty_fifty on typed-answer hosts: the two standing candidates. */
  readonly choices = output<string[]>();
  readonly revealed = output<Array<{ index: number; char: string }>>();
  readonly armed = output<void>();

  /** Recharge sheet state: which power is being recharged, or null. */
  readonly rechargeFor = signal<PowerKey | null>(null);
  readonly rechargeError = signal('');

  // ── Watch-ad-for-a-charge row (Monetization v3 Phase 3, advisory §4) ──────
  /** True when the sheet may show the ad row: never in duels or hardcore, and
   *  only when a rewarded ad is actually preloaded (no dead buttons on
   *  no-fill/offline). Evaluated at sheet-open time. */
  readonly adAvailable = signal(false);
  /** "(N left today)" — null until lazily fetched when the sheet opens. */
  readonly adRemaining = signal<number | null>(null);
  /** idle → pending (SSV verification poll) → timeout (grant still en route). */
  readonly adPhase = signal<'idle' | 'pending' | 'timeout'>('idle');

  readonly visible = computed(
    () => this.hardcoreBadge() || this.store.powersEnabledFor(this.mode()),
  );

  readonly chips = computed<PowerChip[]>(() => {
    const catalog = this.store.catalog();
    if (!catalog) return [];
    const mode = this.mode();
    // Hardcore modes never render chips — the powers-free tier.
    if (mode === 'logo_quiz_hardcore' || mode === 'solo_hardcore') return [];
    return (Object.keys(CHIP_DEFS) as PowerKey[])
      .filter((k) => catalog[k]?.available && catalog[k].modes.includes(mode))
      .map((k) => ({ key: k, ...CHIP_DEFS[k] }));
  });

  readonly bundleOptions: ReadonlyArray<1 | 5 | 15> = [1, 5, 15];

  bundlePrice(power: PowerKey, bundle: 1 | 5 | 15): number {
    return this.store.catalog()?.[power]?.bundles?.[String(bundle) as '1' | '5' | '15'] ?? 0;
  }

  /** Per-duel cap for a power, or null outside duels. */
  duelCapFor(power: PowerKey): number | null {
    return this.store.catalog()?.[power]?.duelCap ?? null;
  }

  /** True when this duel's allowance for the power is spent. */
  capReached(power: PowerKey): boolean {
    if (!this.inDuel()) return false;
    const cap = this.duelCapFor(power);
    if (cap == null) return true;
    return (this.usedCounts()[power] ?? 0) >= cap;
  }

  async onChip(power: PowerKey): Promise<void> {
    if (this.disabled() || this.store.busy()) return;
    if (this.capReached(power)) return;
    if (this.store.chargesFor(power) <= 0) {
      this.rechargeError.set('');
      this.rechargeFor.set(power);
      // Ad row: hidden in duels and hardcore, and when no ad is preloaded.
      // The remaining-count fetch is lazy (sheet open), the intent POST is
      // lazier still (only on tap).
      const adOk =
        !this.inDuel() && !this.hardcoreBadge() && this.store.adRechargeReady();
      this.adAvailable.set(adOk);
      if (adOk) void this.loadAdRemaining();
      return;
    }
    if (this.inDuel()) {
      // The duel performs the spend — it alone knows the caps and the race.
      this.used.emit(power);
      return;
    }
    const res = await this.store.use(
      power,
      this.mode(),
      this.questionId() ?? undefined,
    );
    if (!res) return;
    if (res.removed) this.removed.emit(res.removed);
    if (res.choices) this.choices.emit(res.choices);
    if (res.revealed) this.revealed.emit(res.revealed);
    if (res.doubleActive) this.armed.emit();
  }

  async onRecharge(bundle: 1 | 5 | 15): Promise<void> {
    const power = this.rechargeFor();
    if (!power) return;
    const price = this.bundlePrice(power, bundle);
    if (this.store.pointsBalance() < price) {
      this.rechargeError.set('Not enough Points — earn more first.');
      return;
    }
    const charges = await this.store.recharge(power, bundle);
    if (charges === null) {
      this.rechargeError.set("Couldn't recharge. Please try again.");
      return;
    }
    this.rechargeFor.set(null);
  }

  closeRecharge(): void {
    this.rechargeFor.set(null);
    this.rechargeError.set('');
    this.adPhase.set('idle');
    this.adRemaining.set(null); // refetch next open — the day may roll over
  }

  private async loadAdRemaining(): Promise<void> {
    const remaining = await this.store.fetchPowerAdRemaining();
    if (remaining === null) {
      // Count unavailable → hide the row rather than show a dead button.
      this.adAvailable.set(false);
      return;
    }
    this.adRemaining.set(remaining);
  }

  /**
   * Watch-ad flow: register the server-side intent (the token the SSV grant
   * resolves), show the ad, then poll charges — the reward is granted ONLY by
   * AdMob's verified server callback, so it arrives for the next question,
   * never "instantly".
   */
  async onWatchAd(): Promise<void> {
    const power = this.rechargeFor();
    if (!power || this.adPhase() !== 'idle') return;
    if ((this.adRemaining() ?? 0) <= 0) return;
    this.rechargeError.set('');

    const intent = await this.store.requestPowerAdIntent(power);
    if (intent === 'cap_reached') {
      this.adRemaining.set(0);
      return;
    }
    if (!intent) {
      this.rechargeError.set("Couldn't start the ad. Please try again.");
      return;
    }

    const watched = await this.store.showPowerRechargeAd(intent.intentId);
    if (!watched) {
      this.rechargeError.set('No ad available right now. Please try again.');
      return;
    }

    this.adPhase.set('pending');
    const landed = await this.store.awaitChargeIncrease(power);
    if (landed) {
      // The chip count has already ticked up from the poll; close the sheet.
      this.closeRecharge();
      return;
    }
    // SSV is async — the grant may still land. Honest, dismissible state.
    this.adPhase.set('timeout');
    this.adRemaining.set(Math.max(intent.remainingToday - 1, 0));
  }

  /**
   * Consumable Points packs (native store metadata; empty on web). Never
   * offered inside a live duel — a real-money decision under a running
   * question clock is exactly the purchase-pressure pattern to avoid.
   */
  readonly packProducts = computed<IAPProduct[]>(() =>
    this.inDuel()
      ? []
      : this.iap.products().filter((p) => p.type === 'consumable' && p.price),
  );

  readonly buyingPack = signal(false);

  /** Buy a Points pack — credited server-side via validate-receipt. */
  async buyPack(productId: string): Promise<void> {
    if (this.buyingPack()) return;
    this.buyingPack.set(true);
    this.rechargeError.set('');
    try {
      await this.iap.purchasePointsPack(productId);
    } catch {
      this.rechargeError.set("Purchase didn't complete. Please try again.");
    } finally {
      this.buyingPack.set(false);
    }
  }
}
