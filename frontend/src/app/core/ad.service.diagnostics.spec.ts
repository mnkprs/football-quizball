/**
 * AdService — diagnostics + force-test-ads debug surface.
 *
 * Covers the hidden settings-sheet debug panel API added to support triaging
 * "no ads" on a TestFlight/Play build with no Mac/Xcode/DebugView:
 *   - getDiagnostics() snapshot shape + values
 *   - boot snapshot (bootInitOk/bootAttStatus/bootInitError) capture
 *   - boot snapshot is NOT overwritten by a later manual re-init
 *   - setForceTestAds() persists to localStorage and re-initializes live
 *   - forceTestAds is read from localStorage at construction
 *   - showTestRewardedNow() bypasses every gameplay gate
 *
 * Uses the dev environment (production=false), matching ad.service.spec.ts.
 * The production-only contract (forceTestAds ⇒ test IDs in a prod build) is
 * locked separately in ad.service.force-test-ads.spec.ts via an env mock.
 */

import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AdService } from './ad.service';
import { ProService } from './pro.service';
import { AnalyticsService } from './analytics.service';

const { mockAdMob } = vi.hoisted(() => ({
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

// Shared singleton across files — see #275 note in ad.service.spec.ts. Every
// spec's @capacitor/core mock must return the SAME Capacitor object so per-test
// platform overrides reach the service even when files share a worker.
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

const TEST_REWARDED_ANDROID = 'ca-app-pub-3940256099942544/5224354917';
const FORCE_TEST_ADS_KEY = 'stepovr_force_test_ads';

function buildProStub(isProValue = false) {
  return { isPro: vi.fn().mockReturnValue(isProValue) };
}

function buildAnalyticsStub() {
  return { track: vi.fn() };
}

function configure(pro = buildProStub(), analytics = buildAnalyticsStub()) {
  TestBed.configureTestingModule({
    providers: [
      AdService,
      { provide: ProService, useValue: pro },
      { provide: AnalyticsService, useValue: analytics },
    ],
  });
  return { service: TestBed.inject(AdService), pro, analytics };
}

describe('AdService — getDiagnostics()', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
    mockAdMob.initialize.mockResolvedValue(undefined);
    mockAdMob.prepareInterstitial.mockResolvedValue(undefined);
  });

  afterEach(() => TestBed.resetTestingModule());

  it('reports a healthy snapshot after a successful boot init', async () => {
    const { service } = configure();
    await service.initialize();

    const d = service.getDiagnostics();
    expect(d.platform).toBe('android');
    expect(d.native).toBe(true);
    expect(d.production).toBe(false); // dev env
    expect(d.forceTestAds).toBe(false);
    expect(d.bootInitOk).toBe(true);
    expect(d.initialized).toBe(true);
    expect(d.adLoaded).toBe(true);
    expect(d.lastInitError).toBeNull();
  });

  it('captures bootInitOk=false and the error when boot init throws', async () => {
    mockAdMob.initialize.mockRejectedValueOnce(new Error('sdk boom'));
    const { service } = configure();
    await service.initialize();

    const d = service.getDiagnostics();
    expect(d.bootInitOk).toBe(false);
    expect(d.bootInitError).toContain('sdk boom');
    expect(d.lastInitError).toContain('sdk boom');
    expect(d.initialized).toBe(false);
  });

  it('does NOT overwrite the boot snapshot when a later manual re-init succeeds', async () => {
    // Boot init fails → bootInitOk=false
    mockAdMob.initialize.mockRejectedValueOnce(new Error('boot fail'));
    const { service } = configure();
    await service.initialize();
    expect(service.getDiagnostics().bootInitOk).toBe(false);

    // Manual re-init from the panel succeeds → live initialized=true,
    // but the boot snapshot must remain false (the real diagnostic).
    mockAdMob.initialize.mockResolvedValue(undefined);
    await service.setForceTestAds(true);

    const d = service.getDiagnostics();
    expect(d.initialized).toBe(true);
    expect(d.bootInitOk).toBe(false); // preserved
    expect(d.forceTestAds).toBe(true);
  });

  it('captures iOS ATT status into the boot snapshot', async () => {
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('ios');
    mockAdMob.trackingAuthorizationStatus.mockResolvedValue({ status: 'denied' });
    const { service } = configure();
    await service.initialize();

    expect(service.getDiagnostics().bootAttStatus).toBe('denied');
  });
});

describe('AdService — setForceTestAds() persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
    mockAdMob.initialize.mockResolvedValue(undefined);
    mockAdMob.prepareInterstitial.mockResolvedValue(undefined);
  });

  afterEach(() => TestBed.resetTestingModule());

  it('writes the localStorage key when enabled and removes it when disabled', async () => {
    const { service } = configure();

    await service.setForceTestAds(true);
    expect(localStorage.getItem(FORCE_TEST_ADS_KEY)).toBe('1');
    expect(service.getDiagnostics().forceTestAds).toBe(true);

    await service.setForceTestAds(false);
    expect(localStorage.getItem(FORCE_TEST_ADS_KEY)).toBeNull();
    expect(service.getDiagnostics().forceTestAds).toBe(false);
  });

  it('re-runs AdMob.initialize so the new test-mode flag takes effect', async () => {
    const { service } = configure();
    await service.initialize();
    const initCallsAfterBoot = mockAdMob.initialize.mock.calls.length;

    await service.setForceTestAds(true);

    expect(mockAdMob.initialize.mock.calls.length).toBeGreaterThan(initCallsAfterBoot);
  });

  it('reads the persisted flag from localStorage at construction', () => {
    localStorage.setItem(FORCE_TEST_ADS_KEY, '1');
    const { service } = configure();

    expect(service.getDiagnostics().forceTestAds).toBe(true);
  });
});

describe('AdService — showTestRewardedNow()', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
    mockAdMob.initialize.mockResolvedValue(undefined);
    mockAdMob.prepareRewardVideoAd.mockResolvedValue(undefined);
    mockAdMob.showRewardVideoAd.mockResolvedValue({ type: 'coin', amount: 1 });
  });

  afterEach(() => TestBed.resetTestingModule());

  it('shows a TEST rewarded ad even for a Pro user (bypasses the pro gate)', async () => {
    // Pro would suppress the normal rewarded path.
    const pro = buildProStub(true);
    const { service } = configure(pro);

    const result = await service.showTestRewardedNow();

    expect(result.ok).toBe(true);
    expect(mockAdMob.prepareRewardVideoAd).toHaveBeenCalledWith({ adId: TEST_REWARDED_ANDROID });
    expect(mockAdMob.showRewardVideoAd).toHaveBeenCalled();
  });

  it('initializes on demand when not yet initialized', async () => {
    const { service } = configure();
    // Do NOT call initialize() first.

    const result = await service.showTestRewardedNow();

    expect(result.ok).toBe(true);
    expect(mockAdMob.initialize).toHaveBeenCalled();
    expect(service.getDiagnostics().initialized).toBe(true);
  });

  it('returns ok=false with the error and records lastLoadError when the load fails', async () => {
    const { service } = configure();
    await service.initialize();
    mockAdMob.prepareRewardVideoAd.mockRejectedValue(new Error('no fill'));

    const result = await service.showTestRewardedNow();

    expect(result.ok).toBe(false);
    expect(result.error).toContain('no fill');
    expect(service.getDiagnostics().lastLoadError).toContain('no fill');
    expect(mockAdMob.showRewardVideoAd).not.toHaveBeenCalled();
  });

  it('returns not_supported on a non-native platform', async () => {
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const { service } = configure();

    const result = await service.showTestRewardedNow();

    expect(result.ok).toBe(false);
    expect(mockAdMob.showRewardVideoAd).not.toHaveBeenCalled();
  });
});
