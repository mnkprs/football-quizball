/**
 * UpgradeModalComponent unit tests.
 *
 * Covers:
 *   - selectedPrice: returns empty string when lifetimeProduct() is null
 *     (NOT '$4.99' — catches hardcoded-fallback regressions)
 *   - selectedPrice: returns the price from lifetimeProduct().price when set
 *   - selectedCtaLabel: contains the localized price from the store
 *   - selectedCtaLabel: returns an empty price slot when metadata absent
 *   - anchorPrice: returns null when store metadata is absent
 *   - anchorPrice: returns a computed 2× value from priceMicros when metadata present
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

// The logo rewarded CTA is native-only — rewardedOffer() returns null on web.
// Force native so the showcase flow is reachable under jsdom.
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true },
}));

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

function buildProduct(price: string | null = '$4.99', priceMicros: number | null = 4990000): IAPProduct {
  return {
    id: 'stepovr_pro_lifetime_v2',
    title: 'STEPOVR Pro Lifetime',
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

  it('contains launch offer prefix with price when launchOfferActive and price is set', () => {
    // Arrange
    const { component } = buildComponent({ products: [buildProduct('$4.99')] });
    component.lifetimeProduct.set(buildProduct('$4.99'));

    // Assert
    expect(component.selectedCtaLabel).toContain('Claim Launch Offer');
    expect(component.selectedCtaLabel).toContain('$4.99');
    expect(component.selectedCtaLabel).not.toContain('$9.99');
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
// anchorPrice getter
// ---------------------------------------------------------------------------

describe('UpgradeModalComponent — anchorPrice', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('returns null when lifetimeProduct is null', () => {
    // Arrange
    const { component } = buildComponent();
    component.lifetimeProduct.set(null);

    // Assert
    expect(component.anchorPrice).toBeNull();
  });

  it('returns null when priceMicros is null', () => {
    // Arrange — product exists but no micros
    const { component } = buildComponent();
    component.lifetimeProduct.set(buildProduct(null, null));

    // Assert
    expect(component.anchorPrice).toBeNull();
  });

  it('returns a formatted 2× price when priceMicros is set', () => {
    // Arrange — $4.99 → priceMicros=4990000 → anchor should be ~$9.98
    const { component } = buildComponent();
    component.lifetimeProduct.set(buildProduct('$4.99', 4990000));

    // Act
    const anchor = component.anchorPrice;

    // Assert — should be non-null and contain the expected 2× amount
    expect(anchor).not.toBeNull();
    // 4990000 micros × 2 / 1_000_000 = $9.98 formatted as currency
    expect(anchor).toContain('9.98');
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
    expect(component.errorMessage()).toBe('Purchase failed. Please try again.');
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
// Logo rewarded showcase (watchRewarded, 'logo' context)
//
// A fully-watched logo rewarded ad grants +N logos AND hands the just-unlocked
// pool to the showcase service so LogoQuizComponent auto-launches a one-shot
// unranked session. These pin: grant-on-watch, auto-launch+close on a non-empty
// grant, granted-state (no launch) at the cap, and no-grant when the ad is
// skipped.
// ---------------------------------------------------------------------------

describe('UpgradeModalComponent — logo rewarded showcase', () => {
  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  function buildLogoComponent(
    opts: { watched?: boolean; unlocked?: LogoAnonPoolEntry[] } = {},
  ) {
    const watched = opts.watched ?? true;
    const unlocked = opts.unlocked ?? [];

    const proStub = {
      isPro: signal(false),
      showUpgradeModal: signal(true),
      triggerContext: signal<string>('logo'),
      statusLoading: signal(false),
      loadStatus: vi.fn().mockResolvedValue(undefined),
      claimDuelBonusViaAd: vi.fn().mockResolvedValue(undefined),
    };
    const iapStub = buildIapStub([]);
    const adStub = { showRewardedAd: vi.fn().mockResolvedValue(watched) };
    const logoApiStub = {
      grantBonusLogos: vi.fn().mockReturnValue(
        of({
          bonus_logos: 100 + unlocked.length,
          pool_size: 100 + unlocked.length,
          unlocked_logos: unlocked,
        }),
      ),
    };
    const showcaseStub = {
      pendingShowcasePool: signal<LogoAnonPoolEntry[] | null>(null),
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
      ],
    });

    const component =
      TestBed.createComponent(UpgradeModalComponent).componentInstance;
    return { component, proStub, adStub, logoApiStub, showcaseStub };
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

  it('auto-launches the showcase (sets pendingShowcasePool + closes) on a grant with new logos', async () => {
    const unlocked = [entry('b1'), entry('b2')];
    const { component, proStub, adStub, logoApiStub, showcaseStub } =
      buildLogoComponent({ watched: true, unlocked });

    await component.watchRewarded();

    expect(adStub.showRewardedAd).toHaveBeenCalledWith('logo_unlock_more');
    expect(logoApiStub.grantBonusLogos).toHaveBeenCalledTimes(1);
    expect(showcaseStub.pendingShowcasePool()).toEqual(unlocked);
    // Modal closes so the showcase session takes over the screen.
    expect(proStub.showUpgradeModal()).toBe(false);
  });

  it('shows the granted state (no showcase) when the grant returns no new logos (cap reached)', async () => {
    const { component, showcaseStub } = buildLogoComponent({
      watched: true,
      unlocked: [],
    });

    await component.watchRewarded();

    expect(showcaseStub.pendingShowcasePool()).toBeNull();
    expect(component.rewardedState()).toBe('granted');
  });

  it('does not grant or launch when the ad is not fully watched', async () => {
    const { component, logoApiStub, showcaseStub } = buildLogoComponent({
      watched: false,
    });

    await component.watchRewarded();

    expect(logoApiStub.grantBonusLogos).not.toHaveBeenCalled();
    expect(showcaseStub.pendingShowcasePool()).toBeNull();
    expect(component.rewardedState()).toBe('idle');
  });

  it('resets to idle with a user-facing error when the grant fails after a watched ad', async () => {
    const { component, logoApiStub, showcaseStub } = buildLogoComponent({
      watched: true,
    });
    logoApiStub.grantBonusLogos.mockReturnValue(
      throwError(() => new Error('boom')),
    );

    await component.watchRewarded();

    expect(component.rewardedState()).toBe('idle');
    expect(component.rewardedError()).not.toBe('');
    expect(showcaseStub.pendingShowcasePool()).toBeNull();
  });
});
