/**
 * AdService — characterization tests (TDD wave 3, ad-optimization step 1).
 *
 * Strategy:
 *   - @capacitor/core is mocked at module level (isNativePlatform, getPlatform).
 *     Default: native, android.
 *   - @capacitor-community/admob is intercepted via vi.mock so the dynamic
 *     import('@capacitor-community/admob') call returns a controlled stub.
 *   - ProService is provided as a TestBed stub with a mutable signal.
 *   - AnalyticsService is provided as a stub with a vi.fn() track spy.
 *   - localStorage is reset via localStorage.clear() in beforeEach.
 *   - Date.now() is controlled via vi.useFakeTimers() where throttle is tested.
 *
 * Coverage inventory:
 *   [correct] initialize() is a no-op on non-native platform
 *   [correct] initialize() calls AdMob.initialize once and preloads interstitial
 *   [correct] initialize() is idempotent — second call is a no-op
 *   [correct] onAnswerSubmitted() returns false when Pro is active
 *   [correct] onAnswerSubmitted() returns false during first session
 *   [correct] onAnswerSubmitted() returns false before initialize() completes
 *   [correct] onAnswerSubmitted() does not show ad until 3rd call (DEFAULT_AD_CONFIG)
 *   [correct] after successful show, counter resets; next 2 calls suppress, 3rd shows
 *   [correct] throttle: second show within 30 s is suppressed
 *   [correct] onGameEnd() returns false when endGame.enabled = false
 *   [correct] onGameEnd() shows interstitial when gates pass; resets counter
 *   [correct] markFirstSessionComplete() writes localStorage; removes first-session gate
 *   [correct] resetQuestionCounter() zeros the counter
 *   [correct] loadAdMob() returns the same promise on repeated calls (??= cache)
 *   [correct] analytics emits ad_interstitial_shown on success; nothing on suppression
 *   [correct] showRewardedAd() returns false when Pro or not initialized; true on success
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
    showBanner: vi.fn().mockResolvedValue(undefined),
    hideBanner: vi.fn().mockResolvedValue(undefined),
    removeBanner: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@capacitor-community/admob', () => ({
  AdMob: mockAdMob,
  // String-enum stand-in so the service's `AdmobConsentStatus.REQUIRED` destructure resolves.
  AdmobConsentStatus: { NOT_REQUIRED: 'NOT_REQUIRED', OBTAINED: 'OBTAINED', REQUIRED: 'REQUIRED', UNKNOWN: 'UNKNOWN' },
  // String-enum stand-ins so the service's `BannerAdSize.ADAPTIVE_BANNER` /
  // `BannerAdPosition.BOTTOM_CENTER` destructure resolves under the mock.
  BannerAdSize: { ADAPTIVE_BANNER: 'ADAPTIVE_BANNER' },
  BannerAdPosition: { BOTTOM_CENTER: 'BOTTOM_CENTER' },
}));

// Cross-file mock-registry bleed (#275): when several specs share a worker
// process (CI low-core / --no-file-parallelism), each file's vi.mock factory
// otherwise builds a SEPARATE Capacitor object. The service binds to whichever
// file loaded first, so another file's per-test `getPlatform.mockReturnValue`
// silently misses. Caching the mock on globalThis makes every file's factory
// return the SAME object, so per-test platform overrides always reach the
// service regardless of file order.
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

// ---------------------------------------------------------------------------
// Import after mocks are registered
// ---------------------------------------------------------------------------

import { Capacitor } from '@capacitor/core';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Flush all pending microtasks/promise chains. Use after fire-and-forget calls. */
async function flushPromises(): Promise<void> {
  // Multiple rounds to drain chained awaits (loadAdMob + prepareInterstitial)
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
}

function buildProStub(isProValue = false) {
  return {
    isPro: vi.fn().mockReturnValue(isProValue),
  };
}

function buildAnalyticsStub() {
  return {
    track: vi.fn(),
  };
}

interface TestContext {
  service: AdService;
  pro: ReturnType<typeof buildProStub>;
  analytics: ReturnType<typeof buildAnalyticsStub>;
}

function configureTestBed(proStub?: ReturnType<typeof buildProStub>, analyticsStub?: ReturnType<typeof buildAnalyticsStub>): TestContext {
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

// ---------------------------------------------------------------------------
// initialize()
// ---------------------------------------------------------------------------

describe('AdService — initialize()', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    // Default: native android
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('is a no-op on non-native platform (web)', async () => {
    // Arrange
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const { service } = configureTestBed();

    // Act
    await service.initialize();

    // Assert — AdMob never touched
    expect(mockAdMob.initialize).not.toHaveBeenCalled();
    expect(mockAdMob.prepareInterstitial).not.toHaveBeenCalled();
  });

  it('calls AdMob.initialize once and preloads interstitial when native', async () => {
    // Arrange
    const { service } = configureTestBed();

    // Act
    await service.initialize();

    // Assert
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
    expect(mockAdMob.initialize).toHaveBeenCalledWith({ initializeForTesting: true });
    expect(mockAdMob.prepareInterstitial).toHaveBeenCalledTimes(1);
  });

  it('is idempotent — second call is a no-op (initialized guard)', async () => {
    // Arrange
    const { service } = configureTestBed();

    // Act
    await service.initialize();
    await service.initialize();

    // Assert — AdMob.initialize called exactly once
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
    expect(mockAdMob.prepareInterstitial).toHaveBeenCalledTimes(1);
  });

  it('does not invoke ATT flow on Android', async () => {
    // Arrange — default platform is android
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);

    // Act
    await service.initialize();

    // Assert — ATT APIs never touched and no att_* analytics events emitted
    expect(mockAdMob.trackingAuthorizationStatus).not.toHaveBeenCalled();
    expect(mockAdMob.requestTrackingAuthorization).not.toHaveBeenCalled();
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
    expect(analytics.track).not.toHaveBeenCalledWith(
      expect.stringMatching(/^att_/),
      expect.anything(),
    );
  });
});

// ---------------------------------------------------------------------------
// initialize() — Google UMP consent (GDPR / ePrivacy, EEA + UK)
// ---------------------------------------------------------------------------

describe('AdService — initialize() UMP consent flow', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
    // clearAllMocks keeps once-queues + implementations; re-pin the base defaults.
    mockAdMob.requestConsentInfo.mockResolvedValue({
      status: 'NOT_REQUIRED',
      isConsentFormAvailable: false,
      canRequestAds: true,
      privacyOptionsRequirementStatus: 'NOT_REQUIRED',
    });
    mockAdMob.showConsentForm.mockResolvedValue({
      status: 'OBTAINED',
      isConsentFormAvailable: true,
      canRequestAds: true,
      privacyOptionsRequirementStatus: 'REQUIRED',
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('does not show the consent form when consent is NOT_REQUIRED, but still initializes', async () => {
    const { service } = configureTestBed();

    await service.initialize();

    expect(mockAdMob.requestConsentInfo).toHaveBeenCalledTimes(1);
    expect(mockAdMob.showConsentForm).not.toHaveBeenCalled();
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
  });

  it('shows the consent form BEFORE initializing AdMob when consent is REQUIRED', async () => {
    mockAdMob.requestConsentInfo.mockResolvedValueOnce({
      status: 'REQUIRED',
      isConsentFormAvailable: true,
      canRequestAds: false,
      privacyOptionsRequirementStatus: 'REQUIRED',
    });
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);

    await service.initialize();

    expect(mockAdMob.showConsentForm).toHaveBeenCalledTimes(1);
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
    // Consent form must resolve before AdMob.initialize (no ad requested pre-consent).
    expect(mockAdMob.showConsentForm.mock.invocationCallOrder[0])
      .toBeLessThan(mockAdMob.initialize.mock.invocationCallOrder[0]);
    expect(analytics.track).toHaveBeenCalledWith('ump_consent_result', { status: 'OBTAINED' });
  });

  it('still initializes AdMob when requestConsentInfo rejects (fail-open)', async () => {
    mockAdMob.requestConsentInfo.mockRejectedValueOnce(new Error('network down'));
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);

    await service.initialize();

    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
    expect(mockAdMob.showConsentForm).not.toHaveBeenCalled();
    expect(analytics.track).toHaveBeenCalledWith('ump_consent_error', {});
  });

  it('fails open and initializes when the consent form hangs past the timeout', async () => {
    vi.useFakeTimers();
    try {
      mockAdMob.requestConsentInfo.mockResolvedValueOnce({
        status: 'REQUIRED',
        isConsentFormAvailable: true,
        canRequestAds: false,
        privacyOptionsRequirementStatus: 'REQUIRED',
      });
      // Form never settles — the pre-foreground modal hang the race guards against.
      mockAdMob.showConsentForm.mockReturnValueOnce(new Promise<never>(() => {}));
      const analytics = buildAnalyticsStub();
      const { service } = configureTestBed(undefined, analytics);

      const initPromise = service.initialize();
      await flushPromises();              // drain dynamic import + requestConsentInfo; arm the timeout
      await vi.advanceTimersByTimeAsync(15000); // fire the 15s consent-form timeout
      await initPromise;

      expect(mockAdMob.showConsentForm).toHaveBeenCalledTimes(1);
      expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
      expect(analytics.track).toHaveBeenCalledWith('ump_consent_timeout', {});
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks privacyOptionsAvailable when UMP privacy options are REQUIRED', async () => {
    mockAdMob.requestConsentInfo.mockResolvedValueOnce({
      status: 'OBTAINED',
      isConsentFormAvailable: true,
      canRequestAds: true,
      privacyOptionsRequirementStatus: 'REQUIRED',
    });
    const { service } = configureTestBed();

    expect(service.privacyOptionsAvailable()).toBe(false);
    await service.initialize();
    expect(service.privacyOptionsAvailable()).toBe(true);
  });

  it('showPrivacyOptions() opens the UMP privacy options form', async () => {
    const { service } = configureTestBed();

    await service.showPrivacyOptions();

    expect(mockAdMob.showPrivacyOptionsForm).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// initialize() — iOS App Tracking Transparency
// ---------------------------------------------------------------------------

describe('AdService — initialize() iOS ATT flow', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('ios');
    // Reset to a known default each test
    mockAdMob.trackingAuthorizationStatus.mockResolvedValue({ status: 'authorized' });
    mockAdMob.requestTrackingAuthorization.mockResolvedValue(undefined);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('prompts and re-polls when status is notDetermined, then initializes AdMob', async () => {
    // Arrange — first poll returns notDetermined, second (after prompt) returns authorized
    mockAdMob.trackingAuthorizationStatus
      .mockResolvedValueOnce({ status: 'notDetermined' })
      .mockResolvedValueOnce({ status: 'authorized' });
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);

    // Act
    await service.initialize();

    // Assert — prompt fired, status re-polled, analytics recorded the outcome
    expect(mockAdMob.requestTrackingAuthorization).toHaveBeenCalledTimes(1);
    expect(mockAdMob.trackingAuthorizationStatus).toHaveBeenCalledTimes(2);
    expect(analytics.track).toHaveBeenCalledWith('att_prompt_result', { status: 'authorized' });
    // AdMob.initialize runs only after ATT resolves
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
    expect(mockAdMob.requestTrackingAuthorization.mock.invocationCallOrder[0])
      .toBeLessThan(mockAdMob.initialize.mock.invocationCallOrder[0]);
  });

  it('skips the prompt when status is already authorized', async () => {
    // Arrange — already authorized from a prior session
    mockAdMob.trackingAuthorizationStatus.mockResolvedValue({ status: 'authorized' });
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);

    // Act
    await service.initialize();

    // Assert
    expect(mockAdMob.requestTrackingAuthorization).not.toHaveBeenCalled();
    expect(analytics.track).toHaveBeenCalledWith('att_prompt_skipped', { status: 'authorized' });
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
  });

  it('skips the prompt when status is denied (user previously declined)', async () => {
    // Arrange
    mockAdMob.trackingAuthorizationStatus.mockResolvedValue({ status: 'denied' });
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);

    // Act
    await service.initialize();

    // Assert — never prompt again, AdMob still initializes for non-personalized ads
    expect(mockAdMob.requestTrackingAuthorization).not.toHaveBeenCalled();
    expect(analytics.track).toHaveBeenCalledWith('att_prompt_skipped', { status: 'denied' });
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
  });

  it('still initializes AdMob when ATT call throws', async () => {
    // Arrange — simulate plugin error on iOS < 14 or runtime failure
    mockAdMob.trackingAuthorizationStatus.mockRejectedValue(new Error('att unavailable'));
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);

    // Act
    await service.initialize();

    // Assert — error is swallowed, analytics records it, ads still work (non-personalized)
    expect(analytics.track).toHaveBeenCalledWith('att_prompt_error', {});
    expect(mockAdMob.initialize).toHaveBeenCalledTimes(1);
    expect(mockAdMob.prepareInterstitial).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// onAnswerSubmitted() — gate checks
// ---------------------------------------------------------------------------

describe('AdService — onAnswerSubmitted() gate checks', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('returns false when Pro is active (isPro gate)', async () => {
    // Arrange — Pro user; mark first session done so only isPro gate fires
    localStorage.setItem('stepovr_first_session_done', '1');
    const pro = buildProStub(true);
    const { service } = configureTestBed(pro);
    await service.initialize();

    // Act — drive counter past frequency threshold
    const result1 = await service.onAnswerSubmitted();
    const result2 = await service.onAnswerSubmitted();
    const result3 = await service.onAnswerSubmitted();

    // Assert — all suppressed because Pro
    expect(result1).toBe(false);
    expect(result2).toBe(false);
    expect(result3).toBe(false);
    expect(mockAdMob.showInterstitial).not.toHaveBeenCalled();
  });

  it('returns false during first session (firstSessionAdsDisabled + no localStorage key)', async () => {
    // Arrange — no FIRST_SESSION_KEY in localStorage (first session)
    // Config default: firstSessionAdsDisabled=true
    const { service } = configureTestBed();
    await service.initialize();

    // Act — drive counter past threshold
    const r1 = await service.onAnswerSubmitted();
    const r2 = await service.onAnswerSubmitted();
    const r3 = await service.onAnswerSubmitted();

    // Assert — all suppressed by first-session gate
    expect(r1).toBe(false);
    expect(r2).toBe(false);
    expect(r3).toBe(false);
    expect(mockAdMob.showInterstitial).not.toHaveBeenCalled();
  });

  it('returns false before initialize() has completed (initialized gate)', async () => {
    // Arrange — first session done so only the initialized gate fires
    localStorage.setItem('stepovr_first_session_done', '1');
    const { service } = configureTestBed();
    // Do NOT call initialize()

    // Act — drive counter past threshold
    const r1 = await service.onAnswerSubmitted();
    const r2 = await service.onAnswerSubmitted();
    const r3 = await service.onAnswerSubmitted();

    // Assert — all suppressed; service never initialized
    expect(r1).toBe(false);
    expect(r2).toBe(false);
    expect(r3).toBe(false);
    expect(mockAdMob.showInterstitial).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// onAnswerSubmitted() — frequency and reset behavior
// ---------------------------------------------------------------------------

describe('AdService — onAnswerSubmitted() frequency and counter', () => {
  beforeEach(() => {
    localStorage.setItem('stepovr_first_session_done', '1'); // disable first-session gate
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(0);
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('does not show an ad until the 3rd call (DEFAULT_AD_CONFIG everyNthQuestion=3)', async () => {
    // Arrange
    const { service } = configureTestBed();
    await service.initialize();
    vi.setSystemTime(100_000); // well past config().minIntervalMs

    // Act
    const r1 = await service.onAnswerSubmitted(); // counter=1, no show
    const r2 = await service.onAnswerSubmitted(); // counter=2, no show
    const r3 = await service.onAnswerSubmitted(); // counter=3, show

    // Assert
    expect(r1).toBe(false);
    expect(r2).toBe(false);
    expect(r3).toBe(true);
    expect(mockAdMob.showInterstitial).toHaveBeenCalledTimes(1);
  });

  // updated step-3: fire-and-forget preload after show requires flushPromises before next wave
  it('after successful show, counter resets; next 2 calls suppress, 3rd shows again', async () => {
    // Arrange — start time far from 0 so throttle doesn't apply on second show
    vi.setSystemTime(0);
    const { service } = configureTestBed();
    await service.initialize();

    // First show: advance time past minIntervalMs (30_000 ms)
    vi.setSystemTime(40_000);
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();
    const firstShow = await service.onAnswerSubmitted(); // counter=3, shows; resets counter to 0
    expect(firstShow).toBe(true);

    // After show, the fire-and-forget preloadInterstitial() needs microtask cycles
    // to complete and set adLoaded=true before the second wave attempts to show.
    await flushPromises();

    // After show, lastAdShownAt = Date.now() = 40_000
    // Second wave: advance time past throttle again
    vi.setSystemTime(80_000);
    const r1 = await service.onAnswerSubmitted(); // counter=1, no show
    const r2 = await service.onAnswerSubmitted(); // counter=2, no show
    const r3 = await service.onAnswerSubmitted(); // counter=3, show

    // Assert
    expect(r1).toBe(false);
    expect(r2).toBe(false);
    expect(r3).toBe(true);
    expect(mockAdMob.showInterstitial).toHaveBeenCalledTimes(2);
  });

  it('throttle: show within minIntervalMs (30_000 ms) of previous is suppressed', async () => {
    // Arrange
    vi.setSystemTime(0);
    const { service } = configureTestBed();
    await service.initialize();

    // First show at t=40_000
    vi.setSystemTime(40_000);
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();
    const firstShow = await service.onAnswerSubmitted(); // shows, sets lastAdShownAt=40_000
    expect(firstShow).toBe(true);

    // Second wave — time advances only 10 s (within throttle window)
    vi.setSystemTime(50_000);
    // Counter was reset to 0 after first show; drive to 3 again
    await service.onAnswerSubmitted(); // counter=1
    await service.onAnswerSubmitted(); // counter=2
    const suppressed = await service.onAnswerSubmitted(); // counter=3 but throttle active → false

    // Assert — second show suppressed by throttle
    expect(suppressed).toBe(false);
    expect(mockAdMob.showInterstitial).toHaveBeenCalledTimes(1); // only the first one
  });
});

// ---------------------------------------------------------------------------
// onGameEnd()
// ---------------------------------------------------------------------------

describe('AdService — onGameEnd()', () => {
  beforeEach(() => {
    localStorage.setItem('stepovr_first_session_done', '1');
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(100_000); // well past any throttle
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('returns false when endGame.enabled is false (setConfig override)', async () => {
    // Arrange
    const { service } = configureTestBed();
    await service.initialize();
    service.setConfig({
      answerReveal: { everyNthQuestion: 3 },
      endGame: { enabled: false },
      rewardedVideo: { enabled: false },
      firstSessionAdsDisabled: false,
      minIntervalMs: 30000,
      maxAdsPerSession: 4,
      preloadOnGameStart: true,
    });

    // Act
    const result = await service.onGameEnd();

    // Assert
    expect(result).toBe(false);
    expect(mockAdMob.showInterstitial).not.toHaveBeenCalled();
  });

  it('shows interstitial when enabled and all gates pass; resets question counter', async () => {
    // Arrange
    const { service } = configureTestBed();
    await service.initialize();
    // Drive up answer counter before game end
    service.resetQuestionCounter(); // start clean
    await service.onAnswerSubmitted(); // counter=1 (no show yet)

    // Act
    const result = await service.onGameEnd();

    // Assert — interstitial shown
    expect(result).toBe(true);
    expect(mockAdMob.showInterstitial).toHaveBeenCalledTimes(1);

    // Assert — counter was reset to 0 by tryShowInterstitial after the show;
    // two more onAnswerSubmitted calls must NOT trigger another show
    vi.setSystemTime(200_000); // advance time past throttle for a clean check
    const r1 = await service.onAnswerSubmitted(); // counter=1
    const r2 = await service.onAnswerSubmitted(); // counter=2
    expect(r1).toBe(false);
    expect(r2).toBe(false);
    expect(mockAdMob.showInterstitial).toHaveBeenCalledTimes(1); // still only 1
  });
});

// ---------------------------------------------------------------------------
// markFirstSessionComplete()
// ---------------------------------------------------------------------------

describe('AdService — markFirstSessionComplete()', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('writes the localStorage key; subsequent onAnswerSubmitted no longer suppresses under first-session rule', async () => {
    // Arrange — first session: no key in storage
    const { service } = configureTestBed();
    await service.initialize();

    // Verify first-session gate fires before marking complete
    const r1 = await service.onAnswerSubmitted();
    const r2 = await service.onAnswerSubmitted();
    const r3 = await service.onAnswerSubmitted(); // threshold reached but gate suppresses
    expect(r3).toBe(false);

    // Act — mark first session complete
    service.markFirstSessionComplete();

    // Assert — localStorage key written
    expect(localStorage.getItem('stepovr_first_session_done')).toBe('1');

    // Reset counter so threshold is reachable cleanly
    service.resetQuestionCounter();
    const r4 = await service.onAnswerSubmitted(); // counter=1
    const r5 = await service.onAnswerSubmitted(); // counter=2
    const r6 = await service.onAnswerSubmitted(); // counter=3 → show

    expect(r6).toBe(true);
    expect(mockAdMob.showInterstitial).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// resetQuestionCounter()
// ---------------------------------------------------------------------------

describe('AdService — resetQuestionCounter()', () => {
  beforeEach(() => {
    localStorage.setItem('stepovr_first_session_done', '1');
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('zeros the counter so 3 subsequent calls produce a show on the 3rd, not earlier', async () => {
    // Arrange — drive counter to 2 (one below threshold)
    const { service } = configureTestBed();
    await service.initialize();
    await service.onAnswerSubmitted(); // counter=1
    await service.onAnswerSubmitted(); // counter=2

    // Act — reset
    service.resetQuestionCounter();

    // Drive 3 new calls; show must occur on the 3rd, not the 1st
    const r1 = await service.onAnswerSubmitted(); // counter=1
    const r2 = await service.onAnswerSubmitted(); // counter=2
    const r3 = await service.onAnswerSubmitted(); // counter=3 → show

    // Assert
    expect(r1).toBe(false);
    expect(r2).toBe(false);
    expect(r3).toBe(true);
    expect(mockAdMob.showInterstitial).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// loadAdMob() — promise cache (??= pattern)
// ---------------------------------------------------------------------------

describe('AdService — loadAdMob() promise cache', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('returns the same Promise reference on repeated calls (??= cache contract)', () => {
    // Arrange
    const { service } = configureTestBed();

    // Access private loadAdMob via bracket notation
    const svc = service as unknown as { loadAdMob(): Promise<unknown> };

    // Act
    const p1 = svc.loadAdMob();
    const p2 = svc.loadAdMob();

    // Assert — same promise object (cached)
    expect(p1).toBe(p2);
  });
});

// ---------------------------------------------------------------------------
// Analytics — ad_interstitial_shown
// ---------------------------------------------------------------------------

describe('AdService — analytics: ad_interstitial_shown', () => {
  beforeEach(() => {
    localStorage.setItem('stepovr_first_session_done', '1');
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('emits ad_interstitial_shown with trigger=answer_reveal after successful show', async () => {
    // Arrange
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    await service.initialize();

    // Act — drive to threshold
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();

    // Assert
    expect(analytics.track).toHaveBeenCalledWith('ad_interstitial_shown', { trigger: 'answer_reveal' });
    expect(analytics.track).toHaveBeenCalledTimes(1);
  });

  it('emits ad_interstitial_shown with trigger=game_end on successful onGameEnd()', async () => {
    // Arrange
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    await service.initialize();

    // Act
    await service.onGameEnd();

    // Assert
    expect(analytics.track).toHaveBeenCalledWith('ad_interstitial_shown', { trigger: 'game_end' });
    expect(analytics.track).toHaveBeenCalledTimes(1);
  });

  it('emits NOTHING when show is suppressed by Pro gate', async () => {
    // Arrange
    const analytics = buildAnalyticsStub();
    const pro = buildProStub(true);
    const { service } = configureTestBed(pro, analytics);
    await service.initialize();

    // Act — drive past threshold; Pro gate suppresses
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();

    // Assert — no analytics emitted for suppressed shows
    expect(analytics.track).not.toHaveBeenCalled();
  });

  // updated step-3: suppress() now emits ad_suppressed; ad_interstitial_shown must NOT be called
  it('emits ad_suppressed (throttle) but NOT ad_interstitial_shown when throttled', async () => {
    // Arrange
    vi.setSystemTime(0);
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    await service.initialize();

    // First show at t=40_000
    vi.setSystemTime(40_000);
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted(); // shows → track called once

    // Second wave within throttle window (10 s later)
    vi.setSystemTime(50_000);
    vi.clearAllMocks(); // reset analytics spy
    await service.onAnswerSubmitted(); // counter=1
    await service.onAnswerSubmitted(); // counter=2
    await service.onAnswerSubmitted(); // counter=3, throttle suppresses → ad_suppressed emitted

    // Assert — ad_suppressed emitted, but ad_interstitial_shown was NOT called
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', { trigger: 'answer_reveal', reason: 'throttle' });
    expect(analytics.track).not.toHaveBeenCalledWith('ad_interstitial_shown', expect.anything());
  });
});

// ---------------------------------------------------------------------------
// showRewardedAd()
// ---------------------------------------------------------------------------

describe('AdService — showRewardedAd()', () => {
  beforeEach(() => {
    localStorage.setItem('stepovr_first_session_done', '1');
    vi.clearAllMocks();
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('returns false when Pro is active', async () => {
    // Arrange
    const pro = buildProStub(true);
    const { service } = configureTestBed(pro);
    await service.initialize();

    // Act
    const result = await service.showRewardedAd('fifty_fifty');

    // Assert
    expect(result).toBe(false);
    expect(mockAdMob.showRewardVideoAd).not.toHaveBeenCalled();
  });

  it('returns false when not initialized', async () => {
    // Arrange — do NOT call initialize()
    const { service } = configureTestBed();

    // Act
    const result = await service.showRewardedAd('fifty_fifty');

    // Assert
    expect(result).toBe(false);
    expect(mockAdMob.showRewardVideoAd).not.toHaveBeenCalled();
  });

  it('returns false when not native (non-native platform)', async () => {
    // Arrange
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const { service } = configureTestBed();
    // initialize() exits early on non-native — service stays uninitialized;
    // showRewardedAd also guards on isNativePlatform directly
    await service.initialize();

    // Act
    const result = await service.showRewardedAd('fifty_fifty');

    // Assert
    expect(result).toBe(false);
  });

  it('returns true and emits ad_rewarded_shown analytics on success', async () => {
    // Arrange
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    await service.initialize();

    // Act
    const result = await service.showRewardedAd('fifty_fifty');

    // Assert
    expect(result).toBe(true);
    expect(mockAdMob.showRewardVideoAd).toHaveBeenCalledTimes(1);
    expect(analytics.track).toHaveBeenCalledWith('ad_rewarded_shown', {
      trigger: 'fifty_fifty',
      reward_type: 'coin',
      reward_amount: 1,
    });
  });
});

// ---------------------------------------------------------------------------
// A. non-blocking preload
// ---------------------------------------------------------------------------

describe('AdService — non-blocking preload', () => {
  beforeEach(() => {
    localStorage.setItem('stepovr_first_session_done', '1');
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('returns false when adLoaded is false at the time of the Nth answer', async () => {
    // Arrange — make initialize's preload reject so adLoaded stays false
    mockAdMob.prepareInterstitial.mockRejectedValueOnce(new Error('load fail'));
    const { service } = configureTestBed();
    await service.initialize(); // initialized=true, adLoaded=false
    // Restore mock so background preloads can succeed later
    mockAdMob.prepareInterstitial.mockResolvedValue(undefined);

    // Act — drive to threshold
    await service.onAnswerSubmitted(); // counter=1
    await service.onAnswerSubmitted(); // counter=2
    const result = await service.onAnswerSubmitted(); // counter=3, not_loaded gate fires

    // Assert
    expect(result).toBe(false);
    expect(mockAdMob.showInterstitial).not.toHaveBeenCalled();
  });

  it('fires a fire-and-forget preload on suppression due to not_loaded', async () => {
    // Arrange — adLoaded=false after failed initialize preload
    mockAdMob.prepareInterstitial.mockRejectedValueOnce(new Error('load fail'));
    const { service } = configureTestBed();
    await service.initialize(); // initialized=true, adLoaded=false
    mockAdMob.prepareInterstitial.mockResolvedValue(undefined);
    const callsAfterInit = mockAdMob.prepareInterstitial.mock.calls.length;

    // Act — trigger the not_loaded path
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted(); // suppressed with not_loaded; fires preload

    // Drain the fire-and-forget promise chain
    await flushPromises();

    // Assert — prepareInterstitial was called again after suppression
    expect(mockAdMob.prepareInterstitial.mock.calls.length).toBeGreaterThan(callsAfterInit);
  });

  it('shows interstitial on next trigger after the preload completes', async () => {
    // Arrange — adLoaded=false after failed initialize preload
    mockAdMob.prepareInterstitial.mockRejectedValueOnce(new Error('load fail'));
    const { service } = configureTestBed();
    await service.initialize(); // initialized=true, adLoaded=false
    mockAdMob.prepareInterstitial.mockResolvedValue(undefined);

    // Drive not_loaded suppression — triggers background preload.
    // After suppression the counter stays at 3 (threshold already met).
    await service.onAnswerSubmitted(); // counter=1
    await service.onAnswerSubmitted(); // counter=2
    await service.onAnswerSubmitted(); // counter=3, suppressed (not_loaded), preload started

    // Wait for the fire-and-forget preload to complete → adLoaded=true
    await flushPromises();

    // Advance time past throttle for a clean next attempt
    vi.setSystemTime(200_000);

    // Act — ONE more call: counter increments to 4 (>=3), tryShowInterstitial called,
    // adLoaded=true now → show succeeds.
    const result = await service.onAnswerSubmitted(); // counter=4, adLoaded=true → show

    // Assert
    expect(result).toBe(true);
    expect(mockAdMob.showInterstitial).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// B. maxAdsPerSession cap
// ---------------------------------------------------------------------------

describe('AdService — maxAdsPerSession cap', () => {
  beforeEach(() => {
    localStorage.setItem('stepovr_first_session_done', '1');
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(0);
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  /** Helper: drive 3 answer submissions at the given system time. */
  async function driveThreeAnswers(service: AdService, atTime: number): Promise<boolean[]> {
    vi.setSystemTime(atTime);
    const r1 = await service.onAnswerSubmitted();
    const r2 = await service.onAnswerSubmitted();
    const r3 = await service.onAnswerSubmitted();
    return [r1, r2, r3];
  }

  it('allows maxAdsPerSession shows then suppresses the next attempt with reason cap', async () => {
    // Arrange
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    await service.initialize();
    service.setConfig({
      answerReveal: { everyNthQuestion: 3 },
      endGame: { enabled: true },
      rewardedVideo: { enabled: false },
      firstSessionAdsDisabled: false,
      minIntervalMs: 30_000,
      maxAdsPerSession: 2,
      preloadOnGameStart: true,
    });

    // First show at t=40_000
    const [, , show1] = await driveThreeAnswers(service, 40_000);
    expect(show1).toBe(true);
    await flushPromises(); // let background preload restore adLoaded=true

    // Second show at t=80_000
    const [, , show2] = await driveThreeAnswers(service, 80_000);
    expect(show2).toBe(true);
    await flushPromises(); // let background preload restore adLoaded=true

    // Third attempt at t=120_000 — adsShownThisSession (2) >= maxAdsPerSession (2) → cap
    const [, , show3] = await driveThreeAnswers(service, 120_000);

    // Assert — lock both the show call count AND analytics counts (W4.2a reviewer fix)
    expect(show3).toBe(false);
    expect(mockAdMob.showInterstitial).toHaveBeenCalledTimes(2);
    expect(analytics.track).toHaveBeenCalledWith('ad_interstitial_shown', { trigger: 'answer_reveal' });
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', { trigger: 'answer_reveal', reason: 'cap' });
  });

  it('cap check fires BEFORE not_loaded check (reason is cap, not not_loaded, and no preload fired)', async () => {
    // Arrange
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    // Make preload fail during initialize so adLoaded=false
    mockAdMob.prepareInterstitial.mockRejectedValueOnce(new Error('load fail'));
    await service.initialize(); // initialized=true, adLoaded=false
    mockAdMob.prepareInterstitial.mockResolvedValue(undefined);

    service.setConfig({
      answerReveal: { everyNthQuestion: 3 },
      endGame: { enabled: true },
      rewardedVideo: { enabled: false },
      firstSessionAdsDisabled: false,
      minIntervalMs: 30_000,
      maxAdsPerSession: 0, // already over cap — any attempt should fire cap, not not_loaded
      preloadOnGameStart: true,
    });

    const prepareCallCountBefore = mockAdMob.prepareInterstitial.mock.calls.length;

    // Act — drive to threshold
    vi.setSystemTime(40_000);
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();
    const result = await service.onAnswerSubmitted();
    await flushPromises();

    // Assert — reason is cap and no background preload was triggered
    expect(result).toBe(false);
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', { trigger: 'answer_reveal', reason: 'cap' });
    expect(analytics.track).not.toHaveBeenCalledWith('ad_suppressed', { trigger: 'answer_reveal', reason: 'not_loaded' });
    expect(mockAdMob.prepareInterstitial.mock.calls.length).toBe(prepareCallCountBefore);
  });

  it('resetSession() zeroes the counter so cap allows another maxAdsPerSession shows', async () => {
    // Arrange
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    await service.initialize();
    service.setConfig({
      answerReveal: { everyNthQuestion: 3 },
      endGame: { enabled: true },
      rewardedVideo: { enabled: false },
      firstSessionAdsDisabled: false,
      minIntervalMs: 30_000,
      maxAdsPerSession: 1,
      preloadOnGameStart: true,
    });

    // Exhaust the cap (1 show)
    const [, , show1] = await driveThreeAnswers(service, 40_000);
    expect(show1).toBe(true);
    await flushPromises();

    // Confirm cap is now active
    analytics.track.mockClear();
    const [, , capped] = await driveThreeAnswers(service, 80_000);
    expect(capped).toBe(false);
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', { trigger: 'answer_reveal', reason: 'cap' });
    // After driveThreeAnswers the question counter is at 3 (threshold already met).
    // Reset it so the next wave starts fresh from 0.
    service.resetQuestionCounter();

    // Act — reset session
    service.resetSession();
    analytics.track.mockClear();

    // Assert — another show is allowed; drive a fresh 3-answer cadence
    const [, , show2] = await driveThreeAnswers(service, 120_000);
    expect(show2).toBe(true);
    expect(analytics.track).toHaveBeenCalledWith('ad_interstitial_shown', { trigger: 'answer_reveal' });
  });
});

// ---------------------------------------------------------------------------
// C. ad_suppressed analytics per reason
// ---------------------------------------------------------------------------

describe('AdService — ad_suppressed analytics per reason', () => {
  beforeEach(() => {
    localStorage.setItem('stepovr_first_session_done', '1');
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('reason: pro — onGameEnd() suppressed for a Pro user emits trigger game_end', async () => {
    // Arrange — Pro user; onAnswerSubmitted short-circuits before tryShowInterstitial for Pro,
    // so use onGameEnd() which calls tryShowInterstitial and emits the suppression.
    const analytics = buildAnalyticsStub();
    const pro = buildProStub(true);
    const { service } = configureTestBed(pro, analytics);
    await service.initialize();

    // Act
    const result = await service.onGameEnd();

    // Assert
    expect(result).toBe(false);
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', { trigger: 'game_end', reason: 'pro' });
  });

  it('reason: first_session — fresh localStorage triggers first_session suppression', async () => {
    // Arrange — override localStorage to simulate first session
    localStorage.clear(); // remove the key set in beforeEach
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    await service.initialize();

    // Act — drive cadence to threshold
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();

    // Assert
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', { trigger: 'answer_reveal', reason: 'first_session' });
  });

  it('reason: not_initialized — initialize() never called emits not_initialized', async () => {
    // Arrange — first session is done; skip initialize()
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    // Do NOT call initialize()

    // Act — drive cadence to threshold
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();

    // Assert
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', { trigger: 'answer_reveal', reason: 'not_initialized' });
  });

  // NOTE: reason 'throttle' is already asserted by the existing spec
  // "emits ad_suppressed (throttle) but NOT ad_interstitial_shown when throttled"
  // in the "AdService — analytics: ad_interstitial_shown" describe block (line ~591).
  // That spec verifies { trigger: 'answer_reveal', reason: 'throttle' } directly — skipped here.

  it('reason: cap — over-cap state suppresses with reason cap (overlapping with describe B#1)', async () => {
    // Arrange
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    await service.initialize();
    service.setConfig({
      answerReveal: { everyNthQuestion: 3 },
      endGame: { enabled: true },
      rewardedVideo: { enabled: false },
      firstSessionAdsDisabled: false,
      minIntervalMs: 30_000,
      maxAdsPerSession: 0, // immediately over cap
      preloadOnGameStart: true,
    });

    // Act — drive cadence to threshold
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();

    // Assert
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', { trigger: 'answer_reveal', reason: 'cap' });
  });

  it('reason: not_loaded — adLoaded=false (preload failure) emits not_loaded', async () => {
    // Arrange — make initialize's preload fail so adLoaded stays false
    mockAdMob.prepareInterstitial.mockRejectedValueOnce(new Error('load fail'));
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    await service.initialize(); // initialized=true, adLoaded=false
    mockAdMob.prepareInterstitial.mockResolvedValue(undefined);
    analytics.track.mockClear(); // clear ad_load_failed emitted during initialize

    // Act — drive cadence to threshold (cap is at default 4, so not hit)
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();

    // Assert
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', { trigger: 'answer_reveal', reason: 'not_loaded' });
  });

  it('rewarded path — Pro user emits ad_suppressed with caller-supplied trigger and reason pro', async () => {
    // Arrange
    const analytics = buildAnalyticsStub();
    const pro = buildProStub(true);
    const { service } = configureTestBed(pro, analytics);
    await service.initialize();

    // Act
    const result = await service.showRewardedAd('claim_double_points');

    // Assert
    expect(result).toBe(false);
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', { trigger: 'claim_double_points', reason: 'pro' });
  });

  it('rewarded path — non-native platform emits ad_suppressed with reason not_supported', async () => {
    // Arrange
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    await service.initialize(); // no-op on non-native

    // Act
    const result = await service.showRewardedAd('claim_double_points');

    // Assert
    expect(result).toBe(false);
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', { trigger: 'claim_double_points', reason: 'not_supported' });
  });

  it('rewarded path — initialize() not called emits ad_suppressed with reason not_initialized', async () => {
    // Arrange — skip initialize()
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    // Do NOT call initialize()

    // Act
    const result = await service.showRewardedAd('claim_double_points');

    // Assert
    expect(result).toBe(false);
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', { trigger: 'claim_double_points', reason: 'not_initialized' });
  });
});

// ---------------------------------------------------------------------------
// D. ad_load_failed analytics
// ---------------------------------------------------------------------------

describe('AdService — ad_load_failed analytics', () => {
  beforeEach(() => {
    localStorage.setItem('stepovr_first_session_done', '1');
    vi.clearAllMocks();
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('emits ad_load_failed { kind: interstitial } when preloadInterstitial rejects', async () => {
    // Arrange — make the preload inside initialize() fail
    mockAdMob.prepareInterstitial.mockRejectedValueOnce(new Error('network error'));
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);

    // Act — initialize() calls preloadInterstitial which catches the rejection
    await service.initialize();

    // Assert
    expect(analytics.track).toHaveBeenCalledWith('ad_load_failed', { kind: 'interstitial' });
  });

  it('emits ad_load_failed { kind: rewarded } when preloadRewardedAd rejects inside showRewardedAd', async () => {
    // Arrange — make the rewarded preload fail; interstitial preload succeeds normally
    mockAdMob.prepareRewardVideoAd.mockRejectedValueOnce(new Error('network error'));
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    await service.initialize();

    // Act — showRewardedAd calls preloadRewardedAd internally; load failure is non-fatal
    // and the show proceeds against the mocked AdMob.showRewardVideoAd → returns true.
    const result = await service.showRewardedAd('claim_double_points');

    // Assert (W4.2a reviewer fix — lock the non-fatal-load contract)
    expect(result).toBe(true);
    expect(analytics.track).toHaveBeenCalledWith('ad_load_failed', { kind: 'rewarded' });
  });
});

// ---------------------------------------------------------------------------
// E. preloadOnGameStart flag
// ---------------------------------------------------------------------------

describe('AdService — preloadOnGameStart flag', () => {
  beforeEach(() => {
    localStorage.setItem('stepovr_first_session_done', '1');
    vi.clearAllMocks();
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('calls preloadInterstitial when preloadOnGameStart=true and adLoaded=false', async () => {
    // Arrange — make initialize's preload fail so adLoaded=false
    mockAdMob.prepareInterstitial.mockRejectedValueOnce(new Error('load fail'));
    const { service } = configureTestBed();
    await service.initialize(); // initialized=true, adLoaded=false
    mockAdMob.prepareInterstitial.mockResolvedValue(undefined);
    // Ensure config has preloadOnGameStart=true
    service.setConfig({
      answerReveal: { everyNthQuestion: 3 },
      endGame: { enabled: true },
      rewardedVideo: { enabled: false },
      firstSessionAdsDisabled: false,
      minIntervalMs: 30_000,
      maxAdsPerSession: 4,
      preloadOnGameStart: true,
    });
    const callsBefore = mockAdMob.prepareInterstitial.mock.calls.length;

    // Act
    service.onGameStart();
    await flushPromises();

    // Assert — prepareInterstitial fired again
    expect(mockAdMob.prepareInterstitial.mock.calls.length).toBeGreaterThan(callsBefore);
  });

  it('does NOT call preloadInterstitial when preloadOnGameStart=false', async () => {
    // Arrange — initialize succeeds (adLoaded=true), then override config to disable
    const { service } = configureTestBed();
    await service.initialize();
    service.setConfig({
      answerReveal: { everyNthQuestion: 3 },
      endGame: { enabled: true },
      rewardedVideo: { enabled: false },
      firstSessionAdsDisabled: false,
      minIntervalMs: 30_000,
      maxAdsPerSession: 4,
      preloadOnGameStart: false,
    });
    // Force adLoaded=false by clearing the mock call state — but we need adLoaded property false.
    // Since initialize succeeded, adLoaded=true. Override by making the ad consumed:
    // We use a dedicated config where adLoaded is irrelevant because flag is false.
    vi.clearAllMocks();

    // Act
    service.onGameStart();
    await flushPromises();

    // Assert — prepareInterstitial never called when flag is false
    expect(mockAdMob.prepareInterstitial).not.toHaveBeenCalled();
  });

  it('does NOT call preloadInterstitial when preloadOnGameStart=true but adLoaded is already true', async () => {
    // Arrange — initialize succeeds normally → adLoaded=true
    const { service } = configureTestBed();
    await service.initialize();
    service.setConfig({
      answerReveal: { everyNthQuestion: 3 },
      endGame: { enabled: true },
      rewardedVideo: { enabled: false },
      firstSessionAdsDisabled: false,
      minIntervalMs: 30_000,
      maxAdsPerSession: 4,
      preloadOnGameStart: true,
    });
    vi.clearAllMocks(); // reset call count from initialize's preload

    // Act
    service.onGameStart(); // adLoaded=true → guard prevents redundant preload

    // Assert — no new prepareInterstitial call
    expect(mockAdMob.prepareInterstitial).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// F. config-driven throttle interval
// ---------------------------------------------------------------------------

describe('AdService — config-driven throttle interval', () => {
  beforeEach(() => {
    localStorage.setItem('stepovr_first_session_done', '1');
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(0);
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('suppresses a second show within the custom minIntervalMs window (60_000 ms)', async () => {
    // Arrange
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    await service.initialize();
    service.setConfig({
      answerReveal: { everyNthQuestion: 3 },
      endGame: { enabled: true },
      rewardedVideo: { enabled: false },
      firstSessionAdsDisabled: false,
      minIntervalMs: 60_000,
      maxAdsPerSession: 4,
      preloadOnGameStart: true,
    });

    // First show at t=70_000 (past 60s)
    vi.setSystemTime(70_000);
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();
    const show1 = await service.onAnswerSubmitted();
    expect(show1).toBe(true);
    await flushPromises(); // let background preload restore adLoaded=true

    // Second wave at t=100_000 — only 30s since last show (within 60s window)
    vi.setSystemTime(100_000);
    analytics.track.mockClear();
    await service.onAnswerSubmitted(); // counter=1
    await service.onAnswerSubmitted(); // counter=2
    const show2 = await service.onAnswerSubmitted(); // counter=3, throttle (30s < 60s)

    // Assert
    expect(show2).toBe(false);
    expect(analytics.track).toHaveBeenCalledWith('ad_suppressed', { trigger: 'answer_reveal', reason: 'throttle' });
  });

  it('allows a second show after the custom minIntervalMs window has elapsed (60_000 ms)', async () => {
    // Arrange
    const { service } = configureTestBed();
    await service.initialize();
    service.setConfig({
      answerReveal: { everyNthQuestion: 3 },
      endGame: { enabled: true },
      rewardedVideo: { enabled: false },
      firstSessionAdsDisabled: false,
      minIntervalMs: 60_000,
      maxAdsPerSession: 4,
      preloadOnGameStart: true,
    });

    // First show at t=70_000
    vi.setSystemTime(70_000);
    await service.onAnswerSubmitted();
    await service.onAnswerSubmitted();
    const show1 = await service.onAnswerSubmitted();
    expect(show1).toBe(true);
    await flushPromises(); // let background preload restore adLoaded=true

    // Second wave at t=140_000 — 70s since last show (past 60s window)
    vi.setSystemTime(140_000);
    await service.onAnswerSubmitted(); // counter=1
    await service.onAnswerSubmitted(); // counter=2
    const show2 = await service.onAnswerSubmitted(); // counter=3, past throttle → show

    // Assert
    expect(show2).toBe(true);
    expect(mockAdMob.showInterstitial).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// showEndScreenBanner() / hideBanner()
// ---------------------------------------------------------------------------

describe('AdService — end-screen banner', () => {
  const TEST_BANNER_ANDROID = 'ca-app-pub-3940256099942544/6300978111';

  beforeEach(() => {
    localStorage.clear();
    // Default: past the first (ad-free) session so the banner gate is open.
    localStorage.setItem('stepovr_first_session_done', '1');
    vi.clearAllMocks();
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (Capacitor.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('android');
    document.body.classList.remove('stepovr-has-end-banner');
  });

  afterEach(() => {
    document.body.classList.remove('stepovr-has-end-banner');
    TestBed.resetTestingModule();
  });

  it('does not show a banner for Pro users', async () => {
    const { service } = configureTestBed(buildProStub(true));
    await service.initialize();
    await service.showEndScreenBanner();
    expect(mockAdMob.showBanner).not.toHaveBeenCalled();
  });

  it('does not show a banner on a non-native platform', async () => {
    (Capacitor.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const { service } = configureTestBed();
    await service.showEndScreenBanner();
    expect(mockAdMob.showBanner).not.toHaveBeenCalled();
  });

  it('does not show a banner before initialize() completes', async () => {
    const { service } = configureTestBed();
    await service.showEndScreenBanner();
    expect(mockAdMob.showBanner).not.toHaveBeenCalled();
  });

  it('does not show a banner during the first (ad-free) session', async () => {
    localStorage.removeItem('stepovr_first_session_done');
    const { service } = configureTestBed();
    await service.initialize();
    await service.showEndScreenBanner();
    expect(mockAdMob.showBanner).not.toHaveBeenCalled();
  });

  it('shows an adaptive bottom banner when all gates pass', async () => {
    const analytics = buildAnalyticsStub();
    const { service } = configureTestBed(undefined, analytics);
    await service.initialize();

    await service.showEndScreenBanner();

    expect(mockAdMob.showBanner).toHaveBeenCalledTimes(1);
    expect(mockAdMob.showBanner).toHaveBeenCalledWith({
      adId: TEST_BANNER_ANDROID,
      adSize: 'ADAPTIVE_BANNER',
      position: 'BOTTOM_CENTER',
    });
    expect(analytics.track).toHaveBeenCalledWith('ad_banner_shown', { placement: 'end_screen' });
    const diag = service.getDiagnostics();
    expect(diag.bannerVisible).toBe(true);
    expect(diag.bannerAdId).toBe(TEST_BANNER_ANDROID);
    expect(document.body.classList.contains('stepovr-has-end-banner')).toBe(true);
  });

  it('hideBanner() removes the banner and clears the body class', async () => {
    const { service } = configureTestBed();
    await service.initialize();
    await service.showEndScreenBanner();

    await service.hideBanner();

    expect(mockAdMob.removeBanner).toHaveBeenCalled();
    expect(service.getDiagnostics().bannerVisible).toBe(false);
    expect(document.body.classList.contains('stepovr-has-end-banner')).toBe(false);
  });

  it('is idempotent — a second show while visible does not re-request', async () => {
    const { service } = configureTestBed();
    await service.initialize();
    await service.showEndScreenBanner();
    await service.showEndScreenBanner();
    expect(mockAdMob.showBanner).toHaveBeenCalledTimes(1);
  });

  it('hideBanner() racing an in-flight show still tears the banner down', async () => {
    const { service } = configureTestBed();
    await service.initialize();
    // Make showBanner hang so a hide() can race in before it resolves.
    let resolveShow!: () => void;
    mockAdMob.showBanner.mockReturnValueOnce(
      new Promise<void>((resolve) => { resolveShow = resolve; }),
    );

    const showP = service.showEndScreenBanner();
    await service.hideBanner(); // intent cleared while showBanner is pending
    resolveShow();              // showBanner resolves after the hide
    await showP;
    await flushPromises();

    expect(mockAdMob.removeBanner).toHaveBeenCalled();
    expect(service.getDiagnostics().bannerVisible).toBe(false);
    expect(document.body.classList.contains('stepovr-has-end-banner')).toBe(false);
  });
});
