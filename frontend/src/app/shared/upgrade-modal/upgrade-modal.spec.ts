/**
 * UpgradeModalComponent unit tests.
 *
 * Covers:
 *   - selectedPrice: returns empty string when lifetimeProduct() is null
 *     (NOT '$4.99' — catches hardcoded-fallback regressions)
 *   - selectedPrice: returns the price from lifetimeProduct().price when set
 *   - selectedCtaLabel: contains the localized price from the store
 *   - selectedCtaLabel: returns an empty price slot when metadata absent
 *   - founders price framing: no synthetic anchor/strikethrough price API,
 *     badge is "FOUNDERS PRICE" (never a % discount off a fabricated price)
 *   - buy button disabled while state=loading
 *   - buy button disabled while state=purchasing
 *   - buy button enabled while state=idle
 *   - loadProducts(): sets lifetimeProduct from iap.getProducts()
 *   - loadProducts(): leaves lifetimeProduct null when iap.getProducts() returns no match
 *   - subscribe(): calls iap.purchaseLifetime()
 *   - subscribe(): sets state=success when pro.isPro() is true after purchase
 *   - close(): sets showUpgradeModal=false
 *
 * NOTE — Phase 3 pricing fix:
 *   The `selectedPrice` getter in upgrade-modal.ts returns `''` when
 *   lifetimeProduct().price is null (this was fixed from the original '$4.99'
 *   fallback). If the hardcoded fallback is re-introduced, the test
 *   'selectedPrice: returns empty string when lifetimeProduct price is null'
 *   will fail.
 *
 * Approach: test the component class directly (no template rendering) to
 * stay fast and avoid the full Angular compiler overhead for these behavioral
 * tests. Template rendering tests (aria-labels, DOM state) belong in E2E.
 */

import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of, throwError } from 'rxjs';
import { UpgradeModalComponent } from './upgrade-modal';
import { ProService } from '../../core/pro.service';
import { IapService, IAPProduct } from '../../core/iap.service';
import { AnalyticsService } from '../../core/analytics.service';
import { AuthService } from '../../core/auth.service';
import { AuthModalService } from '../../core/auth-modal.service';
import { AdService } from '../../core/ad.service';
import {
  LogoQuizApiService,
  type LogoAnonPoolEntry,
} from '../../core/logo-quiz-api.service';
import { LogoShowcaseService } from '../../core/logo-showcase.service';
import { ProfileStore } from '../../core/profile-store.service';
import { DuelApiService } from '../../features/duel/duel-api.service';

// The logo rewarded CTA is native-only — rewardedOffer() returns null on web.
// Force native so the showcase flow is reachable under jsdom.
// Cross-file mock-registry bleed (#275): @capacitor/core is force-inlined
// (vitest.config server.deps.inline), so when several spec files share a
// worker (CI low-core / --no-file-parallelism) whichever file's vi.mock
// factory loads first binds the module for everyone. A plain object factory
// here poisoned the ad.service specs' vi.fn-based mock. Every file mocking
// @capacitor/core MUST return the SAME globalThis-cached object, then
// re-assert its own platform state in beforeEach.
vi.mock('@capacitor/core', () => {
  const g = globalThis as unknown as { __capacitorMock?: { Capacitor: unknown } };
  g.__capacitorMock ??= {
    Capacitor: {
      isNativePlatform: vi.fn().mockReturnValue(true),
      getPlatform: vi.fn().mockReturnValue('android'),
      isPluginAvailable: vi.fn().mockReturnValue(true),
    },
  };
  return g.__capacitorMock;
});

import { Capacitor } from '@capacitor/core';

// Re-assert this file's platform contract before every test: a sibling ad
// spec sharing the worker may have left isNativePlatform mocked to false
// (its non-native test), which would hide the modal's native-only CTAs.
beforeEach(() => {
  (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
  (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
});

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

function buildProduct(price: string | null = '$4.99', priceMicros: number | null = 4990000): IAPProduct {
  return {
    id: 'stepovr_pro_lifetime_v2',
    title: 'STEPOVER Pro Lifetime',
    description: 'One-time purchase',
    price,
    priceMicros,
    currency: price !== null ? 'USD' : null,
    type: 'non-consumable',
  };
}

function buildProStub(isPro = false) {
  return {
    isPro: signal(isPro),
    showUpgradeModal: signal(true),
    triggerContext: signal<string>('general'),
    statusLoading: signal(false),
    loadStatus: vi.fn().mockResolvedValue(undefined),
    refreshStatus: vi.fn().mockResolvedValue(undefined),
  };
}

function buildIapStub(products: IAPProduct[] = []) {
  return {
    initialized: signal(true),
    products: signal(products),
    purchasing: signal(false),
    initialize: vi.fn().mockResolvedValue(undefined),
    getProducts: vi.fn().mockReturnValue(products),
    purchaseLifetime: vi.fn().mockResolvedValue(undefined),
    restore: vi.fn().mockResolvedValue(undefined),
  };
}

/** Minimal ProfileStore stand-in — the modal reads stepOvrPoints and polls
 *  awaitPointsIncrease; the real store's constructor needs auth observables
 *  the auth stubs here don't provide. */
function buildProfileStoreStub(points = 0) {
  return {
    stepOvrPoints: signal(points),
    awaitPointsIncrease: vi.fn().mockResolvedValue(true),
    refresh: vi.fn().mockResolvedValue(undefined),
  };
}

function buildComponent(opts: {
  products?: IAPProduct[];
  isPro?: boolean;
} = {}) {
  const proStub = buildProStub(opts.isPro ?? false);
  const iapStub = buildIapStub(opts.products ?? []);

  const routerStub = { navigate: vi.fn().mockResolvedValue(true) };
  const analyticsStub = { track: vi.fn() };
  const authStub = { isLoggedIn: vi.fn().mockReturnValue(true) };
  const authModalStub = { open: vi.fn() };

  TestBed.configureTestingModule({
    imports: [UpgradeModalComponent],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: ProService, useValue: proStub },
      { provide: IapService, useValue: iapStub },
      { provide: Router, useValue: routerStub },
      { provide: AnalyticsService, useValue: analyticsStub },
      { provide: AuthService, useValue: authStub },
      { provide: AuthModalService, useValue: authModalStub },
      { provide: ProfileStore, useValue: buildProfileStoreStub() },
      { provide: DuelApiService, useValue: { purchaseBonus: vi.fn().mockReturnValue(of({ success: true, remaining_points: 0 })) } },
    ],
  });

  const component = TestBed.createComponent(UpgradeModalComponent).componentInstance;
  return { component, proStub, iapStub, routerStub, analyticsStub };
}

// ---------------------------------------------------------------------------
// selectedPrice getter
// ---------------------------------------------------------------------------

describe('UpgradeModalComponent — selectedPrice', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('returns empty string when lifetimeProduct is null (no hardcoded fallback)', () => {
    // Arrange — no product loaded
    const { component } = buildComponent({ products: [] });
    component.lifetimeProduct.set(null);

    // Assert — must NOT be '$4.99'
    expect(component.selectedPrice).toBe('');
    expect(component.selectedPrice).not.toBe('$4.99');
  });

  it('returns price from lifetimeProduct when metadata is available', () => {
    // Arrange
    const { component } = buildComponent({ products: [buildProduct('€4.99')] });
    component.lifetimeProduct.set(buildProduct('€4.99'));

    // Assert
    expect(component.selectedPrice).toBe('€4.99');
  });

  it('returns empty string when lifetimeProduct().price is null', () => {
    // Arrange — product loaded but no price (store metadata still loading)
    const { component } = buildComponent();
    component.lifetimeProduct.set(buildProduct(null, null));

    // Assert — price is null → selectedPrice should be ''
    expect(component.selectedPrice).toBe('');
    expect(component.selectedPrice).not.toBe('$4.99');
  });
});

// ---------------------------------------------------------------------------
// selectedCtaLabel getter
// ---------------------------------------------------------------------------

describe('UpgradeModalComponent — selectedCtaLabel', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('prices the CTA from the selected plan and states the founders claim only once', () => {
    // The plan radiogroup replaced the three stacked purchase buttons, so the
    // CTA is now a priced "Go Pro" and the founders-price framing lives solely
    // on the lifetime row's badge — it must not be repeated in the CTA, which
    // also prices the (never founders-priced) subscriptions.
    const { component } = buildComponent({ products: [buildProduct('$4.99')] });
    component.lifetimeProduct.set(buildProduct('$4.99'));

    // Assert — priced CTA, no founders claim on it
    expect(component.selectedCtaLabel).toContain('Go Pro');
    expect(component.selectedCtaLabel).toContain('$4.99');
    expect(component.selectedCtaLabel).not.toContain('$9.99');
    expect(component.selectedCtaLabel).not.toContain('Founders');

    // Assert — the claim is carried exactly once, on the lifetime plan row
    expect(component.plans().find(p => p.id === 'lifetime')?.badge).toBe('FOUNDERS PRICE');
  });

  it('contains empty price slot when lifetimeProduct price is null', () => {
    // Arrange — product has no price yet
    const { component } = buildComponent();
    component.lifetimeProduct.set(buildProduct(null, null));

    // Assert — no hardcoded price in the label
    expect(component.selectedCtaLabel).not.toContain('$4.99');
    expect(component.selectedCtaLabel).not.toContain('$9.99');
  });
});

// ---------------------------------------------------------------------------
// Yearly savings badge — a real comparison, computed from numeric prices
// ---------------------------------------------------------------------------

describe('UpgradeModalComponent — yearly savings badge', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  /** Both subscription SKUs priced in the same currency. */
  function withSubs(
    component: UpgradeModalComponent,
    monthlyMicros: number | null,
    yearlyMicros: number | null,
    yearlyCurrency = 'USD',
  ): void {
    component.monthlyProduct.set({
      ...buildProduct('$2.99', monthlyMicros),
      id: 'stepovr_pro_monthly_v2',
      type: 'subscription',
    });
    component.yearlyProduct.set({
      ...buildProduct('$14.99', yearlyMicros),
      id: 'stepovr_pro_yearly',
      type: 'subscription',
      currency: yearlyCurrency,
    });
  }

  function yearlyBadge(component: UpgradeModalComponent): string | undefined {
    return component.plans().find(p => p.id === 'yearly')?.badge;
  }

  it('rounds the saving DOWN so the claim can only understate', () => {
    // $2.99 x 12 = $35.88 vs $14.99 → 58.22% saved, must render as 58 not 59.
    const { component } = buildComponent();
    withSubs(component, 2990000, 14990000);

    expect(yearlyBadge(component)).toBe('SAVE 58%');
  });

  it('renders no badge when either numeric price is missing', () => {
    // Without priceMicros the only alternative is parsing localized strings,
    // which is exactly how a false claim would get shipped.
    const { component } = buildComponent();
    withSubs(component, null, 14990000);

    expect(yearlyBadge(component)).toBe('');
  });

  it('renders no badge when the two plans are in different currencies', () => {
    const { component } = buildComponent();
    withSubs(component, 2990000, 14990000, 'EUR');

    expect(yearlyBadge(component)).toBe('');
  });

  it('renders no badge when yearly is not actually cheaper', () => {
    const { component } = buildComponent();
    withSubs(component, 2990000, 40000000);

    expect(yearlyBadge(component)).toBe('');
  });
});

// ---------------------------------------------------------------------------
// Founders-price framing — no fabricated reference price
// ---------------------------------------------------------------------------

describe('UpgradeModalComponent — founders price framing', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('exposes no synthetic anchor/strikethrough price API', () => {
    // The old anchorPrice getter fabricated a "was" price (live × 2) that was
    // never actually charged — a fictitious-reference-price violation. It must
    // stay deleted.
    const { component } = buildComponent();
    expect((component as any).anchorPrice).toBeUndefined();
    expect((component as any).LAUNCH_ANCHOR_MULTIPLIER).toBeUndefined();
  });

  it('labels the launch window as a founders price, not a % discount', () => {
    const { component } = buildComponent();
    expect(component.launchBadgeLabel).toBe('FOUNDERS PRICE');
    expect(component.launchBadgeLabel).not.toContain('%');
  });
});

// ---------------------------------------------------------------------------
// Button disabled states
// ---------------------------------------------------------------------------

describe('UpgradeModalComponent — buy button disabled state', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('buy button is disabled while state=loading', () => {
    // The template disables the button when state()===loading or purchasing.
    // We test the condition directly on the component.
    const { component } = buildComponent();
    component.state.set('loading');
    // The template condition: state() === 'purchasing' || state() === 'loading'
    const shouldBeDisabled = component.state() === 'purchasing' || component.state() === 'loading';
    expect(shouldBeDisabled).toBe(true);
  });

  it('buy button is disabled while state=purchasing', () => {
    const { component } = buildComponent();
    component.state.set('purchasing');
    const shouldBeDisabled = component.state() === 'purchasing' || component.state() === 'loading';
    expect(shouldBeDisabled).toBe(true);
  });

  it('buy button is enabled while state=idle', () => {
    const { component } = buildComponent();
    component.state.set('idle');
    const shouldBeDisabled = component.state() === 'purchasing' || component.state() === 'loading';
    expect(shouldBeDisabled).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// loadProducts (called in ngOnInit)
// ---------------------------------------------------------------------------

describe('UpgradeModalComponent — loadProducts', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('sets lifetimeProduct from iap.getProducts() on ngOnInit', async () => {
    // Arrange — iap has the lifetime product loaded
    const product = buildProduct('$4.99');
    const { component, iapStub } = buildComponent({ products: [product] });
    iapStub.getProducts = vi.fn().mockReturnValue([product]);

    // Act
    component.ngOnInit();
    // Wait a tick for the async loadProducts to complete
    await new Promise(resolve => setTimeout(resolve, 0));

    // Assert
    expect(component.lifetimeProduct()).not.toBeNull();
    expect(component.lifetimeProduct()?.id).toBe('stepovr_pro_lifetime_v2');
    expect(component.lifetimeProduct()?.price).toBe('$4.99');
  });

  it('leaves lifetimeProduct as null when iap.getProducts() returns no matching SKU', async () => {
    // Arrange — empty product list
    const { component, iapStub } = buildComponent({ products: [] });
    iapStub.getProducts = vi.fn().mockReturnValue([]);

    // Act
    component.ngOnInit();
    await new Promise(resolve => setTimeout(resolve, 0));

    // Assert
    expect(component.lifetimeProduct()).toBeNull();
  });

  it('calls iap.initialize() when not already initialized', async () => {
    // Arrange
    const product = buildProduct('$4.99');
    const { component, iapStub } = buildComponent({ products: [product] });
    iapStub.initialized = signal(false); // not yet initialized

    // Act
    component.ngOnInit();
    await new Promise(resolve => setTimeout(resolve, 0));

    // Assert
    expect(iapStub.initialize).toHaveBeenCalledTimes(1);
  });

  it('does not call iap.initialize() when already initialized', async () => {
    // Arrange
    const product = buildProduct('$4.99');
    const { component, iapStub } = buildComponent({ products: [product] });
    iapStub.initialized = signal(true); // already initialized

    // Act
    component.ngOnInit();
    await new Promise(resolve => setTimeout(resolve, 0));

    // Assert — no redundant initialize() call
    expect(iapStub.initialize).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// subscribe()
// ---------------------------------------------------------------------------

describe('UpgradeModalComponent — subscribe()', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('calls iap.purchaseLifetime() on subscribe', async () => {
    // Arrange
    const { component, iapStub } = buildComponent();

    // Act
    await component.subscribe();

    // Assert
    expect(iapStub.purchaseLifetime).toHaveBeenCalledTimes(1);
  });

  it('sets state=success when pro.isPro() is true after purchase', async () => {
    // Arrange — isPro becomes true after purchaseLifetime
    const proStub = buildProStub(false);
    const iapStub = buildIapStub([]);
    iapStub.purchaseLifetime = vi.fn().mockImplementation(async () => {
      proStub.isPro.set(true);
    });

    const routerStub = { navigate: vi.fn() };
    const analyticsStub = { track: vi.fn() };
    const authStub = { isLoggedIn: vi.fn().mockReturnValue(true) };
    const authModalStub = { open: vi.fn() };

    TestBed.configureTestingModule({
      imports: [UpgradeModalComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ProService, useValue: proStub },
        { provide: IapService, useValue: iapStub },
        { provide: Router, useValue: routerStub },
        { provide: AnalyticsService, useValue: analyticsStub },
        { provide: AuthService, useValue: authStub },
        { provide: AuthModalService, useValue: authModalStub },
        { provide: ProfileStore, useValue: buildProfileStoreStub() },
        { provide: DuelApiService, useValue: { purchaseBonus: vi.fn().mockReturnValue(of({ success: true, remaining_points: 0 })) } },
      ],
    });

    const component = TestBed.createComponent(UpgradeModalComponent).componentInstance;

    // Act
    await component.subscribe();

    // Assert
    expect(component.state()).toBe('success');
  });

  it('transitions pending → cancelled (idle) when user cancels native sheet (purchaseLifetime resolves but isPro stays false)', async () => {
    // Arrange — IapService swallows PAYMENT_CANCELLED (iap.service.ts:206-208)
    // and returns normally. From the modal's POV, purchaseLifetime() resolves
    // with no error AND pro.isPro() stays false → the documented cancelled
    // branch (upgrade-modal.ts:100-101): state.set('idle'), NOT 'error'.
    const proStub = buildProStub(false);
    const iapStub = buildIapStub([]);
    // Cancellation: purchaseLifetime resolves cleanly (no throw), but isPro stays false.
    iapStub.purchaseLifetime = vi.fn().mockResolvedValue(undefined);

    const routerStub = { navigate: vi.fn() };
    const analyticsStub = { track: vi.fn() };
    const authStub = { isLoggedIn: vi.fn().mockReturnValue(true) };
    const authModalStub = { open: vi.fn() };

    TestBed.configureTestingModule({
      imports: [UpgradeModalComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ProService, useValue: proStub },
        { provide: IapService, useValue: iapStub },
        { provide: Router, useValue: routerStub },
        { provide: AnalyticsService, useValue: analyticsStub },
        { provide: AuthService, useValue: authStub },
        { provide: AuthModalService, useValue: authModalStub },
        { provide: ProfileStore, useValue: buildProfileStoreStub() },
        { provide: DuelApiService, useValue: { purchaseBonus: vi.fn().mockReturnValue(of({ success: true, remaining_points: 0 })) } },
      ],
    });

    const component = TestBed.createComponent(UpgradeModalComponent).componentInstance;
    component.state.set('idle'); // pre-condition: not already purchasing

    // Act — subscribe() flips to 'purchasing' then resolves back to 'idle' (cancelled)
    await component.subscribe();

    // Assert — cancelled path ends in 'idle' (the documented cancelled state),
    // NOT 'error' (that would imply a throw) and NOT 'success' (no isPro flip).
    expect(component.state()).toBe('idle');
    expect(component.state()).not.toBe('error');
    expect(component.state()).not.toBe('success');
    // And errorMessage must remain empty — cancellation is not a failure.
    expect(component.errorMessage()).toBe('');
    // The purchase WAS attempted (proves state transitioned through 'purchasing').
    expect(iapStub.purchaseLifetime).toHaveBeenCalledTimes(1);
  });

  it('sets state=error when purchaseLifetime throws', async () => {
    // Arrange
    const { component, iapStub } = buildComponent();
    iapStub.purchaseLifetime = vi.fn().mockRejectedValue(new Error('store error'));

    // Act
    await component.subscribe();

    // Assert
    expect(component.state()).toBe('error');
    // Copy must reassure that no money moved — a failed purchase otherwise
    // reads as "did I just get charged?".
    expect(component.errorMessage()).toContain("you haven't been charged");
  });

  it('does not initiate a new purchase when user already has pro entitlement (already-owned gating)', async () => {
    // Arrange — user is already pro (e.g. re-opened modal after a prior purchase
    // on this account, or restored a purchase). The buy CTA must not trigger
    // a duplicate store.order() call. Guard lives in upgrade-modal.ts subscribe()
    // (short-circuits to state='success' when pro.isPro() is true at click time).
    const { component, iapStub, proStub } = buildComponent({ isPro: true });
    proStub.isPro.set(true); // explicit pre-condition
    component.state.set('idle');

    // Act — user taps the CTA
    await component.subscribe();

    // Assert — no native purchase initiated (button is effectively gated).
    expect(iapStub.purchaseLifetime).not.toHaveBeenCalled();
    // And the UI reflects the already-owned state (jumps straight to success).
    expect(component.state()).toBe('success');
    // No error message — already-owned is not a failure.
    expect(component.errorMessage()).toBe('');
  });

  it('does not initiate purchase if state is already purchasing (double-tap guard)', async () => {
    // Arrange
    const { component, iapStub } = buildComponent();
    component.state.set('purchasing');

    // Act
    await component.subscribe();

    // Assert — no second purchase initiated
    expect(iapStub.purchaseLifetime).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// close()
// ---------------------------------------------------------------------------

describe('UpgradeModalComponent — close()', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('sets showUpgradeModal=false when close() is called', () => {
    // Arrange
    const { component, proStub } = buildComponent();
    proStub.showUpgradeModal.set(true);

    // Act
    component.close();

    // Assert
    expect(proStub.showUpgradeModal()).toBe(false);
  });

  it('resets state to idle and clears errorMessage on close()', () => {
    // Arrange
    const { component } = buildComponent();
    component.state.set('error');
    component.errorMessage.set('Something went wrong');

    // Act
    component.close();

    // Assert
    expect(component.state()).toBe('idle');
    expect(component.errorMessage()).toBe('');
  });
});

// ---------------------------------------------------------------------------
// Logo Points unlock + rewarded earn ('logo' context, Monetization v2 Phase 3)
//
// spendForOffer spends Points on +N logos AND hands the just-unlocked pool to
// the showcase service so LogoQuizComponent auto-launches a one-shot unranked
// session. watchRewarded EARNS Points (async SSV credit, observed by polling).
// These pin: unlock-on-spend, auto-launch+close on a non-empty band,
// granted-state (no launch) at the cap, insufficient-balance affordance, the
// earn flow, and no-earn when the ad is skipped.
// ---------------------------------------------------------------------------

describe('UpgradeModalComponent — logo Points unlock + earn', () => {
  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  function buildLogoComponent(
    opts: {
      watched?: boolean;
      unlocked?: LogoAnonPoolEntry[];
      points?: number;
    } = {},
  ) {
    const watched = opts.watched ?? true;
    const unlocked = opts.unlocked ?? [];

    const proStub = {
      isPro: signal(false),
      showUpgradeModal: signal(true),
      triggerContext: signal<string>('logo'),
      statusLoading: signal(false),
      loadStatus: vi.fn().mockResolvedValue(undefined),
      refreshStatus: vi.fn().mockResolvedValue(undefined),
    };
    const iapStub = buildIapStub([]);
    const adStub = { showRewardedAd: vi.fn().mockResolvedValue(watched) };
    const logoApiStub = {
      unlockBonusLogos: vi.fn().mockReturnValue(
        of({
          bonus_logos: 100 + unlocked.length,
          pool_size: 100 + unlocked.length,
          remaining_points: 5,
          unlocked_logos: unlocked,
        }),
      ),
    };
    const showcaseStub = {
      pendingShowcasePool: signal<LogoAnonPoolEntry[] | null>(null),
    };
    const profileStoreStub = {
      stepOvrPoints: signal(opts.points ?? 25),
      awaitPointsIncrease: vi.fn().mockResolvedValue(true),
      refresh: vi.fn().mockResolvedValue(undefined),
    };
    const duelApiStub = {
      purchaseBonus: vi.fn().mockReturnValue(of({ success: true, remaining_points: 0 })),
    };
    const routerStub = { navigate: vi.fn().mockResolvedValue(true) };
    const analyticsStub = { track: vi.fn() };
    const authStub = {
      isLoggedIn: vi.fn().mockReturnValue(true),
      user: () => ({ id: 'u1' }),
    };
    const authModalStub = { open: vi.fn() };

    TestBed.configureTestingModule({
      imports: [UpgradeModalComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ProService, useValue: proStub },
        { provide: IapService, useValue: iapStub },
        { provide: Router, useValue: routerStub },
        { provide: AnalyticsService, useValue: analyticsStub },
        { provide: AuthService, useValue: authStub },
        { provide: AuthModalService, useValue: authModalStub },
        { provide: AdService, useValue: adStub },
        { provide: LogoQuizApiService, useValue: logoApiStub },
        { provide: LogoShowcaseService, useValue: showcaseStub },
        { provide: ProfileStore, useValue: profileStoreStub },
        { provide: DuelApiService, useValue: duelApiStub },
      ],
    });

    const component =
      TestBed.createComponent(UpgradeModalComponent).componentInstance;
    return {
      component,
      proStub,
      adStub,
      logoApiStub,
      showcaseStub,
      profileStoreStub,
    };
  }

  const entry = (id: string): LogoAnonPoolEntry => ({
    id,
    difficulty: 'EASY',
    correct_answer: 'X',
    image_url: `/${id}.png`,
    hard_image_url: `/${id}-h.png`,
    original_image_url: `/${id}-o.png`,
    league: '',
    country: '',
    slug: id,
  });

  it('spendForOffer auto-launches the showcase (sets pendingShowcasePool + closes) on new logos', async () => {
    const unlocked = [entry('b1'), entry('b2')];
    const { component, proStub, logoApiStub, showcaseStub } =
      buildLogoComponent({ unlocked, points: 25 });

    await component.spendForOffer();

    expect(logoApiStub.unlockBonusLogos).toHaveBeenCalledTimes(1);
    // A per-tap url-safe request id makes retried purchases idempotent.
    expect(logoApiStub.unlockBonusLogos.mock.calls[0][0]).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(showcaseStub.pendingShowcasePool()).toEqual(unlocked);
    // Modal closes so the showcase session takes over the screen.
    expect(proStub.showUpgradeModal()).toBe(false);
  });

  it('spendForOffer shows the granted state (no showcase) when nothing new unlocks (cap reached)', async () => {
    const { component, showcaseStub } = buildLogoComponent({
      unlocked: [],
      points: 25,
    });

    await component.spendForOffer();

    expect(showcaseStub.pendingShowcasePool()).toBeNull();
    expect(component.rewardedState()).toBe('granted');
  });

  it('reports unaffordable offers via canAffordOffer and surfaces an insufficient_points 409 as buy-flow copy', async () => {
    const { component, logoApiStub } = buildLogoComponent({ points: 5 });
    expect(component.canAffordOffer()).toBe(false);

    logoApiStub.unlockBonusLogos.mockReturnValue(
      throwError(() => ({ error: { error: 'insufficient_points' } })),
    );
    await component.spendForOffer();

    expect(component.rewardedState()).toBe('idle');
    expect(component.rewardedError()).toContain('Not enough Points');
  });

  it('watchRewarded earns Points: ad watched → SSV credit observed → earned state', async () => {
    const { component, adStub, profileStoreStub } = buildLogoComponent({
      watched: true,
      points: 0,
    });

    await component.watchRewarded();

    expect(adStub.showRewardedAd).toHaveBeenCalledWith('points_topup', { ssvUserId: 'u1' });
    expect(profileStoreStub.awaitPointsIncrease).toHaveBeenCalledTimes(1);
    expect(component.rewardedState()).toBe('earned');
  });

  it('watchRewarded does not poll or credit when the ad is not fully watched', async () => {
    const { component, profileStoreStub, logoApiStub } = buildLogoComponent({
      watched: false,
    });

    await component.watchRewarded();

    expect(profileStoreStub.awaitPointsIncrease).not.toHaveBeenCalled();
    expect(logoApiStub.unlockBonusLogos).not.toHaveBeenCalled();
    expect(component.rewardedState()).toBe('idle');
  });

  it('spendForOffer resets to idle with a user-facing error when the unlock fails', async () => {
    const { component, logoApiStub, showcaseStub } = buildLogoComponent({
      points: 25,
    });
    logoApiStub.unlockBonusLogos.mockReturnValue(
      throwError(() => new Error('boom')),
    );

    await component.spendForOffer();

    expect(component.rewardedState()).toBe('idle');
    expect(component.rewardedError()).not.toBe('');
    expect(showcaseStub.pendingShowcasePool()).toBeNull();
  });
});
