import { Component, inject, signal, OnInit, ChangeDetectionStrategy, HostListener } from '@angular/core';
import { A11yModule } from '@angular/cdk/a11y';
import { Router } from '@angular/router';
import { ProService } from '../../core/pro.service';
import { IapService, IAPProduct } from '../../core/iap.service';
import { AnalyticsService } from '../../core/analytics.service';
import { AuthService } from '../../core/auth.service';
import { AuthModalService } from '../../core/auth-modal.service';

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

  state = signal<'idle' | 'loading' | 'purchasing' | 'success' | 'error'>('loading');
  errorMessage = signal('');

  /** Localized product info from the native store. */
  lifetimeProduct = signal<IAPProduct | null>(null);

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
