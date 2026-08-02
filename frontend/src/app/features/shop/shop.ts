import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { ProfileStore } from '../../core/profile-store.service';
import { IapService, IAPProduct } from '../../core/iap.service';
import { PowersStoreService } from '../../core/powers-store.service';
import type { PowerBundle, PowerKey } from '../../core/powers-api.service';
import { ProService } from '../../core/pro.service';
import { AnalyticsService } from '../../core/analytics.service';
import { AuthService } from '../../core/auth.service';
import { AuthModalService } from '../../core/auth-modal.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { ConfigApiService } from '../../core/config-api.service';

/**
 * /shop — the Shop Redesign (claude.ai/design "Shop Redesign.dc.html",
 * approved 2026-08-02). One scrollable screen:
 *
 *   WALLET HERO     — the balance IS the header (58px numeral over the shared
 *                     header-banner photo). Signed-out: value prop + sign-in.
 *   ① MEMBERSHIP    — Pro gold card; tap → the existing upgrade modal
 *                     (ProService.showUpgradeModal). Founders-price framing
 *                     ONLY — forward-looking copy, never a crossed-out "was"
 *                     price (EU Omnibus Art. 6a / FTC 16 CFR 233.1).
 *   ② POINTS PACKS  — consumable IAPs as 88px rows with coin clusters,
 *                     price-ascending. Web / missing metadata → a hint,
 *                     never dead buttons.
 *   ③ POWER BUNDLES — combined charge sets from the server-authoritative
 *                     catalog (GET /api/powers/bundles, flag-filtered), plus
 *                     the 1/5/15 single-charge grid demoted behind a
 *                     collapse. Bundle cards show the à-la-carte total struck
 *                     through with a SAVE-% pill: this is a REAL reference —
 *                     the 1× prices are genuinely charged in-app — so it is
 *                     NOT a fictitious-reference-price violation. The claim's
 *                     basis shares the single shop footnote.
 *
 * The redesign REMOVED the v3-Phase-4 content (themed quizzes) and earn-row
 * sections: quiz unlocks still happen from the quiz surfaces themselves
 * (QuizUnlockService), and the faucet summary moved out of the shop.
 *
 * Insufficient balance on a bundle is NEVER a payment prompt: the card's
 * action becomes "Need N more → Get Points ↑" and scrolls to the packs
 * section (catalog spec hard-constraint #5).
 *
 * All value movement stays on existing rails: IapService (server-credited
 * consumables), PowersStore.recharge / purchaseBundle (ledger spend RPCs).
 * The shop itself never grants anything.
 */

interface PackMeta {
  /** Base Points at the 1¢ anchor (e.g. 500 of the 550 pack). */
  readonly base: number;
  /** Bonus Points on top ("500 + 50 bonus" framing — a real bonus, not a
   *  fabricated discount). */
  readonly bonus: number;
  /** Client-side merchandising badge (no server work; never a price claim). */
  readonly badge?: string;
  /** The MOST-POPULAR visual treatment (accent ring + accent price button). */
  readonly featured?: boolean;
  /** Coins in the cluster illustration (1..5, grows with pack size). */
  readonly coins: number;
}

/** v3 pack ladder — display metadata only; credited amounts are
 *  server-authoritative in the backend's POINTS_PACKS. Rendered
 *  price-ascending (design order). */
const PACK_META: Record<string, PackMeta> = {
  stepovr_points_100: { base: 100, bonus: 0, coins: 1 },
  stepovr_points_210: { base: 200, bonus: 10, coins: 2 },
  stepovr_points_550: { base: 500, bonus: 50, badge: 'MOST POPULAR', featured: true, coins: 3 },
  stepovr_points_1200: { base: 1000, bonus: 200, badge: 'BEST VALUE', coins: 4 },
  stepovr_points_2800: { base: 2000, bonus: 800, coins: 5 },
};

const PACK_DISPLAY_ORDER: readonly string[] = [
  'stepovr_points_100',
  'stepovr_points_210',
  'stepovr_points_550',
  'stepovr_points_1200',
  'stepovr_points_2800',
];

/** Coin-cluster geometry (design: d=34, step=13, hand-tuned tilts). */
const COIN_SIZE = 34;
const COIN_STEP = 13;
const COIN_TILTS = [-7, 5, -4, 8, -6] as const;

const POWER_DEFS: Partial<Record<PowerKey, { glyph: string; name: string; desc: string }>> = {
  fifty_fifty: { glyph: '50:50', name: '50/50', desc: 'Removes two wrong options · solo normal' },
  double_points: { glyph: '2×', name: 'Double', desc: 'Doubles your next correct answer · solo, logo, duels' },
  skip: { glyph: '⏭', name: 'Skip', desc: 'Skips a question · duels only, ×1 per match' },
  letter_reveal: { glyph: 'A_', name: 'Letter reveal', desc: 'Reveals two letters · logo quiz & logo duels' },
};

/** Bundle-card banner art — reuses the shipped mode images (same files the
 *  home mode cards render; nothing new ships in the bundle). The flat scrim
 *  opacity normalizes the five banners to the redesign's common luminance
 *  target so the white italic names read identically everywhere. The design's
 *  hand-tuned values were calibrated against ITS banner exports; these are
 *  the same calibration re-computed against OUR images (measured over the
 *  visible 104px cover-crop at center 45%). */
const BUNDLE_IMG: Record<string, { img: string; scrim: number }> = {
  first_touch: { img: '/blitz-mode.png', scrim: 0.14 },
  derby_day: { img: '/duel-mode.png', scrim: 0.58 },
  crest_collector: { img: '/logo-quiz.png', scrim: 0.17 },
  match_winner: { img: '/solo-mode.png', scrim: 0.55 },
  full_kit: { img: '/mayhem-mode.png', scrim: 0.52 },
};

interface CoinSpec {
  readonly left: number;
  readonly tilt: number;
  readonly z: number;
}

interface PackCard {
  readonly product: IAPProduct;
  readonly meta: PackMeta;
  readonly totalPoints: number;
  readonly coins: readonly CoinSpec[];
  readonly clusterW: number;
}

interface BundleCard {
  readonly id: string;
  readonly name: string;
  readonly tag: string;
  /** Contents as list rows: "5×" + the power's display name. */
  readonly chips: ReadonlyArray<{ count: string; label: string }>;
  readonly price: number;
  readonly listPrice: number;
  readonly savePercent: number;
  readonly img: string;
  /** Flat darkening overlay opacity for this banner (see BUNDLE_IMG). */
  readonly scrim: number;
  /** Points missing at the current balance; 0 = affordable. */
  readonly shortBy: number;
  readonly best: boolean;
}

interface PowerRow {
  readonly key: PowerKey;
  readonly glyph: string;
  readonly name: string;
  readonly desc: string;
  readonly singles: ReadonlyArray<{ size: 1 | 5 | 15; cost: number }>;
}

@Component({
  selector: 'app-shop',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './shop.html',
  styleUrl: './shop.css',
})
export class ShopComponent implements OnInit, OnDestroy {
  private analytics = inject(AnalyticsService);
  private shellUi = inject(ShellUiService);
  private config = inject(ConfigApiService);
  readonly profileStore = inject(ProfileStore);
  readonly powersStore = inject(PowersStoreService);
  readonly iap = inject(IapService);
  readonly pro = inject(ProService);
  readonly auth = inject(AuthService);
  private authModal = inject(AuthModalService);

  private packsSection = viewChild<ElementRef<HTMLElement>>('packsSection');

  /** Live StepOvr Points balance — the wallet hero's headline number. */
  readonly balance = this.profileStore.stepOvrPoints;
  readonly balanceText = computed(() => this.fmt(this.balance()));

  readonly buyingPack = signal(false);
  readonly packError = signal('');
  readonly powerError = signal('');
  readonly bundleError = signal('');
  readonly singlesOpen = signal(false);

  /** "the App Store" / "Google Play" for the purchase-in-flight line. */
  readonly storeName =
    Capacitor.getPlatform() === 'android' ? 'Google Play' : 'the App Store';

  /** Points packs with store metadata, price-ascending. Empty on web / when
   *  the native store returned no pricing — the template renders a hint
   *  instead (never a purchasable-looking card without a real price). */
  readonly packCards = computed<PackCard[]>(() => {
    const byId = new Map(
      this.iap
        .products()
        .filter((p) => p.type === 'consumable' && p.price)
        .map((p) => [p.id, p]),
    );
    const cards: PackCard[] = [];
    for (const id of PACK_DISPLAY_ORDER) {
      const product = byId.get(id);
      const meta = PACK_META[id];
      if (!product || !meta) continue;
      cards.push({
        product,
        meta,
        totalPoints: meta.base + meta.bonus,
        coins: Array.from({ length: meta.coins }, (_, i) => ({
          left: i * COIN_STEP,
          tilt: COIN_TILTS[i],
          z: i + 1,
        })),
        clusterW: COIN_SIZE + COIN_STEP * (meta.coins - 1),
      });
    }
    return cards;
  });

  /** Combined bundles from the server catalog (already flag-filtered), with
   *  affordability against the live balance. */
  readonly bundleCards = computed<BundleCard[]>(() => {
    const bundles = this.powersStore.bundles();
    if (!bundles) return [];
    const balance = this.balance();
    return bundles.map((b: PowerBundle) => {
      const art = BUNDLE_IMG[b.id] ?? { img: '/solo-mode.png', scrim: 0.2 };
      return {
        id: b.id,
        name: b.name,
        tag: b.tag,
        chips: b.contents.map((c) => ({
          count: `${c.count}×`,
          label: POWER_DEFS[c.power]?.name ?? c.power.replace(/_/g, ' '),
        })),
        price: b.price,
        listPrice: b.listPrice,
        savePercent: b.savePercent,
        img: art.img,
        scrim: art.scrim,
        shortBy: Math.max(0, b.price - balance),
        best: b.id === 'full_kit',
      };
    });
  });

  /** One collapsible row per available power (1/5/15 singles). Powers whose
   *  every usable surface is a duel mode stay hidden while powers.duel is
   *  dark — the same gate the server enforces on use. */
  readonly powerRows = computed<PowerRow[]>(() => {
    const catalog = this.powersStore.catalog();
    if (!catalog) return [];
    const duelOn = this.config.featureFlags().powers?.duel === true;
    return (Object.keys(catalog) as PowerKey[])
      .filter((key) => {
        const def = catalog[key];
        if (!def?.available) return false;
        const modes = def.modes ?? [];
        const duelOnly =
          modes.length > 0 && modes.every((m) => m === 'duel' || m === 'duel_logo');
        return duelOn || !duelOnly;
      })
      .map((key) => {
        const def = POWER_DEFS[key];
        return {
          key,
          glyph: def?.glyph ?? key.replace(/_/g, ' '),
          name: def?.name ?? key.replace(/_/g, ' '),
          desc: def?.desc ?? '',
          singles: ([1, 5, 15] as const).map((size) => ({
            size,
            cost: catalog[key].bundles[String(size) as '1' | '5' | '15'] ?? 0,
          })),
        };
      });
  });

  ngOnInit(): void {
    // Tab pages opt into the shell top-nav bar (home-only otherwise).
    this.shellUi.showTopNavBar.set(true);
    this.analytics.track('shop_viewed', {});
    void this.powersStore.ensureLoaded();
    void this.powersStore.loadBundles();
    void this.profileStore.loadProfile();
    if (!this.iap.initialized()) {
      void this.iap.initialize();
    }
  }

  ngOnDestroy(): void {
    // MANDATORY reset — see ShellUiService.showTopNavBar doc-comment.
    this.shellUi.showTopNavBar.set(false);
  }

  fmt(n: number): string {
    return n.toLocaleString('en-US');
  }

  /**
   * Real-money equivalent of a Points price at the disclosed 1pt = 1¢ base
   * rate (EU virtual-currency transparency). The basis is disclosed ONCE in
   * the shop footnote — never beside a specific pack, whose bonus Points give
   * it a different effective rate.
   */
  approxUsd(points: number): string {
    return `≈ $${(points / 100).toFixed(2)}`;
  }

  /** Signed-out hero CTA. */
  signIn(): void {
    this.authModal.open();
  }

  /** ① Membership → the existing upgrade modal (purchase logic lives there). */
  openPro(): void {
    if (!this.auth.isLoggedIn()) {
      this.authModal.open();
      return;
    }
    if (this.pro.isPro()) return;
    this.analytics.track('shop_section_tapped', { section: 'pro' });
    this.pro.triggerContext.set('general');
    this.pro.showUpgradeModal.set(true);
  }

  /** ② Consumable Points pack — credited server-side via validate-receipt;
   *  the store transaction is finished only after the credit lands. */
  async buyPack(productId: string): Promise<void> {
    // A store purchase without a session can charge real money whose credit
    // can never land: validate-receipt is auth-gated, so the transaction is
    // never finished and the credit arrives late into WHICHEVER account signs
    // in next. Gate the START of the purchase, like every other cash surface.
    if (!this.auth.isLoggedIn()) {
      this.authModal.open();
      return;
    }
    if (this.buyingPack()) return;
    this.analytics.track('shop_section_tapped', { section: 'packs', item: productId });
    this.buyingPack.set(true);
    this.packError.set('');
    try {
      await this.iap.purchasePointsPack(productId);
    } catch {
      this.packError.set("Purchase didn't complete. Please try again.");
    } finally {
      this.buyingPack.set(false);
    }
  }

  /** ③ Combined bundle — one idempotent server spend delivers every charge
   *  line. The unaffordable path never reaches here (the card's action is
   *  the scroll-to-packs shortfall button instead). */
  async buyBundleCard(card: BundleCard): Promise<void> {
    if (this.powersStore.busy() || card.shortBy > 0) return;
    this.analytics.track('shop_section_tapped', { section: 'bundles', item: card.id });
    this.bundleError.set('');
    const result = await this.powersStore.purchaseBundle(card.id);
    if (result === 'insufficient') {
      // The client balance was stale-high; the store already refreshed it, so
      // the card is flipping to "Need N more → Get Points" — explain why.
      this.bundleError.set('Not enough Points for this bundle — grab a pack above.');
    } else if (!result) {
      this.bundleError.set("Couldn't complete the bundle purchase. Please try again.");
    }
  }

  /** Shortfall action — routes to the packs section, NEVER to a payment
   *  sheet (catalog spec hard-constraint #5). */
  goGetPoints(card: BundleCard): void {
    this.analytics.track('shop_section_tapped', {
      section: 'bundles_shortfall',
      item: card.id,
    });
    this.packsSection()?.nativeElement.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  }

  /** ③b Single charges — Points spend via the store's ledger-backed recharge. */
  async buySingle(power: PowerKey, size: 1 | 5 | 15, cost: number): Promise<void> {
    if (this.powersStore.busy()) return;
    this.analytics.track('shop_section_tapped', {
      section: 'powers',
      item: `${power}_x${size}`,
    });
    if (this.balance() < cost) {
      this.powerError.set('Not enough Points — grab a pack above.');
      return;
    }
    this.powerError.set('');
    const charges = await this.powersStore.recharge(power, size);
    if (charges === null) {
      this.powerError.set("Couldn't recharge. Please try again.");
    }
  }

  toggleSingles(): void {
    this.singlesOpen.update((open) => !open);
  }

  ownedText(key: PowerKey): string {
    const owned = this.powersStore.chargesFor(key);
    return owned > 0 ? `${owned} owned` : 'None owned';
  }

  ownedSome(key: PowerKey): boolean {
    return this.powersStore.chargesFor(key) > 0;
  }
}
