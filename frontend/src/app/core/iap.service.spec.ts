/**
 * IapService unit tests.
 *
 * Covers:
 *   - initialize() idempotency: called twice only sets up the store once
 *   - initialize() in browser mode (CdvPurchase absent): sets initialized=true
 *     and does NOT throw
 *   - getProducts() after initialize(): maps native store product to IAPProduct
 *     interface with price from store (NOT a hardcoded '$4.99')
 *   - getProducts() with no price metadata: price field is null (NOT hardcoded
 *     '$4.99') — NOTE: iap.service.ts line 327 currently returns null when
 *     pricing is absent; if the code is changed to return a hardcoded fallback
 *     this test will catch the regression.
 *   - onApproved: skips non-IAP product IDs (e.g. application receipt)
 *   - onApproved: iOS path sends transactionId to validate-receipt
 *   - onApproved: Android path sends purchaseToken as receipt to validate-receipt
 *
 * CdvPurchase is mocked on globalThis before each test and cleaned up after.
 * HttpClient and ProService are stubbed via TestBed providers.
 */

import { TestBed } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { of } from 'rxjs';
import { IapService } from './iap.service';
import { ProService } from './pro.service';
import { ProfileStore } from './profile-store.service';

// ---------------------------------------------------------------------------
// CdvPurchase mock factory
// ---------------------------------------------------------------------------

/** Minimal mock of the CdvPurchase store global */
function buildCdvPurchaseMock(opts: {
  platform?: 'ios' | 'android';
  productPrice?: string | null;
  productPriceMicros?: number | null;
  productCurrency?: string | null;
} = {}) {
  const { platform = 'ios', productPrice = '$4.99', productPriceMicros = 4990000, productCurrency = 'USD' } = opts;

  const platformValue = platform === 'ios' ? 'apple' : 'google';

  const mockProduct: any = {
    id: 'stepovr_pro_lifetime_v2',
    title: 'STEPOVER Pro Lifetime',
    description: 'One-time purchase',
    pricing: productPrice !== null
      ? { price: productPrice, priceMicros: productPriceMicros, currency: productCurrency }
      : undefined,
    getOffer: vi.fn().mockReturnValue({ id: 'offer-1' }),
  };

  const whenChain: any = {
    approved: vi.fn().mockReturnThis(),
    finished: vi.fn().mockReturnThis(),
    verified: vi.fn().mockReturnThis(),
  };

  const storeMock: any = {
    defaultPlatform: vi.fn().mockReturnValue(platformValue),
    register: vi.fn(),
    when: vi.fn().mockReturnValue(whenChain),
    initialize: vi.fn().mockResolvedValue(undefined),
    get: vi.fn((id: string) => (id === 'stepovr_pro_lifetime_v2' ? mockProduct : undefined)),
    order: vi.fn().mockResolvedValue(undefined),
    restorePurchases: vi.fn().mockResolvedValue(undefined),
  };

  return {
    store: storeMock,
    Platform: {
      APPLE_APPSTORE: 'apple',
      GOOGLE_PLAY: 'google',
    },
    ProductType: {
      NON_CONSUMABLE: 'non_consumable',
      PAID_SUBSCRIPTION: 'paid_subscription',
      CONSUMABLE: 'consumable',
    },
    ErrorCode: {
      PAYMENT_CANCELLED: 'payment_cancelled',
    },
    whenChain,
    mockProduct,
  };
}

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function buildProServiceStub() {
  return {
    isPro: signal(false),
    refreshStatus: vi.fn().mockResolvedValue(undefined),
    loadStatus: vi.fn().mockResolvedValue(undefined),
    showUpgradeModal: signal(false),
    triggerContext: signal<string>('general'),
  };
}

function buildHttpClientStub() {
  return {
    post: vi.fn().mockReturnValue(of({ success: true })),
    get: vi.fn().mockReturnValue(of(null)),
  };
}

function buildService(httpStub?: any, proStub?: any) {
  const http = httpStub ?? buildHttpClientStub();
  const pro = proStub ?? buildProServiceStub();

  TestBed.configureTestingModule({
    providers: [
      IapService,
      { provide: HttpClient, useValue: http },
      { provide: ProService, useValue: pro },
      {
        provide: ProfileStore,
        useValue: { refresh: vi.fn().mockResolvedValue(undefined) },
      },
    ],
  });

  return {
    service: TestBed.inject(IapService),
    http,
    pro,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('IapService — initialize() idempotency', () => {
  afterEach(() => {
    delete (globalThis as any).CdvPurchase;
    TestBed.resetTestingModule();
  });

  it('calls store.initialize() only once when initialize() is called twice', async () => {
    // Arrange
    const cdv = buildCdvPurchaseMock();
    (globalThis as any).CdvPurchase = cdv;
    const { service } = buildService();

    // Act
    await service.initialize();
    await service.initialize(); // second call should be a no-op

    // Assert — store.initialize called exactly once
    expect(cdv.store.initialize).toHaveBeenCalledTimes(1);
    expect(cdv.store.register).toHaveBeenCalledTimes(1);
  });

  it('sets initialized=true after first successful initialize()', async () => {
    // Arrange
    const cdv = buildCdvPurchaseMock();
    (globalThis as any).CdvPurchase = cdv;
    const { service } = buildService();
    expect(service.initialized()).toBe(false);

    // Act
    await service.initialize();

    // Assert
    expect(service.initialized()).toBe(true);
  });

  it('sets initialized=true when CdvPurchase is absent (browser mode)', async () => {
    // Arrange — no CdvPurchase global (browser/dev mode)
    delete (globalThis as any).CdvPurchase;
    const { service } = buildService();

    // Act
    await service.initialize();

    // Assert — service degrades gracefully
    expect(service.initialized()).toBe(true);
    expect(service.products()).toHaveLength(0);
  });
});

describe('IapService — getProducts() mapping', () => {
  afterEach(() => {
    delete (globalThis as any).CdvPurchase;
    TestBed.resetTestingModule();
  });

  it('maps native store product to IAPProduct with localized price from store', async () => {
    // Arrange
    const cdv = buildCdvPurchaseMock({ productPrice: '€4.99', productPriceMicros: 4990000, productCurrency: 'EUR' });
    (globalThis as any).CdvPurchase = cdv;
    const { service } = buildService();

    // Act
    await service.initialize();
    const products = service.getProducts();

    // Assert — price is from the native store, NOT a hardcoded fallback
    expect(products).toHaveLength(1);
    expect(products[0].id).toBe('stepovr_pro_lifetime_v2');
    expect(products[0].price).toBe('€4.99');
    expect(products[0].currency).toBe('EUR');
    expect(products[0].priceMicros).toBe(4990000);
    expect(products[0].type).toBe('non-consumable');
  });

  it('maps native store product to IAPProduct with JPY pricing for a Japanese storefront', async () => {
    // Arrange — JPY has no decimal places; locale string uses ¥ symbol.
    // Apple Tier 5 in Japan is ¥720 → priceMicros = 720_000_000, currency = 'JPY'.
    const cdv = buildCdvPurchaseMock({ productPrice: '¥720', productPriceMicros: 720_000_000, productCurrency: 'JPY' });
    (globalThis as any).CdvPurchase = cdv;
    const { service } = buildService();

    // Act
    await service.initialize();
    const products = service.getProducts();

    // Assert — service must pass through native JPY pricing untouched (no USD coercion).
    expect(products).toHaveLength(1);
    expect(products[0].price).toBe('¥720');
    expect(products[0].currency).toBe('JPY');
    expect(products[0].priceMicros).toBe(720_000_000);
    expect(products[0].price).not.toContain('$');
    expect(products[0].price).not.toContain('€');
  });

  it('returns price=null when store metadata has no pricing object', async () => {
    // Arrange — native store returns product with no pricing (metadata not yet loaded)
    const cdv = buildCdvPurchaseMock({ productPrice: null });
    (globalThis as any).CdvPurchase = cdv;
    const { service } = buildService();

    // Act
    await service.initialize();
    const products = service.getProducts();

    // Assert — price must be null, NOT a hardcoded '$4.99'
    // This test will catch any regression where a hardcoded fallback is added.
    expect(products[0].price).toBeNull();
    expect(products[0].price).not.toBe('$4.99');
    expect(products[0].priceMicros).toBeNull();
  });

  it('returns empty array when store.get returns no product for the lifetime SKU', async () => {
    // Arrange — store.get returns undefined (product not registered yet)
    const cdv = buildCdvPurchaseMock();
    cdv.store.get = vi.fn().mockReturnValue(undefined);
    (globalThis as any).CdvPurchase = cdv;
    const { service } = buildService();

    // Act
    await service.initialize();

    // Assert
    expect(service.getProducts()).toHaveLength(0);
  });

  it('registers PRODUCT_LIFETIME as NON_CONSUMABLE on the correct platform', async () => {
    // Arrange
    const cdv = buildCdvPurchaseMock({ platform: 'ios' });
    (globalThis as any).CdvPurchase = cdv;
    const { service } = buildService();

    // Act
    await service.initialize();

    // Assert — the v2 catalog registers lifetime (non-consumable), the two
    // Pro subs, and the four consumable Points packs on the same platform.
    expect(cdv.store.register).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'stepovr_pro_lifetime_v2',
          type: cdv.ProductType.NON_CONSUMABLE,
          platform: cdv.Platform.APPLE_APPSTORE,
        }),
        expect.objectContaining({
          id: 'stepovr_pro_yearly',
          type: cdv.ProductType.PAID_SUBSCRIPTION,
        }),
        expect.objectContaining({
          id: 'stepovr_points_550',
          type: cdv.ProductType.CONSUMABLE,
        }),
      ]),
    );
  });
});

describe('IapService — onApproved (purchase flow state machine)', () => {
  afterEach(() => {
    delete (globalThis as any).CdvPurchase;
    TestBed.resetTestingModule();
  });

  /**
   * Extract the `approved` callback that was registered via store.when().approved(...).
   * When we call store.when() the chain is captured in whenChain.approved mock.calls[0][0].
   */
  function getApprovedCallback(cdv: ReturnType<typeof buildCdvPurchaseMock>) {
    // whenChain.approved is called with the callback as the first arg
    const calls = (cdv.whenChain.approved as ReturnType<typeof vi.fn>).mock.calls;
    if (calls.length === 0) return null;
    return calls[0][0] as (transaction: any) => Promise<void>;
  }

  it('skips non-IAP productId (e.g. application-level receipt like com.stepovr.app)', async () => {
    // Arrange
    const cdv = buildCdvPurchaseMock();
    (globalThis as any).CdvPurchase = cdv;
    const http = buildHttpClientStub();
    const { service } = buildService(http);
    await service.initialize();

    const onApproved = getApprovedCallback(cdv);
    if (!onApproved) throw new Error('approved callback not registered');

    // Act — simulate approval of an application receipt (bundle id, not a product)
    await onApproved({
      platform: cdv.Platform.APPLE_APPSTORE,
      products: [{ id: 'com.stepovr.app' }], // NOT in KNOWN_IAP_PRODUCTS
      transactionId: 'appstore.application',
      nativePurchase: {},
      parentReceipt: {},
      verify: vi.fn(),
    });

    // Assert — validate-receipt must NOT have been called
    expect(http.post).not.toHaveBeenCalled();
  });

  it('iOS path: sends transactionId (not receipt) to validate-receipt', async () => {
    // Arrange
    const cdv = buildCdvPurchaseMock({ platform: 'ios' });
    (globalThis as any).CdvPurchase = cdv;
    const http = buildHttpClientStub();
    const pro = buildProServiceStub();
    const { service } = buildService(http, pro);
    await service.initialize();

    const onApproved = getApprovedCallback(cdv);
    if (!onApproved) throw new Error('approved callback not registered');

    const verifyFn = vi.fn();

    // Act
    await onApproved({
      platform: cdv.Platform.APPLE_APPSTORE,
      products: [{ id: 'stepovr_pro_lifetime_v2' }],
      transactionId: 'ios-tx-12345',
      nativePurchase: { transactionId: 'ios-tx-12345' },
      parentReceipt: {},
      verify: verifyFn,
    });

    // Assert — POST body has platform=ios and transactionId (no receipt)
    expect(http.post).toHaveBeenCalledWith(
      expect.stringContaining('/api/subscription/validate-receipt'),
      expect.objectContaining({
        platform: 'ios',
        productId: 'stepovr_pro_lifetime_v2',
        transactionId: 'ios-tx-12345',
      }),
    );
    expect(http.post).toHaveBeenCalledTimes(1);
    // And transaction.verify() was called to signal success to the store
    expect(verifyFn).toHaveBeenCalled();
  });

  it('Android path: sends purchaseToken as receipt to validate-receipt', async () => {
    // Arrange
    const cdv = buildCdvPurchaseMock({ platform: 'android' });
    (globalThis as any).CdvPurchase = cdv;
    const http = buildHttpClientStub();
    const pro = buildProServiceStub();
    const { service } = buildService(http, pro);
    await service.initialize();

    const onApproved = getApprovedCallback(cdv);
    if (!onApproved) throw new Error('approved callback not registered');

    const verifyFn = vi.fn();

    // Act
    await onApproved({
      platform: cdv.Platform.GOOGLE_PLAY,
      products: [{ id: 'stepovr_pro_lifetime_v2' }],
      transactionId: 'android-order-id',
      nativePurchase: { purchaseToken: 'google-purchase-token-xyz' },
      parentReceipt: {},
      verify: verifyFn,
    });

    // Assert — POST body has platform=android and receipt=purchaseToken
    expect(http.post).toHaveBeenCalledWith(
      expect.stringContaining('/api/subscription/validate-receipt'),
      expect.objectContaining({
        platform: 'android',
        productId: 'stepovr_pro_lifetime_v2',
        receipt: 'google-purchase-token-xyz',
      }),
    );
    // The body must NOT contain transactionId for Android
    const postBody = (http.post as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(postBody.transactionId).toBeUndefined();
  });

  it('refreshes ProService status after successful receipt validation', async () => {
    // Arrange
    const cdv = buildCdvPurchaseMock({ platform: 'ios' });
    (globalThis as any).CdvPurchase = cdv;
    const pro = buildProServiceStub();
    const { service } = buildService(undefined, pro);
    await service.initialize();

    const onApproved = getApprovedCallback(cdv);
    if (!onApproved) throw new Error('approved callback not registered');

    // Act
    await onApproved({
      platform: cdv.Platform.APPLE_APPSTORE,
      products: [{ id: 'stepovr_pro_lifetime_v2' }],
      transactionId: 'ios-tx-refresh',
      nativePurchase: {},
      parentReceipt: {},
      verify: vi.fn(),
    });

    // Assert — ProService.refreshStatus was called to flip isPro immediately
    expect(pro.refreshStatus).toHaveBeenCalled();
  });

  it('leaves transaction unverified when validate-receipt HTTP call fails', async () => {
    // Arrange — HTTP call rejects
    const cdv = buildCdvPurchaseMock({ platform: 'ios' });
    (globalThis as any).CdvPurchase = cdv;
    const http = buildHttpClientStub();
    const { throwError } = await import('rxjs');
    http.post = vi.fn().mockReturnValue(throwError(() => new Error('network error')));

    const { service } = buildService(http);
    await service.initialize();

    const onApproved = getApprovedCallback(cdv);
    if (!onApproved) throw new Error('approved callback not registered');

    const verifyFn = vi.fn();

    // Act — should NOT throw, error is caught internally
    await expect(
      onApproved({
        platform: cdv.Platform.APPLE_APPSTORE,
        products: [{ id: 'stepovr_pro_lifetime_v2' }],
        transactionId: 'ios-tx-fail',
        nativePurchase: {},
        parentReceipt: {},
        verify: verifyFn,
      }),
    ).resolves.not.toThrow();

    // Assert — transaction.verify() was NOT called (stay in approved state for retry)
    expect(verifyFn).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// purchase() — store.order() resolve-with-IError contract (cancellation bug).
//
// cordova-plugin-purchase v13's store.order() RESOLVES with an IError on
// failure (incl. user cancellation) — it does NOT reject (store.js:3615
// callResolve(appStoreError(PAYMENT_CANCELLED, ...)) + store.js:2107 returns
// the IError). These tests pin that contract: a cancel must return promptly
// (no 60s approval-timeout hang) and a non-cancel error must surface promptly.
//
// REGRESSION GUARD: the older test below mocks store.order with
// `mockRejectedValue(...)`, a path the real plugin never takes. On the
// pre-fix code, mockResolvedValue({isError}) falls through to `await approval`
// and hangs until the vitest timeout — that hang IS the failure these catch.
// ---------------------------------------------------------------------------
describe('IapService — purchase() store.order resolve-with-IError', () => {
  afterEach(() => {
    delete (globalThis as any).CdvPurchase;
    TestBed.resetTestingModule();
  });

  it('returns promptly (no approval-timeout hang) when store.order RESOLVES with a PAYMENT_CANCELLED IError', async () => {
    // Arrange — real v13 cancel: order() RESOLVES with an IError, never rejects.
    const cdv = buildCdvPurchaseMock({ platform: 'ios' });
    cdv.store.order = vi.fn().mockResolvedValue({
      isError: true,
      code: 'payment_cancelled',
      message: 'The user cancelled the order.',
    });
    (globalThis as any).CdvPurchase = cdv;
    const pro = buildProServiceStub(); // isPro stays false (user did not buy)
    const { service } = buildService(undefined, pro);
    await service.initialize();
    const logSpy = vi.spyOn(service, 'logIapEvent');

    // Act + Assert — must resolve quickly without throwing. On the pre-fix
    // code this awaits the 60s approval promise and the test times out.
    await expect(service.purchaseLifetime()).resolves.toBeUndefined();

    // purchasing flag is released so the modal button leaves "Processing…".
    expect(service.purchasing()).toBe(false);

    // Funnel: store_returned recorded as a failure with the cancel code,
    // and we must NOT have falsely logged a success or an entitlement grant.
    const storeCalls = logSpy.mock.calls.filter((c) => c[0] === 'iap.store_returned');
    expect(storeCalls.some((c) => c[1].success === false && c[1].store_error_code === 'payment_cancelled')).toBe(true);
    expect(storeCalls.some((c) => c[1].success === true)).toBe(false);
    expect(logSpy.mock.calls.some((c) => c[0] === 'iap.entitlement_granted')).toBe(false);
  });

  it('surfaces (rejects) promptly when store.order RESOLVES with a non-cancel IError', async () => {
    // Arrange — a genuine store failure (not a cancel) resolves with an IError.
    const cdv = buildCdvPurchaseMock({ platform: 'ios' });
    cdv.store.order = vi.fn().mockResolvedValue({
      isError: true,
      code: 'purchase_failed',
      message: 'Purchase failed',
    });
    (globalThis as any).CdvPurchase = cdv;
    const { service } = buildService();
    await service.initialize();

    // Act + Assert — must reject quickly (the modal shows its error state),
    // not hang until the approval timeout.
    await expect(service.purchaseLifetime()).rejects.toThrow();
    expect(service.purchasing()).toBe(false);
  });

  it('clears the pending-approval timer on cancel so a second purchase can start', async () => {
    // Arrange
    const cdv = buildCdvPurchaseMock({ platform: 'ios' });
    cdv.store.order = vi.fn().mockResolvedValue({
      isError: true,
      code: 'payment_cancelled',
      message: 'cancelled',
    });
    (globalThis as any).CdvPurchase = cdv;
    const { service } = buildService();
    await service.initialize();

    // Act — cancel once, then attempt again. If the first attempt leaked its
    // pending-approval entry, the re-entrancy guard would swallow the second.
    await service.purchaseLifetime();
    await service.purchaseLifetime();

    // Assert — order() was reached both times (no stuck in-flight lock).
    expect(cdv.store.order).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// Phase 5 funnel events: attempt_started, store_returned, backend_recorded,
// entitlement_granted — plus correlation_id end-to-end.
// ---------------------------------------------------------------------------
describe('IapService — Phase 5 funnel events', () => {
  afterEach(() => {
    delete (globalThis as any).CdvPurchase;
    TestBed.resetTestingModule();
  });

  function getApprovedCallback(cdv: ReturnType<typeof buildCdvPurchaseMock>) {
    const calls = (cdv.whenChain.approved as ReturnType<typeof vi.fn>).mock.calls;
    if (calls.length === 0) return null;
    return calls[0][0] as (transaction: any) => Promise<void>;
  }

  it('emits iap.attempt_started when purchase() initiates', async () => {
    const cdv = buildCdvPurchaseMock({ platform: 'ios' });
    (globalThis as any).CdvPurchase = cdv;
    const pro = buildProServiceStub();
    pro.isPro = signal(true) as any; // skip awaiting approval to keep test fast
    const { service } = buildService(undefined, pro);
    await service.initialize();
    const logSpy = vi.spyOn(service, 'logIapEvent');

    await service.purchaseLifetime();

    const attemptCall = logSpy.mock.calls.find((c) => c[0] === 'iap.attempt_started');
    expect(attemptCall).toBeDefined();
    expect(attemptCall![1]).toMatchObject({
      product_id: 'stepovr_pro_lifetime_v2',
      platform: 'ios',
    });
    expect(typeof attemptCall![1].correlation_id).toBe('string');
    expect(attemptCall![1].correlation_id.length).toBeGreaterThan(0);
    expect(typeof attemptCall![1].ts).toBe('number');
  });

  it('emits iap.store_returned with success=true after store.order resolves', async () => {
    const cdv = buildCdvPurchaseMock({ platform: 'ios' });
    (globalThis as any).CdvPurchase = cdv;
    const pro = buildProServiceStub();
    pro.isPro = signal(true) as any;
    const { service } = buildService(undefined, pro);
    await service.initialize();
    const logSpy = vi.spyOn(service, 'logIapEvent');

    await service.purchaseLifetime();

    const storeCall = logSpy.mock.calls.find((c) => c[0] === 'iap.store_returned');
    expect(storeCall).toBeDefined();
    expect(storeCall![1]).toMatchObject({ success: true });
    expect(typeof storeCall![1].correlation_id).toBe('string');
  });

  it('emits iap.store_returned with success=false and store_error_code on store.order rejection', async () => {
    const cdv = buildCdvPurchaseMock({ platform: 'ios' });
    cdv.store.order = vi.fn().mockRejectedValue({ code: 'payment_cancelled' });
    (globalThis as any).CdvPurchase = cdv;
    const { service } = buildService();
    await service.initialize();
    const logSpy = vi.spyOn(service, 'logIapEvent');

    await service.purchaseLifetime(); // cancel is swallowed (no throw)

    const storeCall = logSpy.mock.calls.find(
      (c) => c[0] === 'iap.store_returned' && c[1].success === false,
    );
    expect(storeCall).toBeDefined();
    expect(storeCall![1]).toMatchObject({
      success: false,
      store_error_code: 'payment_cancelled',
    });
  });

  it('emits iap.backend_recorded with latency_ms after validate-receipt resolves', async () => {
    const cdv = buildCdvPurchaseMock({ platform: 'ios' });
    (globalThis as any).CdvPurchase = cdv;
    const http = buildHttpClientStub();
    const pro = buildProServiceStub();
    const { service } = buildService(http, pro);
    await service.initialize();
    const logSpy = vi.spyOn(service, 'logIapEvent');

    const onApproved = getApprovedCallback(cdv);
    if (!onApproved) throw new Error('approved callback not registered');

    await onApproved({
      platform: cdv.Platform.APPLE_APPSTORE,
      products: [{ id: 'stepovr_pro_lifetime_v2' }],
      transactionId: 'ios-tx-recorded',
      nativePurchase: {},
      parentReceipt: {},
      verify: vi.fn(),
    });

    const recordedCall = logSpy.mock.calls.find((c) => c[0] === 'iap.backend_recorded');
    expect(recordedCall).toBeDefined();
    expect(typeof recordedCall![1].correlation_id).toBe('string');
    expect(typeof recordedCall![1].latency_ms).toBe('number');
    expect(recordedCall![1].latency_ms).toBeGreaterThanOrEqual(0);
  });

  it('emits iap.entitlement_granted when ProService.isPro flips true after validation', async () => {
    const cdv = buildCdvPurchaseMock({ platform: 'ios' });
    (globalThis as any).CdvPurchase = cdv;
    const pro = buildProServiceStub();
    pro.isPro = signal(true) as any; // simulate backend flipping pro
    const { service } = buildService(undefined, pro);
    await service.initialize();
    const logSpy = vi.spyOn(service, 'logIapEvent');

    const onApproved = getApprovedCallback(cdv);
    if (!onApproved) throw new Error('approved callback not registered');

    await onApproved({
      platform: cdv.Platform.APPLE_APPSTORE,
      products: [{ id: 'stepovr_pro_lifetime_v2' }],
      transactionId: 'ios-tx-entitled',
      nativePurchase: {},
      parentReceipt: {},
      verify: vi.fn(),
    });

    const grantedCall = logSpy.mock.calls.find((c) => c[0] === 'iap.entitlement_granted');
    expect(grantedCall).toBeDefined();
    expect(typeof grantedCall![1].correlation_id).toBe('string');
  });

  it('sends correlation_id in the validate-receipt request body (iOS)', async () => {
    const cdv = buildCdvPurchaseMock({ platform: 'ios' });
    (globalThis as any).CdvPurchase = cdv;
    const http = buildHttpClientStub();
    const { service } = buildService(http);
    await service.initialize();

    const onApproved = getApprovedCallback(cdv);
    if (!onApproved) throw new Error('approved callback not registered');

    await onApproved({
      platform: cdv.Platform.APPLE_APPSTORE,
      products: [{ id: 'stepovr_pro_lifetime_v2' }],
      transactionId: 'ios-tx-corr',
      nativePurchase: {},
      parentReceipt: {},
      verify: vi.fn(),
    });

    const postBody = (http.post as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(typeof postBody.correlation_id).toBe('string');
    expect(postBody.correlation_id.length).toBeGreaterThan(0);
  });

  it('sends correlation_id in the validate-receipt request body (Android)', async () => {
    const cdv = buildCdvPurchaseMock({ platform: 'android' });
    (globalThis as any).CdvPurchase = cdv;
    const http = buildHttpClientStub();
    const { service } = buildService(http);
    await service.initialize();

    const onApproved = getApprovedCallback(cdv);
    if (!onApproved) throw new Error('approved callback not registered');

    await onApproved({
      platform: cdv.Platform.GOOGLE_PLAY,
      products: [{ id: 'stepovr_pro_lifetime_v2' }],
      transactionId: 'android-order-corr',
      nativePurchase: { purchaseToken: 'google-token-corr' },
      parentReceipt: {},
      verify: vi.fn(),
    });

    const postBody = (http.post as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(typeof postBody.correlation_id).toBe('string');
    expect(postBody.correlation_id.length).toBeGreaterThan(0);
  });

  it('logIapEvent never receives raw receipt or purchaseToken in any payload', async () => {
    const cdv = buildCdvPurchaseMock({ platform: 'android' });
    (globalThis as any).CdvPurchase = cdv;
    const http = buildHttpClientStub();
    const { service } = buildService(http);
    await service.initialize();
    const logSpy = vi.spyOn(service, 'logIapEvent');

    const onApproved = getApprovedCallback(cdv);
    if (!onApproved) throw new Error('approved callback not registered');

    await onApproved({
      platform: cdv.Platform.GOOGLE_PLAY,
      products: [{ id: 'stepovr_pro_lifetime_v2' }],
      transactionId: 'android-leak-probe',
      nativePurchase: { purchaseToken: 'SECRET_TOKEN_VALUE' },
      parentReceipt: {},
      verify: vi.fn(),
    });

    for (const call of logSpy.mock.calls) {
      const serialized = JSON.stringify(call[1] ?? {});
      expect(serialized).not.toContain('SECRET_TOKEN_VALUE');
    }
  });
});
