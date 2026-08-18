/**
 * AdService — force-test-ads contract under a PRODUCTION build.
 *
 * The dev-env spec (ad.service.diagnostics.spec.ts) can't prove the real point
 * of the feature, because in dev `environment.production` is already false so
 * test ads are used regardless. Here we mock `environment` as a production
 * build with real ad unit IDs and lock the contract:
 *
 *   forceTestAds OFF → real prod ad unit ID + initializeForTesting:false
 *   forceTestAds ON  → Google TEST ad unit ID + initializeForTesting:true
 *
 * Platform is iOS — the surface the override was built to verify on TestFlight.
 *
 * NOTE: the mocked-env values live inside vi.hoisted() so the hoisted vi.mock
 * factory can reference them (a vi.mock factory must not touch ordinary
 * top-level consts — those initialize *after* the hoisted mock runs).
 */

import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

const TEST_REWARDED_IOS = 'ca-app-pub-3940256099942544/1712485313';
const FORCE_TEST_ADS_KEY = 'stepovr_force_test_ads';

const { mockAdMob, ENV } = vi.hoisted(() => ({
  ENV: {
    production: true,
    admobInterstitialIos: 'ca-app-pub-7781323448253047/9397669011',
    admobInterstitialAndroid: 'ca-app-pub-7781323448253047/4423313001',
    admobRewardedIos: 'ca-app-pub-7781323448253047/8084587342',
    admobRewardedAndroid: 'ca-app-pub-7781323448253047/7729899558',
  },
  mockAdMob: {
    initialize: vi.fn().mockResolvedValue(undefined),
    prepareInterstitial: vi.fn().mockResolvedValue(undefined),
    prepareRewardVideoAd: vi.fn().mockResolvedValue(undefined),
    showInterstitial: vi.fn().mockResolvedValue(undefined),
    showRewardVideoAd: vi.fn().mockResolvedValue({ type: 'coin', amount: 1 }),
    trackingAuthorizationStatus: vi.fn().mockResolvedValue({ status: 'authorized' }),
    requestTrackingAuthorization: vi.fn().mockResolvedValue(undefined),
    requestConsentInfo: vi.fn().mockResolvedValue({
      status: 'NOT_REQUIRED',
      isConsentFormAvailable: false,
      canRequestAds: true,
      privacyOptionsRequirementStatus: 'NOT_REQUIRED',
    }),
    showConsentForm: vi.fn().mockResolvedValue({
      status: 'OBTAINED',
      isConsentFormAvailable: true,
      canRequestAds: true,
      privacyOptionsRequirementStatus: 'REQUIRED',
    }),
    showPrivacyOptionsForm: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@capacitor-community/admob', () => ({
  AdMob: mockAdMob,
  AdmobConsentStatus: { NOT_REQUIRED: 'NOT_REQUIRED', OBTAINED: 'OBTAINED', REQUIRED: 'REQUIRED', UNKNOWN: 'UNKNOWN' },
}));

// Shared singleton across files — see #275 note in ad.service.spec.ts. The
// default is 'android' (the value sibling specs expect); this file re-asserts
// getPlatform='ios' in its beforeEach so the override reaches the service via
// the same shared object.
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

// NOTE: environment is intentionally NOT vi.mock'd here. A module mock for
// '../../environments/environment' loses to sibling specs that import the real
// (dev) environment first when files share a worker process (#275) — the lost
// mock made this prod-build suite see production:false and serve TEST ad IDs.
// Instead we mutate the real environment object (a const-exported, shared
// reference) per-test in beforeEach and restore it in afterEach, so the prod
// contract always reaches the service and no dev-env sibling is disturbed.
// ad.service's ATT flow imports @capacitor/app statically; with @capacitor/core
// partial-mocked above, the real @capacitor/app would crash on registerPlugin.
//
// #275 (App variant): must return the SAME globalThis-cached object seeded in
// test-setup.ts — a private factory here would win the module cache for
// sibling files sharing a worker and make their addListener() assertions see
// zero calls for a spy the service actually called.
vi.mock('@capacitor/app', () => {
  const g = globalThis as unknown as {
    __capacitorAppMock?: { App: { getState: unknown; addListener: unknown } };
  };
  return g.__capacitorAppMock!;
});

import { Capacitor } from '@capacitor/core';
import { environment } from '../../environments/environment';
import { AdService } from './ad.service';
import { ProService } from './pro.service';
import { AnalyticsService } from './analytics.service';

const PROD_REWARDED_IOS = ENV.admobRewardedIos;
const ENV_KEYS = Object.keys(ENV) as (keyof typeof ENV)[];

function configure() {
  TestBed.configureTestingModule({
    providers: [
      AdService,
      { provide: ProService, useValue: { isPro: vi.fn().mockReturnValue(false) } },
      { provide: AnalyticsService, useValue: { track: vi.fn() } },
    ],
  });
  return TestBed.inject(AdService);
}

describe('AdService — force-test-ads in a production build', () => {
  const savedEnv: Record<string, unknown> = {};

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    // Apply the production env contract by mutating the shared real environment
    // object (restored in afterEach). A module mock would lose to sibling specs
    // that import the real (dev) environment first when files share a worker
    // (#275), making this prod-build suite see production:false and serve TEST
    // ad IDs.
    for (const k of ENV_KEYS) {
      savedEnv[k] = (environment as Record<string, unknown>)[k];
    }
    Object.assign(environment, ENV);
    // Re-assert this file's platform contract every test. vitest runs all specs
    // in one thread (singleThread), and a sibling ad.service spec mutates the
    // shared Capacitor.getPlatform mock to 'android' in its own beforeEach. With
    // module mocks shared across files, that bleeds in and this iOS-targeted
    // suite would otherwise serve Android ad unit IDs (order-dependent: passes
    // alone, fails when the contaminator runs first — e.g. in CI).
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('ios');
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    mockAdMob.initialize.mockResolvedValue(undefined);
    mockAdMob.prepareRewardVideoAd.mockResolvedValue(undefined);
  });

  afterEach(() => {
    Object.assign(environment, savedEnv); // restore dev env for sibling specs
    TestBed.resetTestingModule();
  });

  it('uses the REAL prod ad unit + initializeForTesting:false when the override is off', async () => {
    const service = configure();
    await service.initialize();

    expect(mockAdMob.initialize).toHaveBeenCalledWith({ initializeForTesting: false });
    expect(mockAdMob.prepareRewardVideoAd).toHaveBeenCalledWith({ adId: PROD_REWARDED_IOS });
    expect(service.getDiagnostics().adUnitId).toBe(PROD_REWARDED_IOS);
  });

  it('uses the TEST ad unit + initializeForTesting:true when the override is on at boot', async () => {
    // Persisted before construction → applied at boot init.
    localStorage.setItem(FORCE_TEST_ADS_KEY, '1');
    const service = configure();
    await service.initialize();

    expect(mockAdMob.initialize).toHaveBeenCalledWith({ initializeForTesting: true });
    expect(mockAdMob.prepareRewardVideoAd).toHaveBeenCalledWith({ adId: TEST_REWARDED_IOS });
    expect(service.getDiagnostics().adUnitId).toBe(TEST_REWARDED_IOS);
  });

  it('switches from real to test ads live when toggled on via setForceTestAds()', async () => {
    const service = configure();
    await service.initialize();
    expect(service.getDiagnostics().adUnitId).toBe(PROD_REWARDED_IOS);

    await service.setForceTestAds(true);

    expect(mockAdMob.initialize).toHaveBeenLastCalledWith({ initializeForTesting: true });
    expect(service.getDiagnostics().adUnitId).toBe(TEST_REWARDED_IOS);
  });
});
