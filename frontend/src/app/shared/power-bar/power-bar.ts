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

  readonly removed = output<string[]>();
  /** fifty_fifty on typed-answer hosts: the two standing candidates. */
  readonly choices = output<string[]>();
  readonly revealed = output<Array<{ index: number; char: string }>>();
  readonly armed = output<void>();

  /** Recharge sheet state: which power is being recharged, or null. */
  readonly rechargeFor = signal<PowerKey | null>(null);
  readonly rechargeError = signal('');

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

  async onChip(power: PowerKey): Promise<void> {
    if (this.disabled() || this.store.busy()) return;
    if (this.store.chargesFor(power) <= 0) {
      this.rechargeError.set('');
      this.rechargeFor.set(power);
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
  }

  /** Consumable Points packs (native store metadata; empty on web). */
  readonly packProducts = computed<IAPProduct[]>(() =>
    this.iap.products().filter((p) => p.type === 'consumable' && p.price),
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
