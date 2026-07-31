import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Router } from '@angular/router';
import { vi } from 'vitest';
import { ShopComponent } from './shop';
import { ProfileStore } from '../../core/profile-store.service';
import { AuthService } from '../../core/auth.service';
import { AuthModalService } from '../../core/auth-modal.service';
import { PowersStoreService } from '../../core/powers-store.service';
import { IapService, IAPProduct } from '../../core/iap.service';
import { ProService } from '../../core/pro.service';
import { QuizUnlockService } from '../../core/quiz-unlock.service';
import { AnalyticsService } from '../../core/analytics.service';

/**
 * /shop — Monetization v3 Phase 4. Section rendering, the ≈$ equivalents
 * math (EU virtual-currency transparency), Pro-hero → upgrade-modal signal,
 * purchase routing to the existing services, and the absence of any
 * fictitious reference price ("was"/strikethrough/-%).
 *
 * PowersStoreService / ProfileStore / IapService are stubbed — the real ones
 * need auth observables + HttpClient at construction (CLAUDE.md gotcha).
 */
describe('ShopComponent', () => {
  const CATALOG = {
    fifty_fifty: { bundles: { '1': 40, '5': 170, '15': 420 }, available: true, modes: ['solo'] },
    double_points: { bundles: { '1': 50, '5': 210, '15': 525 }, available: true, modes: ['solo', 'logo_quiz'] },
    letter_reveal: { bundles: { '1': 35, '5': 150, '15': 370 }, available: true, modes: ['logo_quiz'] },
    time_plus: { bundles: { '1': 30, '5': 130, '15': 315 }, available: false, modes: [] },
    skip: { bundles: { '1': 60, '5': 255, '15': 630 }, available: false, modes: [] },
    second_chance: { bundles: { '1': 75, '5': 320, '15': 790 }, available: false, modes: [] },
  };

  function makePackProducts(): IAPProduct[] {
    const pack = (id: string, price: string): IAPProduct => ({
      id,
      title: id,
      description: '',
      price,
      priceMicros: null,
      currency: 'USD',
      type: 'consumable',
    });
    return [
      pack('stepovr_points_100', '$0.99'),
      pack('stepovr_points_210', '$1.99'),
      pack('stepovr_points_550', '$4.99'),
      pack('stepovr_points_1200', '$9.99'),
      pack('stepovr_points_2800', '$19.99'),
    ];
  }

  function build(opts: {
    points?: number;
    products?: IAPProduct[];
    isPro?: boolean;
    unlockedKeys?: string[];
  } = {}) {
    const profileStub = {
      stepOvrPoints: signal(opts.points ?? 100),
      streakRewardClaimable: signal(false),
      streakRewardClaimedToday: signal(false),
      unlockedQuizKeys: signal(opts.unlockedKeys ?? []),
      isQuizUnlocked(key: string) {
        return (this.unlockedQuizKeys() as string[]).includes(key);
      },
      loadProfile: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn().mockResolvedValue(undefined),
    };
    const powersStub = {
      catalog: signal(CATALOG),
      charges: signal({}),
      busy: signal(false),
      loaded: signal(true),
      chargesFor: () => 0,
      pointsBalance: profileStub.stepOvrPoints,
      ensureLoaded: vi.fn().mockResolvedValue(undefined),
      recharge: vi.fn().mockResolvedValue(3),
      use: vi.fn().mockResolvedValue(null),
    };
    const iapStub = {
      products: signal(opts.products ?? makePackProducts()),
      initialized: signal(true),
      initialize: vi.fn().mockResolvedValue(undefined),
      purchasePointsPack: vi.fn().mockResolvedValue(undefined),
    };
    const proStub = {
      isPro: signal(opts.isPro ?? false),
      showUpgradeModal: signal(false),
      triggerContext: signal('general'),
      ensureLoaded: vi.fn().mockResolvedValue(undefined),
    };
    const quizUnlockStub = { open: vi.fn() };
    const analyticsStub = { track: vi.fn() };
    const routerStub = { navigate: vi.fn().mockResolvedValue(true) };

    TestBed.configureTestingModule({
      imports: [ShopComponent],
      providers: [
        // Cash surfaces are auth-gated: a store purchase without a session
        // charges money whose credit can never land. Default: signed in.
        { provide: AuthService, useValue: { isLoggedIn: signal(true) } },
        { provide: AuthModalService, useValue: { open: vi.fn() } },
        { provide: ProfileStore, useValue: profileStub },
        { provide: PowersStoreService, useValue: powersStub },
        { provide: IapService, useValue: iapStub },
        { provide: ProService, useValue: proStub },
        { provide: QuizUnlockService, useValue: quizUnlockStub },
        { provide: AnalyticsService, useValue: analyticsStub },
        { provide: Router, useValue: routerStub },
      ],
    });

    const fixture = TestBed.createComponent(ShopComponent);
    fixture.detectChanges();
    return {
      fixture,
      component: fixture.componentInstance,
      el: fixture.nativeElement as HTMLElement,
      profileStub,
      powersStub,
      iapStub,
      proStub,
      quizUnlockStub,
      analyticsStub,
      routerStub,
    };
  }

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  // ── Sections ─────────────────────────────────────────────────────────────

  it('renders the four sections, the earn row, and the pinned balance chip', () => {
    const { el } = build({ points: 250 });
    expect(el.querySelector('.shop-section--pro')).toBeTruthy();
    expect(el.querySelector('.shop-section--packs')).toBeTruthy();
    expect(el.querySelector('.shop-section--powers')).toBeTruthy();
    expect(el.querySelector('.shop-section--content')).toBeTruthy();
    expect(el.querySelector('.shop-section--earn')).toBeTruthy();
    expect(el.querySelector('.shop-balance')?.textContent).toContain('250');
  });

  it('tracks shop_viewed on init', () => {
    const { analyticsStub } = build();
    expect(analyticsStub.track).toHaveBeenCalledWith('shop_viewed', {});
  });

  // ── ① Pro hero ───────────────────────────────────────────────────────────

  it('Pro hero tap sets the upgrade-modal signal (purchase flow is reused, not rebuilt)', () => {
    const { el, proStub, analyticsStub } = build();
    const hero = el.querySelector<HTMLButtonElement>('.shop-pro');
    expect(hero).toBeTruthy();
    hero!.click();
    expect(proStub.showUpgradeModal()).toBe(true);
    expect(analyticsStub.track).toHaveBeenCalledWith('shop_section_tapped', { section: 'pro' });
  });

  it('shows the Founders framing for free users and an owned state for Pro users', () => {
    const free = build();
    expect(free.el.querySelector('.shop-pro')?.textContent).toContain('FOUNDERS PRICE');
    TestBed.resetTestingModule();
    const owned = build({ isPro: true });
    expect(owned.el.querySelector('.shop-pro--owned')?.textContent).toContain('PRO ACTIVE');
    // Owned card must not open the modal.
    owned.el.querySelector<HTMLElement>('.shop-pro')?.click();
    expect(owned.proStub.showUpgradeModal()).toBe(false);
  });

  // ── ② Points packs ───────────────────────────────────────────────────────

  it('renders pack cards from store metadata, MOST POPULAR badge on the $4.99 pack, most-popular first', () => {
    const { el, component } = build();
    const cards = component.packCards();
    expect(cards).toHaveLength(5);
    expect(cards[0].product.id).toBe('stepovr_points_550');
    const featured = el.querySelector('.shop-pack--featured');
    expect(featured?.textContent).toContain('MOST POPULAR');
    expect(featured?.textContent).toContain('$4.99');
    // Bonus framing is additive ("500 + 50 BONUS"), never a discount claim.
    expect(featured?.textContent).toContain('500 + 50 BONUS');
  });

  it('purchases a pack through IapService.purchasePointsPack', () => {
    const { el, iapStub, analyticsStub } = build();
    el.querySelector<HTMLButtonElement>('.shop-pack--featured')!.click();
    expect(iapStub.purchasePointsPack).toHaveBeenCalledWith('stepovr_points_550');
    expect(analyticsStub.track).toHaveBeenCalledWith('shop_section_tapped', {
      section: 'packs',
      item: 'stepovr_points_550',
    });
  });

  it('renders a hint instead of pack cards when store metadata is unavailable (web)', () => {
    const { el } = build({ products: [] });
    expect(el.querySelector('.shop-pack')).toBeNull();
    expect(el.querySelector('.shop-section--packs .shop-hint')?.textContent).toContain('iOS and Android');
  });

  // ── ③ Power bundles ──────────────────────────────────────────────────────

  it('renders a 1/5/15 grid per AVAILABLE power only', () => {
    const { el, component } = build();
    expect(component.powerRows().map((r) => r.key)).toEqual([
      'fifty_fifty',
      'double_points',
      'letter_reveal',
    ]);
    const rows = el.querySelectorAll('.shop-power');
    expect(rows).toHaveLength(3);
    expect(rows[0].querySelectorAll('.shop-bundle')).toHaveLength(3);
  });

  it('recharges through PowersStore.recharge when the balance covers the bundle', async () => {
    const { el, powersStub, fixture } = build({ points: 500 });
    const firstBundle = el.querySelector<HTMLButtonElement>('.shop-bundle');
    firstBundle!.click();
    await fixture.whenStable();
    expect(powersStub.recharge).toHaveBeenCalledWith('fifty_fifty', 1);
  });

  it('refuses an unaffordable bundle with an inline error and no recharge call', async () => {
    const { el, powersStub, fixture, component } = build({ points: 10 });
    el.querySelector<HTMLButtonElement>('.shop-bundle')!.click();
    await fixture.whenStable();
    expect(powersStub.recharge).not.toHaveBeenCalled();
    expect(component.powerError()).toContain('Not enough Points');
  });

  // ── ④ Content ────────────────────────────────────────────────────────────

  it('locked quiz opens the existing unlock flow; owned quiz navigates to the quiz route', () => {
    // Target the ucl2026 card by key — the catalog is user-extended (event
    // quizzes come and go), so first-card assumptions are order-fragile.
    const locked = build();
    const card = locked.el.querySelector<HTMLButtonElement>('[data-quiz="ucl2026"]');
    expect(card).toBeTruthy();
    card!.click();
    expect(locked.quizUnlockStub.open).toHaveBeenCalledTimes(1);
    expect(locked.routerStub.navigate).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const owned = build({ unlockedKeys: ['ucl2026'] });
    expect(owned.el.querySelector('.shop-quiz__owned')?.textContent).toContain('OWNED');
    owned.el.querySelector<HTMLButtonElement>('[data-quiz="ucl2026"]')!.click();
    expect(owned.routerStub.navigate).toHaveBeenCalledWith(['/ucl2026']);
    expect(owned.quizUnlockStub.open).not.toHaveBeenCalled();
  });

  // ── ≈$ transparency ──────────────────────────────────────────────────────

  it('computes ≈$ equivalents at the 1pt = 1¢ base rate', () => {
    const { component } = build();
    expect(component.approxUsd(50)).toBe('≈ $0.50');
    expect(component.approxUsd(40)).toBe('≈ $0.40');
    expect(component.approxUsd(420)).toBe('≈ $4.20');
    expect(component.approxUsd(150)).toBe('≈ $1.50');
  });

  it('shows the ≈$ equivalent on every Points-priced item and ONE basis footnote', () => {
    const { el } = build();
    // Power bundles: 3 powers × 3 bundles.
    const bundleUsd = Array.from(el.querySelectorAll('.shop-bundle__usd')).map(
      (n) => n.textContent?.trim(),
    );
    expect(bundleUsd).toHaveLength(9);
    expect(bundleUsd[0]).toBe('≈ $0.40'); // fifty_fifty ×1 = 40 pts
    expect(bundleUsd[2]).toBe('≈ $4.20'); // fifty_fifty ×15 = 420 pts
    // Content: 50-pt quiz unlock.
    expect(el.querySelector('.shop-quiz__usd')?.textContent?.trim()).toBe('≈ $0.50');
    // Exactly one footnote disclosing the basis.
    const footnotes = el.querySelectorAll('.shop-footnote');
    expect(footnotes).toHaveLength(1);
    expect(footnotes[0].textContent).toContain('100 pts = $1 base rate');
    // The rate line must never sit inside a pack card (bonus packs have a
    // different effective rate — printing the base rate there would lie).
    for (const pack of Array.from(el.querySelectorAll('.shop-pack'))) {
      expect(pack.textContent).not.toContain('1pt');
      expect(pack.textContent).not.toContain('base rate');
    }
  });

  // ── No fictitious reference prices ───────────────────────────────────────

  it('contains no "was"/strikethrough/-% reference-price strings anywhere', () => {
    const { el } = build();
    const text = el.textContent ?? '';
    expect(text).not.toMatch(/\bwas\s*\$/i); // "was $59.99"
    expect(text).not.toMatch(/-\s*\d+\s*%/); // "-50%"
    expect(text).not.toMatch(/\d+\s*%\s*off/i); // "50% OFF"
    expect(text).not.toMatch(/\bsave\s+\d+\s*%/i); // "SAVE 50%"
    expect(el.querySelector('s, del, strike, .strike, [class*="strikethrough"]')).toBeNull();
  });
});
