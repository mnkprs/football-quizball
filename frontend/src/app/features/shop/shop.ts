import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { ProfileStore } from '../../core/profile-store.service';
import { IapService, IAPProduct } from '../../core/iap.service';
import { PowersStoreService } from '../../core/powers-store.service';
import type { PowerKey } from '../../core/powers-api.service';
import { ProService } from '../../core/pro.service';
import { QuizUnlockService } from '../../core/quiz-unlock.service';
import { AnalyticsService } from '../../core/analytics.service';
import { AuthService } from '../../core/auth.service';
import { AuthModalService } from '../../core/auth-modal.service';
import { ShellUiService } from '../../core/shell-ui.service';
import { THEMED_QUIZZES, type ThemedQuiz } from '../quizzes/themed-quizzes';

/**
 * /shop — Monetization v3 Phase 4. The center bottom-navbar slot's commerce
 * hub: one scrollable screen with four sections + an earn row.
 *
 *   ① PRO HERO      — lifetime + subs summary; tap → the existing upgrade
 *                     modal (ProService.showUpgradeModal). Founders-price
 *                     framing ONLY: forward-looking copy, never a crossed-out
 *                     "was" price (fictitious-reference-price violation — EU
 *                     Omnibus Art. 6a / FTC 16 CFR 233.1; see upgrade-modal).
 *   ② POINTS PACKS  — consumable IAPs from the native store catalog. Web /
 *                     missing metadata → a hint, never dead buttons (same
 *                     degradation as the power-bar recharge sheet).
 *   ③ POWER BUNDLES — 1/5/15 per available power, Points-priced via
 *                     PowersStore.recharge(). This section visually teaches
 *                     "packs buy Points, Points buy powers".
 *   ④ CONTENT       — themed/event quizzes with Points price + owned state;
 *                     locked → the existing QuizUnlockService modal (rendered
 *                     globally by the shell), owned → straight into the quiz.
 *   ⑤ EARN ROW      — read-only faucet summary (streak claim state, rewarded
 *                     ads cap). Showing the faucet next to the sinks builds
 *                     trust; it grants nothing itself.
 *
 * EU virtual-currency transparency (advisory §6.2): every Points-PRICED item
 * shows a real-money equivalent "≈ $X.XX" at the 1pt = 1¢ base rate, with one
 * footnote disclosing the basis. The rate line is NEVER printed beside a
 * specific pack (bigger packs include bonus Points, so their effective rate
 * differs from the base rate).
 *
 * All value movement stays on existing rails: IapService (server-credited
 * consumables), PowersStore.recharge (ledger spend RPC), QuizUnlockService
 * (server-authoritative unlock spend). The shop itself never grants anything.
 */

interface PackMeta {
  /** Base Points at the 1¢ anchor (e.g. 500 of the 550 pack). */
  readonly base: number;
  /** Bonus Points on top ("500 + 50 BONUS" framing — a real bonus, not a
   *  fabricated discount). */
  readonly bonus: number;
  /** Client-side merchandising badge (no server work; never a price claim). */
  readonly badge?: string;
}

/** v3 pack ladder — display metadata only; credited amounts are
 *  server-authoritative in the backend's POINTS_PACKS. */
const PACK_META: Record<string, PackMeta> = {
  stepovr_points_100: { base: 100, bonus: 0 },
  stepovr_points_210: { base: 200, bonus: 10 },
  stepovr_points_550: { base: 500, bonus: 50, badge: 'MOST POPULAR' },
  stepovr_points_1200: { base: 1000, bonus: 200, badge: 'BEST VALUE' },
  stepovr_points_2800: { base: 2000, bonus: 800 },
};

/** Shop display order — most-popular first (advisory §5), then price-ascending. */
const PACK_DISPLAY_ORDER: readonly string[] = [
  'stepovr_points_550',
  'stepovr_points_100',
  'stepovr_points_210',
  'stepovr_points_1200',
  'stepovr_points_2800',
];

const POWER_DEFS: Partial<Record<PowerKey, { name: string; desc: string }>> = {
  fifty_fifty: { name: '50:50', desc: 'Remove two wrong options' },
  double_points: { name: '2×', desc: 'Double what you earn on your next correct answer' },
  letter_reveal: { name: 'Letter Reveal', desc: 'Reveal two letters of the answer' },
  skip: { name: 'Skip', desc: 'Skip the question — a replacement is drawn' },
  time_plus: { name: 'Extra Time', desc: 'More seconds on the clock' },
  second_chance: { name: 'Second Chance', desc: 'One more try after a miss' },
};

interface PowerRow {
  readonly key: PowerKey;
  readonly name: string;
  readonly desc: string;
  readonly bundles: ReadonlyArray<{ size: 1 | 5 | 15; cost: number }>;
}

interface PackCard {
  readonly product: IAPProduct;
  readonly meta: PackMeta;
  readonly totalPoints: number;
}

@Component({
  selector: 'app-shop',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './shop.html',
  styleUrl: './shop.css',
})
export class ShopComponent implements OnInit, OnDestroy {
  private router = inject(Router);
  private analytics = inject(AnalyticsService);
  private shellUi = inject(ShellUiService);
  private quizUnlock = inject(QuizUnlockService);
  readonly profileStore = inject(ProfileStore);
  readonly powersStore = inject(PowersStoreService);
  readonly iap = inject(IapService);
  readonly pro = inject(ProService);
  readonly auth = inject(AuthService);
  private authModal = inject(AuthModalService);

  /** Live StepOvr Points balance for the pinned chip. */
  readonly balance = this.profileStore.stepOvrPoints;

  /** Themed-quiz catalog for the content section (display costs — the spend
   *  endpoint reads the authoritative cost from the backend registry). */
  readonly quizzes: readonly ThemedQuiz[] = THEMED_QUIZZES;

  readonly buyingPack = signal(false);
  readonly packError = signal('');
  readonly powerError = signal('');

  /** Points packs with store metadata. Empty on web / when the native store
   *  returned no pricing — the template renders a hint instead (never a
   *  purchasable-looking card without a real price). */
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
      cards.push({ product, meta, totalPoints: meta.base + meta.bonus });
    }
    return cards;
  });

  /** One row per available power from the server catalog, with 1/5/15
   *  Points-priced bundles. */
  readonly powerRows = computed<PowerRow[]>(() => {
    const catalog = this.powersStore.catalog();
    if (!catalog) return [];
    return (Object.keys(catalog) as PowerKey[])
      .filter((key) => catalog[key]?.available)
      .map((key) => {
        const def = POWER_DEFS[key];
        return {
          key,
          name: def?.name ?? key.replace(/_/g, ' '),
          desc: def?.desc ?? '',
          bundles: ([1, 5, 15] as const).map((size) => ({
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
    void this.profileStore.loadProfile();
    if (!this.iap.initialized()) {
      void this.iap.initialize();
    }
  }

  ngOnDestroy(): void {
    // MANDATORY reset — see ShellUiService.showTopNavBar doc-comment.
    this.shellUi.showTopNavBar.set(false);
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

  /** ① Pro hero → the existing upgrade modal (purchase logic lives there). */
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

  /** ③ Power bundle — Points spend via the store's ledger-backed recharge. */
  async buyBundle(power: PowerKey, size: 1 | 5 | 15, cost: number): Promise<void> {
    if (this.powersStore.busy()) return;
    this.analytics.track('shop_section_tapped', {
      section: 'powers',
      item: `${power}_x${size}`,
    });
    if (this.balance() < cost) {
      this.powerError.set(
        'Not enough Points — grab a pack above or earn more below.',
      );
      return;
    }
    this.powerError.set('');
    const charges = await this.powersStore.recharge(power, size);
    if (charges === null) {
      this.powerError.set("Couldn't recharge. Please try again.");
    }
  }

  /** ④ Content — owned quizzes open directly; locked ones go through the
   *  existing unlock modal (rendered globally by the shell). */
  goQuiz(quiz: ThemedQuiz): void {
    this.analytics.track('shop_section_tapped', { section: 'content', item: quiz.quizKey });
    if (!this.auth.isLoggedIn()) {
      this.authModal.open();
      return;
    }
    if (this.profileStore.isQuizUnlocked(quiz.quizKey)) {
      void this.router.navigate([quiz.route]);
    } else {
      this.quizUnlock.open(quiz);
    }
  }

  isOwned(quiz: ThemedQuiz): boolean {
    return this.profileStore.isQuizUnlocked(quiz.quizKey);
  }

  /** ⑤ Earn row — read-only streak-claim state (cheap: envelope siblings of
   *  the profile fetch; no extra HTTP). */
  streakLine(): string {
    if (this.profileStore.streakRewardClaimable()) {
      return 'Daily streak reward is ready — claim it on the Home screen.';
    }
    if (this.profileStore.streakRewardClaimedToday()) {
      return 'Daily streak reward claimed today.';
    }
    return 'Keep your daily streak going to earn Points.';
  }
}
