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
import { LogoQuizApiService } from '../../core/logo-quiz-api.service';
import { LogoShowcaseService } from '../../core/logo-showcase.service';
import { ProfileStore } from '../../core/profile-store.service';
import { DuelApiService } from '../../features/duel/duel-api.service';

/**
 * A Points-priced alternative to purchasing, contextual to why the modal
 * opened (Monetization v2 Phase 3). The user SPENDS StepOvr Points on the
 * context reward; if short on Points, they EARN them by watching a rewarded
 * ad (+POINTS_PER_AD via the server-verified SSV callback).
 */
interface PointsOffer {
  kind: 'duel' | 'logo';
  label: string;
  cost: number;
  grantedLabel: string;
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
  private logoApi = inject(LogoQuizApiService);
  private showcase = inject(LogoShowcaseService);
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

  /** Live Points balance (server-authoritative, from the profile). */
  readonly pointsBalance = this.profileStore.stepOvrPoints;

  /**
   * The Points-priced alternative for the current context, or null when none
   * applies (Pro users need neither; the spend endpoints are native+web, but
   * EARNING via rewarded ads is native-only — the template gates the watch CTA
   * on canWatchForPoints).
   *   • duel context → "+1 duel today" (purchase_duel_bonus, once/day)
   *   • logo context → "+10 logos" (purchase_bonus_logos + showcase)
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
      case 'logo':
        return {
          kind: 'logo',
          label: 'Unlock 10 more logos',
          cost: 20,
          grantedLabel: '10 more logos unlocked!',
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
      this.monthlyProduct.set(products.find(p => p.id === 'stepovr_pro_monthly') ?? null);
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

  /** Anchor multiplier: launch price is 50% off, so anchor = live × 2. */
  private readonly LAUNCH_ANCHOR_MULTIPLIER = 2;

  /**
   * Derived anchor price for the launch window crossed-out display.
   * Computed from store priceMicros so non-USD storefronts get a localized string.
   * Returns null when store metadata is unavailable.
   */
  get anchorPrice(): string | null {
    const p = this.lifetimeProduct();
    if (!p?.priceMicros || !p?.currency) return null;
    const amount = (p.priceMicros * this.LAUNCH_ANCHOR_MULTIPLIER) / 1_000_000;
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: p.currency }).format(amount);
  }
  readonly launchOfferActive = true;
  readonly launchBadgeLabel = '-50% LAUNCH';

  get selectedCtaLabel(): string {
    const price = this.lifetimeProduct()?.price ?? '';
    return this.launchOfferActive
      ? `Claim Launch Offer — ${price}`
      : `Continue — ${price}`;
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
      this.errorMessage.set('Purchase failed. Please try again.');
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
      this.errorMessage.set('Purchase failed. Please try again.');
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
        this.errorMessage.set('No previous purchase found for this account.');
      }
    } catch {
      this.state.set('error');
      this.errorMessage.set('Restore failed. Please try again.');
    }
  }

  /**
   * Spend Points on the context's reward (Monetization v2 Phase 3):
   *   • duel → purchase_duel_bonus (server-atomic, once/day)
   *   • logo → purchase_bonus_logos → auto-launch the one-shot showcase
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
      if (offer.kind === 'duel') {
        await firstValueFrom(this.duelApi.purchaseBonus());
        this.analytics.track('points_spent', { sink: 'duel_bonus', amount: offer.cost });
        // Reflect the new quota + balance immediately (spend is synchronous).
        await Promise.all([this.pro.refreshStatus(), this.profileStore.refresh()]);
        this.rewardedResultLabel.set(offer.grantedLabel);
        this.rewardedState.set('granted');
      } else {
        const requestId = this.newRequestId();
        const grant = await firstValueFrom(this.logoApi.unlockBonusLogos(requestId));
        this.analytics.track('points_spent', {
          sink: 'logo_unlock',
          amount: offer.cost,
          unlocked: grant.unlocked_logos.length,
        });
        void this.profileStore.refresh();
        if (grant.unlocked_logos.length > 0) {
          // Auto-launch a one-shot unranked showcase of the just-unlocked logos.
          // LogoQuizComponent watches this signal; close() tears down the modal
          // so the showcase takes over the screen.
          this.showcase.pendingShowcasePool.set(grant.unlocked_logos);
          this.close();
          return;
        }
        // Nothing new to reveal (every logo already unlocked / at the cap).
        this.rewardedResultLabel.set(offer.grantedLabel);
        this.rewardedState.set('granted');
      }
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
        this.rewardedResultLabel.set(`+${this.POINTS_PER_AD} Points added!`);
        this.rewardedState.set('earned');
      } else {
        // Credit may still land (SSV can lag) — tell the user, don't error.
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

  /** URL-safe per-tap id so a retried purchase replays idempotently. */
  private newRequestId(): string {
    try {
      return crypto.randomUUID();
    } catch {
      return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
  }

  /** Context-aware modal title — leads with benefit, not brand. */
  get modalTitle(): string {
    switch (this.pro.triggerContext()) {
      case 'duel': return 'Duel Without Limits';
      case 'battle-royale': return 'Enter the Arena';
      default: return 'Unlock Every Mode';
    }
  }

  /**
   * Context-aware feature rail. The default context surfaces concrete
   * free-vs-pro limits (100-match history, unlimited online games) for
   * loss-aversion framing. Duel and battle-royale contexts stay at 4 items
   * to keep the CTA above the fold; default expands to 6 (2×3 grid).
   */
  get contextFeatures(): { label: string; gold?: boolean; wide?: boolean }[] {
    switch (this.pro.triggerContext()) {
      case 'duel':
        return [
          { label: 'Unlimited Duels' },
          { label: 'All 1,000+ Club Logos', gold: true },
          { label: 'Replay every match with analytics' },
          { label: '100-match history (free: 10)' },
        ];
      case 'battle-royale':
        return [
          { label: 'Battle Royale access' },
          { label: 'Unlimited Duels' },
          { label: 'All 1,000+ Club Logos', gold: true },
          { label: '100-match history (free: 10)' },
        ];
      default:
        return [
          { label: 'All 1,000+ Club Logos', gold: true },
          { label: 'Unlimited Duels & Battle Royale' },
          { label: '100-match history (free: 10)' },
          { label: 'Unlimited online matches (free: 2)' },
          { label: 'Replay every match with analytics' },
          { label: 'Ad-free, forever' },
          { label: 'Every future mode included', wide: true },
        ];
    }
  }

  /**
   * Post-purchase celebration list. Drops the `(free: N)` loss-aversion
   * framing — at this point the user has already converted, so the bullets
   * read as wins, not comparisons.
   */
  get successFeatures(): { label: string; gold?: boolean; wide?: boolean }[] {
    return [
      { label: 'All 1,000+ Club Logos unlocked', gold: true },
      { label: 'Duels & Battle Royale — no limits' },
      { label: 'Full match history' },
      { label: 'Unlimited online matches' },
      { label: 'Match replay + analytics' },
      { label: 'No ads. Ever.' },
      { label: 'Every future mode — yours', wide: true },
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

  close(): void {
    this.analytics.track('paywall_dismissed', { context: this.pro.triggerContext() });
    this.pro.showUpgradeModal.set(false);
    this.state.set('idle');
    this.errorMessage.set('');
    this.rewardedState.set('idle');
    this.rewardedError.set('');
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
