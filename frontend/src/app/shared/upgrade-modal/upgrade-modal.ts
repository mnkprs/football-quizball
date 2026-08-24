import { Component, inject, signal, computed, OnInit, ChangeDetectionStrategy, HostListener } from '@angular/core';
import { A11yModule } from '@angular/cdk/a11y';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Capacitor } from '@capacitor/core';
import { ProService } from '../../core/pro.service';
import { IapService, IAPProduct } from '../../core/iap.service';
import { AnalyticsService } from '../../core/analytics.service';
import { AuthService } from '../../core/auth.service';
import { AuthModalService } from '../../core/auth-modal.service';
import { AdService } from '../../core/ad.service';
import { ProfileStore } from '../../core/profile-store.service';
import { DuelApiService } from '../../features/duel/duel-api.service';
import { PRO_FAUCET_BONUS_PCT, PRO_WELCOME_POINTS } from '../../core/pro-points.constants';

/**
 * A Points-priced alternative to purchasing, contextual to why the modal
 * opened (Monetization v2 Phase 3). The user SPENDS Stepover Points on the
 * context reward; if short on Points, they EARN them by watching a rewarded
 * ad (+POINTS_PER_AD via the server-verified SSV callback).
 */
interface PointsOffer {
  kind: 'duel';
  label: string;
  cost: number;
  grantedLabel: string;
}

/** The three purchasable Pro plans, in the order the sheet lists them. */
export type PlanId = 'monthly' | 'yearly' | 'lifetime';

/** A row in the plan radiogroup — store-localized price, never hardcoded. */
interface PlanRow {
  id: PlanId;
  name: string;
  sub: string;
  /** Empty string renders no badge. */
  badge: string;
  price: string;
  /**
   * Stepover Points credited when Pro is first activated on this plan
   * (server-authoritative; mirrored from PRO_WELCOME_POINTS for copy only).
   */
  points: number;
}

@Component({
  selector: 'app-upgrade-modal',
  standalone: true,
  imports: [A11yModule],
  templateUrl: './upgrade-modal.html',
  styleUrl: './upgrade-modal.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UpgradeModalComponent implements OnInit {
  pro = inject(ProService);
  iap = inject(IapService);
  private router = inject(Router);
  private analytics = inject(AnalyticsService);
  private auth = inject(AuthService);
  private authModal = inject(AuthModalService);
  private ad = inject(AdService);
  private profileStore = inject(ProfileStore);
  private duelApi = inject(DuelApiService);

  state = signal<'idle' | 'loading' | 'purchasing' | 'success' | 'error'>('loading');
  errorMessage = signal('');

  /** Points earned per fully-watched rewarded ad (mirrors backend AD_REWARD). */
  readonly POINTS_PER_AD = 20;

  /** Points offer CTA state, tracked separately from the purchase `state`. */
  rewardedState = signal<'idle' | 'watching' | 'spending' | 'granted' | 'earned'>('idle');
  rewardedError = signal('');
  /** Label shown in the granted/earned confirmation state. */
  rewardedResultLabel = signal('');
  /**
   * True when a watched ad's SSV credit hasn't landed yet, so the confirmation
   * renders as pending (clock) rather than done (check). Display only — the
   * grant itself remains server-authoritative.
   */
  rewardedPending = signal(false);

  /** Live Points balance (server-authoritative, from the profile). */
  readonly pointsBalance = this.profileStore.stepOvrPoints;

  /**
   * The Points-priced alternative for the current context, or null when none
   * applies (Pro users need neither; the spend endpoints are native+web, but
   * EARNING via rewarded ads is native-only — the template gates the watch CTA
   * on canWatchForPoints).
   *   • duel context → "+1 duel today" (purchase_duel_bonus, once/day)
   * The logo context deliberately has NO Points offer: the "+10 logos" unlock
   * was removed (2026-08) — in logo context the modal is a pure Pro pitch.
   */
  readonly rewardedOffer = computed<PointsOffer | null>(() => {
    if (this.pro.isPro()) return null;
    switch (this.pro.triggerContext()) {
      case 'duel':
        return {
          kind: 'duel',
          label: '+1 duel today',
          cost: 20,
          grantedLabel: '+1 duel added — go play!',
        };
      default:
        return null;
    }
  });

  /** Whether the current balance covers the offer. */
  readonly canAffordOffer = computed(() => {
    const offer = this.rewardedOffer();
    return !!offer && this.pointsBalance() >= offer.cost;
  });

  /** Rewarded earning is native-only (AdMob SSV). */
  readonly canWatchForPoints = computed(
    () => !this.pro.isPro() && Capacitor.isNativePlatform(),
  );

  /** Localized product info from the native store. */
  lifetimeProduct = signal<IAPProduct | null>(null);
  monthlyProduct = signal<IAPProduct | null>(null);
  yearlyProduct = signal<IAPProduct | null>(null);

  /**
   * Plan selection (one radiogroup + one CTA, replacing the three stacked
   * purchase buttons). Lifetime is preselected as the value anchor; the
   * subscription rows only exist when the native store returned metadata,
   * so on web the group collapses to lifetime alone.
   */
  readonly selectedPlan = signal<PlanId>('lifetime');

  readonly plans = computed<PlanRow[]>(() => {
    const rows: PlanRow[] = [];
    const monthly = this.monthlyProduct();
    const yearly = this.yearlyProduct();
    // Subscription rows must state the auto-renewing term in-app (App Review
    // 3.1.2(c): title, length, price + legal links on the paywall itself).
    if (monthly) {
      rows.push({
        id: 'monthly',
        name: 'Monthly',
        sub: 'Auto-renews every month · cancel anytime',
        badge: '',
        price: monthly.price ?? '',
        points: PRO_WELCOME_POINTS.monthly,
      });
    }
    if (yearly) {
      rows.push({
        id: 'yearly',
        name: 'Yearly',
        sub: 'Auto-renews every year · cancel anytime',
        badge: this.yearlySavingsBadge(),
        price: yearly.price ?? '',
        points: PRO_WELCOME_POINTS.yearly,
      });
    }
    // Lifetime always renders — it is the anchor, and it is the only plan
    // available on web (where the store returns no metadata at all).
    rows.push({
      id: 'lifetime',
      name: 'Lifetime',
      sub: this.launchOfferActive
        ? 'Price rises after launch · one-time · keep forever'
        : 'One-time — keep it forever',
      badge: this.launchOfferActive ? this.launchBadgeLabel : 'BEST VALUE',
      price: this.lifetimeProduct()?.price ?? '',
      points: PRO_WELCOME_POINTS.lifetime,
    });
    return rows;
  });

  /**
   * Points credited by the activation that just succeeded — server-reported
   * on /validate-receipt (0 on restores / re-validations, which never
   * re-grant), so the success sheet only ever states what actually landed.
   */
  readonly welcomePoints = computed(() => this.iap.lastWelcomePoints());

  /** The "+50% Points" rail line — one string, both rails (mirrors the server rate). */
  readonly proBonusLabel = `+${PRO_FAUCET_BONUS_PCT}% Points on everything you earn`;

  /**
   * Yearly-vs-monthly savings badge.
   *
   * Unlike the founders framing (forward-looking, no reference price), this IS
   * a genuine comparison: both plans are concurrently offered and actually
   * charged at these prices, which is what makes a %-claim legitimate here.
   *
   * Computed from the store's NUMERIC `priceMicros`, never by parsing the
   * localized `price` strings — those vary by locale ("€14,99", "¥1,500") and
   * parsing them would eventually produce a false claim. Bails out entirely
   * unless both numeric prices exist in the SAME currency, and rounds DOWN so
   * the number can only ever understate the saving.
   */
  private yearlySavingsBadge(): string {
    const monthly = this.monthlyProduct();
    const yearly = this.yearlyProduct();
    if (!monthly?.priceMicros || !yearly?.priceMicros) return '';
    if (!monthly.currency || monthly.currency !== yearly.currency) return '';

    const twelveMonths = monthly.priceMicros * 12;
    if (twelveMonths <= yearly.priceMicros) return '';

    const pct = Math.floor((1 - yearly.priceMicros / twelveMonths) * 100);
    // Below ~5% the badge is noise, not an argument.
    return pct >= 5 ? `SAVE ${pct}%` : '';
  }

  /** Guards against a selection that no longer exists (e.g. web). */
  readonly effectivePlan = computed<PlanId>(() => {
    const selected = this.selectedPlan();
    return this.plans().some(p => p.id === selected) ? selected : 'lifetime';
  });

  ngOnInit(): void {
    this.loadProducts();
  }

  private async loadProducts(): Promise<void> {
    this.state.set('loading');
    try {
      if (!this.iap.initialized()) {
        await this.iap.initialize();
      }
      const products = this.iap.getProducts();
      this.lifetimeProduct.set(products.find(p => p.id === 'stepovr_pro_lifetime_v2') ?? null);
      this.monthlyProduct.set(products.find(p => p.id === 'stepovr_pro_monthly_v2') ?? null);
      this.yearlyProduct.set(products.find(p => p.id === 'stepovr_pro_yearly') ?? null);
      this.state.set('idle');
    } catch {
      // Fallback — show hardcoded prices
      this.state.set('idle');
    }
    this.analytics.track('paywall_viewed', { context: this.pro.triggerContext() });
  }

  get selectedPrice(): string {
    return this.lifetimeProduct()?.price ?? '';
  }

  /**
   * Founders-price framing (forward-looking, no reference price). The old
   * crossed-out "was" price was computed as live × 2 — a price that was never
   * actually charged, which is a fictitious-reference-price violation (EU
   * Omnibus Art. 6a / FTC 16 CFR 233.1) and rejectable under App Review.
   * Never reintroduce a synthetic strikethrough anchor; a genuine discount
   * claim requires having actually listed at the higher price first.
   */
  readonly launchOfferActive = true;
  readonly launchBadgeLabel = 'FOUNDERS PRICE';

  /**
   * One CTA for the whole radiogroup, priced by the selected plan. The
   * founders-price framing is stated exactly ONCE — on the lifetime row's
   * badge — instead of being repeated in the CTA for every plan (including
   * the subscriptions, which are not founders-priced at all).
   */
  get selectedCtaLabel(): string {
    const price = this.plans().find(p => p.id === this.effectivePlan())?.price ?? '';
    return price ? `Go Pro — ${price}` : 'Go Pro';
  }

  /** Radiogroup selection. Locked while a purchase is in flight. */
  selectPlan(id: PlanId): void {
    if (this.state() === 'purchasing' || this.state() === 'loading') return;
    this.selectedPlan.set(id);
  }

  /**
   * The single CTA's action — dispatches to the existing per-SKU purchase
   * methods so both state machines stay exactly as they were.
   */
  async purchaseSelected(): Promise<void> {
    switch (this.effectivePlan()) {
      case 'yearly':
        return this.subscribeTo('stepovr_pro_yearly');
      case 'monthly':
        return this.subscribeTo('stepovr_pro_monthly_v2');
      default:
        return this.subscribe();
    }
  }

  async subscribe(): Promise<void> {
    if (this.state() === 'purchasing') return; // prevent double-tap
    if (this.pro.isPro()) { this.state.set('success'); return; } // already-owned guard
    if (!this.auth.isLoggedIn()) {
      this.close();
      this.authModal.open();
      return;
    }
    this.state.set('purchasing');
    this.errorMessage.set('');

    try {
      this.analytics.track('paywall_purchase_started', { plan: 'lifetime' });
      await this.iap.purchaseLifetime();
      // Refresh pro status from backend
      await this.pro.loadStatus();

      if (this.pro.isPro()) {
        this.analytics.track('paywall_purchase_completed', { plan: 'lifetime' });
        this.state.set('success');
      } else {
        // Purchase was likely cancelled (no error, not pro)
        this.state.set('idle');
      }
    } catch {
      this.state.set('error');
      this.errorMessage.set("That didn't go through — you haven't been charged.");
    }
  }

  /**
   * Subscription purchase (Monetization v2 Phase 7). Annual-first in the UI;
   * the lifetime SKU stays visible as the anchor. Same state machine as
   * subscribe().
   */
  async subscribeTo(productId: string): Promise<void> {
    if (this.state() === 'purchasing') return;
    if (this.pro.isPro()) { this.state.set('success'); return; }
    if (!this.auth.isLoggedIn()) {
      this.close();
      this.authModal.open();
      return;
    }
    this.state.set('purchasing');
    this.errorMessage.set('');
    try {
      const plan = productId === 'stepovr_pro_yearly' ? 'yearly' : 'monthly';
      this.analytics.track('paywall_purchase_started', { plan });
      await this.iap.purchaseSubscription(productId);
      await this.pro.loadStatus();
      if (this.pro.isPro()) {
        this.analytics.track('paywall_purchase_completed', { plan });
        this.state.set('success');
      } else {
        this.state.set('idle'); // cancelled
      }
    } catch {
      this.state.set('error');
      this.errorMessage.set("That didn't go through — you haven't been charged.");
    }
  }

  async restore(): Promise<void> {
    if (this.state() === 'purchasing') return;
    this.state.set('purchasing');
    this.errorMessage.set('');

    try {
      await this.iap.restore();
      await this.pro.loadStatus();

      if (this.pro.isPro()) {
        this.state.set('success');
      } else {
        this.state.set('idle');
        this.errorMessage.set('Nothing to restore on this account.');
      }
    } catch {
      this.state.set('error');
      this.errorMessage.set('Restore failed. Please try again.');
    }
  }

  /**
   * Spend Points on the context's reward (Monetization v2 Phase 3):
   *   • duel → purchase_duel_bonus (server-atomic, once/day)
   * 409s (insufficient_points / bonus_already_active) surface as normal
   * buy-flow messages, not errors.
   */
  async spendForOffer(): Promise<void> {
    const offer = this.rewardedOffer();
    const busy = this.rewardedState();
    if (!offer || busy === 'watching' || busy === 'spending') return;
    if (!this.auth.isLoggedIn()) {
      this.close();
      this.authModal.open();
      return;
    }

    this.rewardedState.set('spending');
    this.rewardedError.set('');
    try {
      await firstValueFrom(this.duelApi.purchaseBonus());
      this.analytics.track('points_spent', { sink: 'duel_bonus', amount: offer.cost });
      // Reflect the new quota + balance immediately (spend is synchronous).
      await Promise.all([this.pro.refreshStatus(), this.profileStore.refresh()]);
      this.rewardedResultLabel.set(offer.grantedLabel);
      this.rewardedState.set('granted');
    } catch (err) {
      this.rewardedState.set('idle');
      this.rewardedError.set(this.spendErrorMessage(err, offer));
    }
  }

  /**
   * Earn Points by watching a rewarded ad. The +POINTS_PER_AD credit is
   * applied server-side by AdMob's verified SSV callback (async), so after a
   * fully-watched ad we poll the profile until the balance rises.
   */
  async watchRewarded(): Promise<void> {
    const busy = this.rewardedState();
    if (busy === 'watching' || busy === 'spending') return;
    if (!this.auth.isLoggedIn()) {
      this.close();
      this.authModal.open();
      return;
    }

    this.rewardedState.set('watching');
    this.rewardedError.set('');
    try {
      const baseline = this.pointsBalance();
      const watched = await this.ad.showRewardedAd('points_topup', {
        ssvUserId: this.auth.user()?.id,
      });
      if (!watched) {
        this.rewardedState.set('idle');
        return;
      }
      this.analytics.track('rewarded_grant_requested', { reward: 'points_topup' });
      const landed = await this.profileStore.awaitPointsIncrease(baseline);
      if (landed) {
        this.rewardedPending.set(false);
        this.rewardedResultLabel.set(`+${this.POINTS_PER_AD} Points added!`);
        this.rewardedState.set('earned');
      } else {
        // Credit may still land (SSV can lag) — tell the user, don't error.
        this.rewardedPending.set(true);
        this.rewardedResultLabel.set('Points on the way — check back in a moment.');
        this.rewardedState.set('earned');
      }
    } catch {
      this.rewardedState.set('idle');
      this.rewardedError.set("Couldn't apply the reward. Please try again.");
    }
  }

  /** Map spend 409s onto human buy-flow copy. */
  private spendErrorMessage(err: unknown, offer: PointsOffer): string {
    const code = (err as { error?: { error?: string } })?.error?.error;
    if (code === 'insufficient_points') {
      return `Not enough Points — watch an ad to earn ${this.POINTS_PER_AD}.`;
    }
    if (code === 'bonus_already_active') {
      return "Today's bonus duel is already active — go play it!";
    }
    return `Couldn't complete the unlock (${offer.label}). Please try again.`;
  }

  /**
   * Context-aware modal title — leads with benefit, not brand.
   *
   * The default was "Unlock Every Mode", which restated the very claim the
   * 2026-08 truth pass deleted from the rail: event quizzes (ucl2026,
   * mundial2026) are Points-unlocked with NO Pro bypass, so Pro does not
   * unlock every mode. "Play Without Limits" is true against every bullet and
   * matches the duel context's construction.
   */
  get modalTitle(): string {
    switch (this.pro.triggerContext()) {
      case 'duel': return 'Duel Without Limits';
      case 'battle-royale': return 'Enter the Arena';
      case 'logo': return 'Every Badge on the Board';
      default: return 'Play Without Limits';
    }
  }

  /**
   * Context-aware feature rail. The default context surfaces concrete
   * free-vs-pro limits (100-match history, concurrent online games) for
   * loss-aversion framing. Duel and battle-royale contexts stay at 4 items
   * to keep the CTA above the fold; default runs 5, led by the full-width
   * gold logo row so the 2-col grid closes even.
   *
   * Two claims were REMOVED here (2026-08 truth pass) — do not reinstate
   * either in softened wording:
   *   • "Ad-free, forever" — no forced ads exist for ANY tier since
   *     Monetization v2 Phase 6 deleted interstitials and banners, and Pro
   *     users still see user-initiated rewarded ads. It was not a Pro benefit.
   *   • "Every future mode included" — event quizzes (ucl2026, mundial2026)
   *     cost Stepover Points with no Pro bypass, so it was false on day one.
   * The online-matches line states the real limit: 2 CONCURRENT games
   * (OnlineGameService.FREE_TIER_MAX_ACTIVE_GAMES), not 2 per day.
   *
   * "3,000+" is pinned to the live pool: 3,240 rows at
   * `SELECT count(*) FROM question_pool WHERE category = 'LOGO_QUIZ'`
   * (verified 2026-08-05). Re-check that count before raising the claim, and
   * lower it if the pool ever shrinks — an unverified number here is the same
   * failure mode as the two claims removed above.
   *
   * "+50% Points on everything you earn" (2026-08-25) is TRUE by construction:
   * the rate lives in the SQL helper `pro_faucet_bonus` and is credited on
   * every earned faucet (streak claim, rewarded ad, quiz drip) as its own
   * ledger row. It never applies to purchased packs — don't word it as
   * "+50% on all Points". The row counts stay at 4 (duel / BR) and 5
   * (default) so the CTA stays above the fold; the analytics line moved to
   * the success rail to make room.
   */
  get contextFeatures(): { label: string; gold?: boolean; wide?: boolean }[] {
    switch (this.pro.triggerContext()) {
      case 'duel':
        return [
          { label: 'Unlimited Duels' },
          { label: 'All 3,000+ Club Logos', gold: true },
          { label: this.proBonusLabel },
          { label: 'Your last 100 matches (free: 10)' },
        ];
      case 'battle-royale':
        return [
          { label: 'Battle Royale access' },
          { label: 'Unlimited Duels' },
          { label: 'All 3,000+ Club Logos', gold: true },
          { label: this.proBonusLabel },
        ];
      default:
        return [
          { label: 'All 3,000+ Club Logos', gold: true, wide: true },
          { label: 'Unlimited Duels & Battle Royale' },
          { label: this.proBonusLabel },
          { label: 'Your last 100 matches (free: 10)' },
          { label: 'Unlimited online games at once (free: 2)' },
        ];
    }
  }

  /**
   * Post-purchase celebration list. Drops the `(free: N)` loss-aversion
   * framing — at this point the user has already converted, so the bullets
   * read as wins, not comparisons. Mirrors the same truth pass as
   * contextFeatures: "No ads. Ever." and "Every future mode — yours" are gone
   * because neither was true (see the note there).
   */
  get successFeatures(): { label: string; gold?: boolean; wide?: boolean }[] {
    return [
      { label: 'All 3,000+ Club Logos unlocked', gold: true },
      { label: this.proBonusLabel },
      { label: 'Duels & Battle Royale — no limits' },
      { label: 'Full match history' },
      { label: 'Unlimited online games at once' },
      { label: 'Match replay + analytics' },
    ];
  }

  /** Contextual CTA after successful purchase. */
  get successCtaLabel(): string {
    switch (this.pro.triggerContext()) {
      case 'duel': return 'Start a Duel';
      case 'battle-royale': return 'Enter Battle Royale';
      default: return 'Let\'s Go';
    }
  }

  onSuccessCta(): void {
    this.close();
    switch (this.pro.triggerContext()) {
      case 'duel':
        this.router.navigate(['/duel']);
        break;
      case 'battle-royale':
        this.router.navigate(['/battle-royale']);
        break;
      default:
        break;
    }
  }

  /**
   * Functional Privacy Policy / Terms of Use links on the paywall — required
   * in-app for auto-renewable subscriptions (App Review 3.1.2(c) / Schedule 2).
   * Closes the sheet first so the legal page is actually visible.
   */
  openLegal(path: '/privacy' | '/terms'): void {
    if (this.state() === 'purchasing') return;
    this.close();
    void this.router.navigate([path]);
  }

  close(): void {
    this.analytics.track('paywall_dismissed', { context: this.pro.triggerContext() });
    this.pro.showUpgradeModal.set(false);
    this.state.set('idle');
    this.errorMessage.set('');
    this.rewardedState.set('idle');
    this.rewardedError.set('');
    this.rewardedPending.set(false);
    this.selectedPlan.set('lifetime');
    this.pro.triggerContext.set('general');
  }

  /** Block backdrop dismiss while purchasing. */
  onBackdropClick(): void {
    if (this.state() === 'purchasing') return;
    this.close();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (!this.pro.showUpgradeModal()) return;
    if (this.state() === 'purchasing') return;
    this.close();
  }
}
