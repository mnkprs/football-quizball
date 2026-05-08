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

  selectedPlan = signal<'monthly' | 'lifetime'>('lifetime');
  state = signal<'idle' | 'loading' | 'purchasing' | 'success' | 'error'>('loading');
  errorMessage = signal('');

  /** Localized product info from the native store. */
  monthlyProduct = signal<IAPProduct | null>(null);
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
      this.monthlyProduct.set(products.find(p => p.id === 'stepovr_pro_monthly') ?? null);
      this.lifetimeProduct.set(products.find(p => p.id === 'stepovr_pro_lifetime') ?? null);
      this.state.set('idle');
    } catch {
      // Fallback — show hardcoded prices
      this.state.set('idle');
    }
    this.analytics.track('paywall_viewed', { context: this.pro.triggerContext() });
  }

  selectPlan(plan: 'monthly' | 'lifetime'): void {
    this.selectedPlan.set(plan);
  }

  get selectedPrice(): string {
    switch (this.selectedPlan()) {
      case 'monthly': return this.monthlyProduct()?.price ?? '$3.99/mo';
      case 'lifetime': return this.lifetimeProduct()?.price ?? '$14.99';
    }
  }

  get selectedCtaLabel(): string {
    switch (this.selectedPlan()) {
      case 'monthly': {
        const price = this.monthlyProduct()?.price ?? '$3.99';
        return `Continue — ${price}/mo`;
      }
      case 'lifetime': {
        const price = this.lifetimeProduct()?.price ?? '$14.99';
        return `Continue — ${price}`;
      }
    }
  }

  async subscribe(): Promise<void> {
    if (this.state() === 'purchasing') return; // prevent double-tap
    if (!this.auth.isLoggedIn()) {
      this.close();
      this.authModal.open();
      return;
    }
    this.state.set('purchasing');
    this.errorMessage.set('');

    try {
      this.analytics.track('paywall_purchase_started', { plan: this.selectedPlan() });
      switch (this.selectedPlan()) {
        case 'monthly': await this.iap.purchaseMonthly(); break;
        case 'lifetime': await this.iap.purchaseLifetime(); break;
      }
      // Refresh pro status from backend
      await this.pro.loadStatus();

      if (this.pro.isPro()) {
        this.analytics.track('paywall_purchase_completed', { plan: this.selectedPlan() });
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
  get contextFeatures(): { label: string; gold?: boolean }[] {
    switch (this.pro.triggerContext()) {
      case 'duel':
        return [
          { label: 'Unlimited Duels' },
          { label: '1000+ Premium Logos', gold: true },
          { label: 'Post-match question review' },
          { label: '100-match history (vs 10)' },
        ];
      case 'battle-royale':
        return [
          { label: 'Battle Royale access' },
          { label: 'Unlimited Duels' },
          { label: '1000+ Premium Logos', gold: true },
          { label: '100-match history (vs 10)' },
        ];
      default:
        return [
          { label: '1000+ Premium Logos', gold: true },
          { label: 'Unlimited Duels & Battle Royale' },
          { label: '100-match history (vs 10)' },
          { label: 'Unlimited online games (vs 2)' },
          { label: 'Post-match review + Analytics' },
          { label: 'Ad-free, all future modes' },
        ];
    }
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
