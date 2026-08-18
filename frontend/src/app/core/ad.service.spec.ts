/**
 * AdService — rewarded-only surface (Monetization v2 Phase 6).
 *
 * Interstitials and banners are deleted; every ad is user-initiated rewarded
 * video whose value is granted server-side via SSV. These tests pin:
 *   - initialize(): native gate, single AdMob.initialize, boot rewarded warm,
 *     idempotency, UMP consent flow, iOS ATT flow
 *   - showRewardedAd(): pro/web/pre-init gates (ad_suppressed), success path
 *     (ad_rewarded_shown + SSV user id pass-through), dismissal → false
 *   - warmRewardedAd()/isRewardedReady()
 *   - loadAdMob() promise cache
 *   - ad_load_failed analytics on a failed rewarded preload
 *
 * Harness: @capacitor/core and @capacitor-community/admob are module-mocked
 * (the dynamic import returns the stub); ProService/AnalyticsService are
 * TestBed stubs; localStorage cleared per test.
 */

import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AdService } from './ad.service';
import { ProService } from './pro.service';
import { AnalyticsService } from './analytics.service';

// ---------------------------------------------------------------------------
// Module-level mocks — hoisted so dynamic import() is intercepted
// ---------------------------------------------------------------------------

const { mockAdMob } = vi.hoisted(() => ({
  mockAdMob: {
    initialize: vi.fn().mockResolvedValue(undefined),
    prepareRewardVideoAd: vi.fn().mockResolvedValue(undefined),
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
  // String-enum stand-in so the service's `AdmobConsentStatus.REQUIRED` destructure resolves.
  AdmobConsentStatus: { NOT_REQUIRED: 'NOT_REQUIRED', OBTAINED: 'OBTAINED', REQUIRED: 'REQUIRED', UNKNOWN: 'UNKNOWN' },
}));

// Cross-file mock-registry bleed (#275): cache the Capacitor mock on globalThis
// so every spec file's factory returns the SAME object and per-test platform
// overrides always reach the service regardless of file load order.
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

// The service's ATT flow gates on the app being foreground/active before
// requesting the prompt (iOS drops pre-foreground ATT requests). Default the
// mock to "already active" so the request proceeds immediately in tests.
//
// #275 (App variant): @capacitor/app is force-inlined and spec files can
// share a worker (CI low-core / coverage). Every file's factory MUST return
// the SAME globalThis-cached object (seeded in test-setup.ts) — a private
// factory here would otherwise win the module cache for sibling files and
// make this file's addListener() assertions see zero calls for a spy the
// service never actually called through.
vi.mock('@capacitor/app', () => {
  const g = globalThis as unknown as {
    __capacitorAppMock?: { App: { getState: unknown; addListener: unknown } };
  };
  return g.__capacitorAppMock!;
});

import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function flushPromises(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
}

function buildProStub(isProValue = false) {
  return { isPro: vi.fn().mockReturnValue(isProValue) };
}

function buildAnalyticsStub() {
  return { track: vi.fn() };
}

function configureTestBed(
  proStub?: ReturnType<typeof buildProStub>,
  analyticsStub?: ReturnType<typeof buildAnalyticsStub>,
) {
  const pro = proStub ?? buildProStub();
  const analytics = analyticsStub ?? buildAnalyticsStub();
  TestBed.configureTestingModule({
    providers: [
      AdService,
      { provide: ProService, useValue: pro },
      { provide: AnalyticsService, useValue: analytics },
    ],
  });
  return { service: TestBed.inject(AdService), pro, analytics };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
  (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  (CapacitorApp.getState as ReturnType<typeof vi.fn>).mockResolvedValue({ isActive: true });
  (CapacitorApp.addListener as ReturnType<typeof vi.fn>).mockResolvedValue({ remove: vi.fn() });
  mockAdMob.showRewardVideoAd.mockResolvedValue({ type: 'coin', amount: 1 });
  mockAdMob.prepareRewardVideoAd.mockResolvedValue(undefined);
  // clearAllMocks() clears call history but NOT a queued mockResolvedValueOnce
  // backlog — an ATT test that queues but doesn't fully consume its once()
  // values would otherwise leak them into a later test. mockReset() drops the
  // queue before re-arming the default.
  mockAdMob.trackingAuthorizationStatus.mockReset().mockResolvedValue({ status: 'authorized' });
  mockAdMob.requestTrackingAuthorization.mockReset().mockResolvedValue(undefined);
  mockAdMob.requestConsentInfo.mockResolvedValue({
    status: 'NOT_REQUIRED',
    isConsentFormAvailable: false,
    canRequestAds: true,
    privacyOptionsRequirementStatus: 'NOT_REQUIRED',
  });
});

afterEach(() => {
  TestBed.resetTestingModule();
});

// ---------------------------------------------------------------------------
// initialize()
// ---------------------------------------------------------------------------

describe('AdService — initialize()', () => {
  it('is a no-op on non-native platforms', async () => {
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const { service } = configureTestBed();
    await service.initialize();
    expect(mockAdMob.initialize).not.toHaveBeenCalled();
  });

  it('calls AdMob.initialize once and warms the rewarded unit when native', async () => {
    const { service } = configureTestBed();
    await service.initialize();
    await flushPromises();
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
    expect(mockAdMob.prepareRewardVideoAd).toHaveBeenCalledTimes(1);
    expect(service.isRewardedReady()).toBe(true);
  });

  it('is idempotent — second call is a no-op (initialized guard)', async () => {
    const { service } = configureTestBed();
    await service.initialize();
    await service.initialize();
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
  });

  it('shows the UMP consent form when consent is REQUIRED and tracks the result', async () => {
    mockAdMob.requestConsentInfo.mockResolvedValue({
      status: 'REQUIRED',
      isConsentFormAvailable: true,
      canRequestAds: false,
      privacyOptionsRequirementStatus: 'REQUIRED',
    });
    const { service, analytics } = configureTestBed();
    await service.initialize();
    expect(mockAdMob.showConsentForm).toHaveBeenCalledTimes(1);
    expect(analytics.track).toHaveBeenCalledWith('ump_consent_result', { status: 'OBTAINED' });
    expect(service.privacyOptionsAvailable()).toBe(true);
  });

  it('still initializes AdMob when the consent fetch throws (fails open)', async () => {
    mockAdMob.requestConsentInfo.mockRejectedValueOnce(new Error('ump down'));
    const { service, analytics } = configureTestBed();
    await service.initialize();
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
    expect(analytics.track).toHaveBeenCalledWith('ump_consent_error', {});
  });

  it('requests ATT on iOS when notDetermined, then initializes', async () => {
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('ios');
    mockAdMob.trackingAuthorizationStatus
      .mockResolvedValueOnce({ status: 'notDetermined' })
      .mockResolvedValueOnce({ status: 'authorized' });
    const { service, analytics } = configureTestBed();
    await service.initialize();
    expect(mockAdMob.requestTrackingAuthorization).toHaveBeenCalledTimes(1);
    expect(analytics.track).toHaveBeenCalledWith('att_prompt_result', { status: 'authorized' });
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
  });

  it('still initializes AdMob when the ATT call throws', async () => {
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('ios');
    mockAdMob.trackingAuthorizationStatus.mockRejectedValueOnce(new Error('att hang'));
    const { service, analytics } = configureTestBed();
    await service.initialize();
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
    expect(analytics.track).toHaveBeenCalledWith('att_prompt_error', {});
  });

  // App Review 2.1 (round of 2026-08-12): the reviewer could not locate the ATT
  // prompt on iPadOS. Two hardenings are pinned here: a hung UMP consent lookup
  // must not starve the ATT request, and a silently-dropped prompt must arm a
  // one-shot foreground retry.
  it('a hung consent-info lookup fails open and still reaches ATT + init', async () => {
    vi.useFakeTimers();
    try {
      (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('ios');
      mockAdMob.requestConsentInfo.mockReturnValue(new Promise(() => undefined));
      mockAdMob.trackingAuthorizationStatus
        .mockResolvedValueOnce({ status: 'notDetermined' })
        .mockResolvedValueOnce({ status: 'authorized' });
      const { service, analytics } = configureTestBed();
      const init = service.initialize();
      await vi.advanceTimersByTimeAsync(11000);
      await init;
      expect(analytics.track).toHaveBeenCalledWith('ump_consent_info_timeout', {});
      expect(mockAdMob.requestTrackingAuthorization).toHaveBeenCalledTimes(1);
      expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('arms a one-shot foreground retry when iOS drops the prompt (status stays notDetermined)', async () => {
    // Real timers here previously raced the un-mocked ATT_PROMPT_SETTLE_MS
    // delay against wall-clock CI scheduling (#394 CI flake). Fake timers pin
    // it deterministically, matching the "hung consent-info" test above.
    vi.useFakeTimers();
    try {
      (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('ios');
      mockAdMob.trackingAuthorizationStatus
        .mockResolvedValueOnce({ status: 'notDetermined' })
        .mockResolvedValueOnce({ status: 'notDetermined' });
      const { service } = configureTestBed();
      const init = service.initialize();
      await vi.advanceTimersByTimeAsync(1000);
      await init;
      expect(CapacitorApp.addListener).toHaveBeenCalledWith(
        'appStateChange',
        expect.any(Function),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not arm the foreground retry when the prompt resolved (authorized)', async () => {
    vi.useFakeTimers();
    try {
      (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('ios');
      mockAdMob.trackingAuthorizationStatus
        .mockResolvedValueOnce({ status: 'notDetermined' })
        .mockResolvedValueOnce({ status: 'authorized' });
      const { service } = configureTestBed();
      const init = service.initialize();
      await vi.advanceTimersByTimeAsync(1000);
      await init;
      expect(CapacitorApp.addListener).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
// showRewardedAd()
// ---------------------------------------------------------------------------

describe('AdService — showRewardedAd()', () => {
  it('shows the ad for Pro users too — Pro removes forced formats only, and rewarded is user-initiated', async () => {
    const { service, analytics } = configureTestBed(buildProStub(true));
    await service.initialize();
    const shown = await service.showRewardedAd('points_topup');
    expect(shown).toBe(true);
    expect(mockAdMob.showRewardVideoAd).toHaveBeenCalled();
    expect(analytics.track).not.toHaveBeenCalledWith(
      'ad_suppressed',
      expect.objectContaining({ trigger: 'points_topup' }),
    );
  });

  it('suppresses on web (not_supported)', async () => {
    const { service, analytics } = configureTestBed();
    await service.initialize();
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const shown = await service.showRewardedAd('points_topup');
    expect(shown).toBe(false);
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', {
      trigger: 'points_topup',
      reason: 'not_supported',
    });
  });

  it('suppresses before initialize() completes (not_initialized)', async () => {
    const { service, analytics } = configureTestBed();
    const shown = await service.showRewardedAd('points_topup');
    expect(shown).toBe(false);
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', {
      trigger: 'points_topup',
      reason: 'not_initialized',
    });
  });

  it('returns true and tracks ad_rewarded_shown on a fully-watched ad', async () => {
    const { service, analytics } = configureTestBed();
    await service.initialize();
    const shown = await service.showRewardedAd('points_topup');
    expect(shown).toBe(true);
    expect(analytics.track).toHaveBeenCalledWith('ad_rewarded_shown', {
      trigger: 'points_topup',
      purpose: 'points',
      reward_type: 'coin',
      reward_amount: 1,
    });
  });

  it('passes the SSV user id into the rewarded prepare options', async () => {
    const { service } = configureTestBed();
    await service.initialize();
    await service.showRewardedAd('points_topup', { ssvUserId: 'user-9' });
    const optionCalls = mockAdMob.prepareRewardVideoAd.mock.calls.map((c) => c[0]);
    expect(optionCalls.some((o) => o?.ssv?.userId === 'user-9')).toBe(true);
  });

  it('returns false when the ad is dismissed early (show throws)', async () => {
    const { service } = configureTestBed();
    await service.initialize();
    mockAdMob.showRewardVideoAd.mockRejectedValueOnce(new Error('dismissed'));
    const shown = await service.showRewardedAd('points_topup');
    expect(shown).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// warm / ready / diagnostics / caching
// ---------------------------------------------------------------------------

describe('AdService — rewarded readiness + plumbing', () => {
  it('warmRewardedAd flips isRewardedReady — for Pro users too (rewarded is user-initiated)', async () => {
    const { service } = configureTestBed();
    await service.initialize();
    expect(service.isRewardedReady()).toBe(true); // boot warm

    // Boot preload fails (no fill) → not ready; a later warm retries. Pro is
    // NOT a gate here — Pro removes forced formats only.
    mockAdMob.prepareRewardVideoAd.mockRejectedValueOnce(new Error('no fill'));
    const pro = configureTestBedFresh(buildProStub(true));
    await pro.service.initialize();
    expect(pro.service.isRewardedReady()).toBe(false);
    mockAdMob.prepareRewardVideoAd.mockClear();
    await pro.service.warmRewardedAd();
    expect(mockAdMob.prepareRewardVideoAd).toHaveBeenCalledTimes(1);
    expect(pro.service.isRewardedReady()).toBe(true);
  });

  it('tracks ad_load_failed kind=rewarded when the preload fails', async () => {
    mockAdMob.prepareRewardVideoAd.mockRejectedValue(new Error('no fill'));
    const { service, analytics } = configureTestBed();
    await service.initialize();
    await flushPromises();
    expect(service.isRewardedReady()).toBe(false);
    expect(analytics.track).toHaveBeenCalledWith('ad_load_failed', { kind: 'rewarded' });
  });

  it('getDiagnostics reflects the rewarded-only state (no banner fields)', async () => {
    const { service } = configureTestBed();
    await service.initialize();
    const d = service.getDiagnostics();
    expect(d.initialized).toBe(true);
    expect(d.adLoaded).toBe(true); // rewarded preloaded
    expect(d.adUnitId).toBeTruthy(); // last rewarded prepare id
    expect('bannerVisible' in d).toBe(false);
  });
});

/** Second isolated TestBed for multi-instance tests. */
function configureTestBedFresh(proStub: ReturnType<typeof buildProStub>) {
  TestBed.resetTestingModule();
  return configureTestBed(proStub);
}
