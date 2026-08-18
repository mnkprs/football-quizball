import { Injectable, inject, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import type { RewardAdOptions, AdmobConsentInfo } from '@capacitor-community/admob';
import { ProService } from './pro.service';
import { AnalyticsService } from './analytics.service';
import { environment } from '../../environments/environment';

/**
 * Remote ad config shape (GET /api/config/ads). Interstitial/banner fields are
 * retained for wire compatibility with the backend + older clients, but as of
 * Monetization v2 Phase 6 the ONLY ad format is user-initiated rewarded video —
 * the interstitial/banner fields are ignored.
 */
export interface AdConfig {
  answerReveal: { everyNthQuestion: number };
  endGame: { enabled: boolean };
  rewardedVideo: { enabled: boolean };
  firstSessionAdsDisabled: boolean;
  minIntervalMs: number;
  maxAdsPerSession: number;
  preloadOnGameStart: boolean;
}

/**
 * On-device diagnostics snapshot — surfaced via the hidden settings debug panel
 * so ad problems can be triaged on a TestFlight/Play build with no Mac, Xcode,
 * Web Inspector, or Firebase DebugView access.
 *
 * `boot*` fields capture the outcome of the *startup* initialize() (the one
 * fired from app.ts at cold start, pre-foreground). They are written exactly
 * once and never overwritten by a later manual re-init, so a boot-time ATT hang
 * stays visible (`bootInitOk === null`) even after the panel's re-init succeeds.
 */
export interface AdDiagnostics {
  platform: string;
  native: boolean;
  production: boolean;
  forceTestAds: boolean;
  /** Startup init outcome: true=ok, false=threw, null=never completed (likely hung at ATT). */
  bootInitOk: boolean | null;
  bootAttStatus: string | null;
  bootInitError: string | null;
  /** Live state (may differ from boot* after a manual re-init from the panel). */
  initialized: boolean;
  /** True when a rewarded ad is preloaded (the only format since ads v2). */
  adLoaded: boolean;
  attStatus: string | null;
  /** Latest UMP consent status (NOT_REQUIRED/OBTAINED/REQUIRED/UNKNOWN), or null. */
  consentStatus: string | null;
  /** UMP consent status captured by the startup init (boot snapshot). */
  bootConsentStatus: string | null;
  /** Ad unit of the last rewarded prepare (test or prod), null if never. */
  adUnitId: string | null;
  lastInitError: string | null;
  lastLoadError: string | null;
  isPro: boolean;
}

const DEFAULT_AD_CONFIG: AdConfig = {
  answerReveal: { everyNthQuestion: 3 },
  endGame: { enabled: true },
  rewardedVideo: { enabled: true },
  firstSessionAdsDisabled: true,
  minIntervalMs: 30000,
  maxAdsPerSession: 4,
  preloadOnGameStart: true,
};

// Google-provided test ad unit IDs — used in dev mode and when force-test-ads
// is enabled. These return a test creative on any device unconditionally
// (independent of fill, publish state, app-ads.txt, IDFA, or consent), so they
// verify the integration pipeline rather than real demand.
const TEST_REWARDED_ANDROID = 'ca-app-pub-3940256099942544/5224354917';
const TEST_REWARDED_IOS = 'ca-app-pub-3940256099942544/1712485313';

/** Per-device opt-in (hidden debug panel). Off by default; never set for normal users. */
const FORCE_TEST_ADS_KEY = 'stepovr_force_test_ads';

/**
 * Max wait for the UMP consent form before failing open to ad init. The form is
 * a full-screen modal with the same pre-foreground hang risk as the ATT prompt
 * (initialize() is fired fire-and-forget from app.ts ngOnInit at cold start), so
 * a hang must not block ATT + ad serving. Generous so only a true hang trips it.
 */
const UMP_CONSENT_FORM_TIMEOUT_MS = 15000;

/**
 * Max wait for UMP's requestConsentInfo() network call. It is awaited before
 * the ATT request, so a hang here (offline device, blocked network on a review
 * device) would otherwise starve the ATT prompt entirely — the exact symptom
 * App Review reported ("unable to locate the ATT permission request"). On
 * timeout we skip consent and fall through to ATT + init.
 */
const UMP_CONSENT_INFO_TIMEOUT_MS = 10000;

/**
 * Max wait for the app to reach the foreground/active state before requesting
 * ATT. iOS silently drops requestTrackingAuthorization() when it is called
 * pre-foreground (the cold-start race: initialize() is fired fire-and-forget
 * from app.ts ngOnInit, which can run before applicationDidBecomeActive).
 */
const APP_ACTIVE_WAIT_TIMEOUT_MS = 10000;

/**
 * Small settle delay between "app became active" and presenting the ATT
 * prompt: presenting in the same runloop tick as activation is another known
 * way iOS drops the prompt without error.
 */
const ATT_PROMPT_SETTLE_MS = 250;

/** Why an ad impression was suppressed without showing. */
type SuppressReason = 'not_initialized' | 'not_supported';

/**
 * Rewarded-only AdMob wrapper (Monetization v2 Phase 6).
 *
 * Interstitials and banners are GONE — deleted, not gated (spec §5). Every ad
 * is user-initiated rewarded video, whose reward (Stepover Points) is granted
 * exclusively by the server-verified SSV callback (/api/ads/ssv/points). This
 * service only initializes the SDK (UMP consent + ATT), preloads/shows the
 * rewarded unit, and exposes diagnostics for the hidden debug panel.
 */
@Injectable({ providedIn: 'root' })
export class AdService {
  private pro = inject(ProService);
  private analytics = inject(AnalyticsService);
  private config = signal<AdConfig>(DEFAULT_AD_CONFIG);
  private initialized = false;
  private rewardedAdLoaded = false;

  // Per-device test-ad override (hidden debug panel). Read from localStorage at
  // construction so a tester's toggle survives relaunch and is applied at boot.
  private forceTestAds = signal<boolean>(this.readForceTestAds());

  /**
   * True when the user can change ad-consent choices (UMP "privacy options"
   * available — typically an EEA/UK user who has been through the consent flow).
   * Drives the optional "Manage ad consent" entry in settings. Set after the UMP
   * consent info is fetched during init.
   */
  readonly privacyOptionsAvailable = signal<boolean>(false);

  // Diagnostics — boot snapshot (written once by the startup initialize()) ...
  private bootInitOk: boolean | null = null;
  private bootAttStatus: string | null = null;
  private bootInitError: string | null = null;
  private bootConsentStatus: string | null = null;
  private bootSnapshotTaken = false;
  // ... and live state, updated on every (re)init / preload.
  private attStatus: string | null = null;
  private consentStatus: string | null = null;
  private lastRewardedAdId: string | null = null;
  private lastInitError: string | null = null;
  private lastLoadError: string | null = null;

  // Re-entrancy guards for the debug-panel actions (double-tap protection).
  private reinitInFlight = false;
  private showingTestAd = false;

  // Lazy-loaded AdMob module — kept out of the web initial bundle so the
  // Google Mobile Ads JS shim only ships when actually needed (native).
  // Cache the *promise* (not the resolved module) so concurrent callers
  // share a single dynamic import.
  private adMobModule?: Promise<typeof import('@capacitor-community/admob')>;
  private loadAdMob(): Promise<typeof import('@capacitor-community/admob')> {
    return (this.adMobModule ??= import('@capacitor-community/admob'));
  }

  private readForceTestAds(): boolean {
    try {
      return localStorage.getItem(FORCE_TEST_ADS_KEY) === '1';
    } catch {
      return false;
    }
  }

  /** True when test creatives should be used: dev build, missing prod id, or the debug override. */
  private shouldUseTestAds(hasProdId: boolean): boolean {
    return this.forceTestAds() || !(environment.production && hasProdId);
  }

  /**
   * Initialize AdMob and warm the rewarded unit. Call once at app startup.
   * This is the *boot* init — its outcome is captured immutably into the boot
   * diagnostics snapshot.
   */
  async initialize(): Promise<void> {
    await this.runInit(true);
  }

  /**
   * Shared init implementation.
   * @param captureBoot when true, record the outcome into the boot snapshot
   *   (only ever true for the startup call, so a boot-time ATT hang stays
   *   visible as bootInitOk===null even after a later manual re-init succeeds).
   */
  private async runInit(captureBoot: boolean): Promise<void> {
    if (this.initialized) return;
    if (!Capacitor.isNativePlatform()) {
      console.warn('[ads] skipped initialize — not a native platform');
      if (captureBoot && !this.bootSnapshotTaken) {
        this.bootSnapshotTaken = true;
        this.bootInitOk = false;
        this.bootInitError = 'not a native platform';
      }
      return;
    }

    try {
      const { AdMob, AdmobConsentStatus } = await this.loadAdMob();

      // ── Google UMP consent (GDPR / ePrivacy — EEA + UK) ─────────────────
      // Gather consent BEFORE initializing AdMob or requesting any ad, on both
      // platforms. AdMob's SDK then auto-serves personalized OR non-personalized
      // ads from the stored consent signal — declining simply yields
      // non-personalized ads, so there is no manual personalization branch (D1).
      //
      // showConsentForm() is a full-screen modal with the SAME pre-foreground
      // hang risk documented for the ATT prompt below (initialize() is fired
      // fire-and-forget from app.ts at cold start). A hang here would block ATT
      // *and* ad init, so the form is wrapped in a timeout race that fails open.
      // requestConsentInfo() is a non-modal network call, awaited directly; the
      // whole block is try/caught so any consent failure still falls through to
      // ad init (where AdMob serves non-personalized ads).
      try {
        // Timeout-raced: this runs BEFORE the ATT request, so a hung consent
        // lookup must fail open rather than swallow the ATT prompt (App Review
        // 2.1 — the reviewer could not find the ATT request).
        const info = await this.raceTimeout(
          AdMob.requestConsentInfo(),
          UMP_CONSENT_INFO_TIMEOUT_MS,
        );
        if (info) {
          this.applyConsentInfo(info, captureBoot);
          if (info.isConsentFormAvailable && info.status === AdmobConsentStatus.REQUIRED) {
            const after = await this.raceTimeout(
              AdMob.showConsentForm(),
              UMP_CONSENT_FORM_TIMEOUT_MS,
            );
            if (after) {
              this.applyConsentInfo(after, captureBoot);
              this.analytics.track('ump_consent_result', { status: after.status });
            } else {
              this.analytics.track('ump_consent_timeout', {});
            }
          }
          // No event on the common NOT_REQUIRED/OBTAINED path: it would fire on
          // every launch for non-EEA users with no signal beyond geo. The status
          // is still captured into diagnostics via applyConsentInfo above.
        } else {
          this.analytics.track('ump_consent_info_timeout', {});
        }
      } catch {
        this.analytics.track('ump_consent_error', {});
      }

      // iOS only: surface the App Tracking Transparency prompt before initialize
      // so AdMob knows whether IDFA is available. Without this, ads serve as
      // non-personalized only and Apple may reject the build for declaring
      // NSUserTrackingUsageDescription without ever requesting authorization.
      if (Capacitor.getPlatform() === 'ios') {
        try {
          const { status } = await AdMob.trackingAuthorizationStatus();
          this.attStatus = status;
          // Capture the pre-prompt status into the boot snapshot first, so that
          // if requestTrackingAuthorization() hangs (the classic pre-foreground
          // iOS bug), the panel still shows status='notDetermined' + bootInitOk=null.
          if (captureBoot) this.bootAttStatus = status;
          if (status === 'notDetermined') {
            // iOS silently drops the prompt when it is requested before the app
            // is active (App Review 2.1: "unable to locate the ATT permission
            // request"). Wait for the foreground, let the scene settle, request,
            // and — if the prompt was still dropped (status unchanged) — retry
            // exactly once on the next foreground transition.
            await this.waitForAppActive(APP_ACTIVE_WAIT_TIMEOUT_MS);
            await this.delay(ATT_PROMPT_SETTLE_MS);
            const result = await this.requestAttPrompt(captureBoot);
            if (result === 'notDetermined') {
              this.scheduleAttRetryOnResume(captureBoot);
            }
          } else {
            this.analytics.track('att_prompt_skipped', { status });
          }
        } catch {
          this.analytics.track('att_prompt_error', {});
        }
      }

      const initializeForTesting = this.forceTestAds() || !environment.production;
      await AdMob.initialize({ initializeForTesting });
      this.initialized = true;
      this.lastInitError = null;
      if (captureBoot && !this.bootSnapshotTaken) {
        this.bootSnapshotTaken = true;
        this.bootInitOk = true;
      }
      console.info('[ads] AdMob initialized', {
        platform: Capacitor.getPlatform(),
        testing: initializeForTesting,
        forceTestAds: this.forceTestAds(),
      });
      // Warm the (only) format so reward CTAs are ready early.
      await this.preloadRewardedAd();
    } catch (err) {
      this.lastInitError = String(err);
      if (captureBoot && !this.bootSnapshotTaken) {
        this.bootSnapshotTaken = true;
        this.bootInitOk = false;
        this.bootInitError = String(err);
      }
      console.error('[ads] AdMob.initialize failed', err);
      this.analytics.track('ad_init_failed', { error: String(err) });
    }
  }

  /**
   * Re-open the UMP privacy options form so a user can change or withdraw their
   * ad-consent choices (GDPR right to modify consent). Surfaced in settings only
   * when privacyOptionsAvailable() is true. Best-effort; safe to call anytime.
   */
  async showPrivacyOptions(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    try {
      const { AdMob } = await this.loadAdMob();
      await AdMob.showPrivacyOptionsForm();
    } catch {
      this.analytics.track('ump_privacy_options_error', {});
    }
  }

  /** Override the default ad config (e.g. from a remote config endpoint). */
  setConfig(config: AdConfig): void {
    this.config.set(config);
  }

  // ------------------------------------------------------------------
  // Debug panel API (hidden settings-sheet panel — see settings-sheet.ts)
  // ------------------------------------------------------------------

  /** Snapshot of current ad state for the on-device diagnostics panel. */
  getDiagnostics(): AdDiagnostics {
    return {
      platform: Capacitor.getPlatform(),
      native: Capacitor.isNativePlatform(),
      production: environment.production,
      forceTestAds: this.forceTestAds(),
      bootInitOk: this.bootInitOk,
      bootAttStatus: this.bootAttStatus,
      bootInitError: this.bootInitError,
      initialized: this.initialized,
      adLoaded: this.rewardedAdLoaded,
      attStatus: this.attStatus,
      consentStatus: this.consentStatus,
      bootConsentStatus: this.bootConsentStatus,
      adUnitId: this.lastRewardedAdId,
      lastInitError: this.lastInitError,
      lastLoadError: this.lastLoadError,
      isPro: this.pro.isPro(),
    };
  }

  /**
   * Toggle the per-device test-ad override and re-initialize live so it takes
   * effect without a relaunch. Persists across launches. Does NOT touch the
   * boot snapshot (captureBoot=false).
   */
  async setForceTestAds(on: boolean): Promise<void> {
    if (this.reinitInFlight) return;
    this.reinitInFlight = true;
    try {
      try {
        if (on) localStorage.setItem(FORCE_TEST_ADS_KEY, '1');
        else localStorage.removeItem(FORCE_TEST_ADS_KEY);
      } catch {
        // localStorage unavailable — keep the in-memory flag anyway
      }
      this.forceTestAds.set(on);
      // Force a fresh init so initializeForTesting + the test ad unit take effect.
      this.initialized = false;
      this.rewardedAdLoaded = false;
      await this.runInit(false);
    } finally {
      this.reinitInFlight = false;
    }
  }

  /**
   * Load and show a Google *test* rewarded ad immediately, bypassing every
   * gate (pro / preload). This is the deterministic pipeline check: if a test
   * ad appears, the integration works and any "no ads" issue is
   * real-fill/account-side; if it throws, the captured error (and the boot
   * snapshot) say why. Returns the outcome for the panel. No reward is
   * granted — the test units carry no SSV configuration.
   */
  async showTestRewardedNow(): Promise<{ ok: boolean; error: string | null }> {
    if (this.showingTestAd) return { ok: false, error: 'already in progress' };
    this.showingTestAd = true;
    try {
      if (!Capacitor.isNativePlatform()) {
        return { ok: false, error: 'not a native platform' };
      }
      // Ensure the SDK is initialized (foreground re-init recovers a boot hang).
      if (!this.initialized) await this.runInit(false);

      const { AdMob } = await this.loadAdMob();
      const adId = Capacitor.getPlatform() === 'ios' ? TEST_REWARDED_IOS : TEST_REWARDED_ANDROID;
      this.lastRewardedAdId = adId;
      const options: RewardAdOptions = { adId };
      await AdMob.prepareRewardVideoAd(options);
      await AdMob.showRewardVideoAd();
      this.lastLoadError = null;
      this.rewardedAdLoaded = false;
      // Restore a normal preload so reward CTAs still work afterwards.
      void this.preloadRewardedAd();
      return { ok: true, error: null };
    } catch (err) {
      this.lastLoadError = String(err);
      return { ok: false, error: String(err) };
    } finally {
      this.showingTestAd = false;
    }
  }

  // ------------------------------------------------------------------
  // Rewarded video — the only ad format (always user-initiated).
  // Available to Pro users too: Pro removes FORCED ad formats only (all of
  // which were deleted in Monetization v2 Phase 6) — a rewarded ad is a
  // deliberate value exchange the user opts into, never an interruption.
  // ------------------------------------------------------------------

  /**
   * True when a rewarded ad is preloaded and ready to show. Surfaces the
   * private `rewardedAdLoaded` so UI (e.g. the duel lobby) can decide between a
   * "Watch an ad" button and a disabled fallback without itself touching AdMob.
   * Always false on web / before init.
   */
  isRewardedReady(): boolean {
    return Capacitor.isNativePlatform() && this.initialized && this.rewardedAdLoaded;
  }

  /**
   * Warm a rewarded ad so isRewardedReady() can flip true. Safe to call from a
   * UI ngOnInit when a reward CTA might be shown. No-op for web / pre-init.
   * Does NOT pass an SSV user id — that's attached at show time in showRewardedAd.
   */
  async warmRewardedAd(): Promise<void> {
    if (!Capacitor.isNativePlatform() || !this.initialized) return;
    if (this.rewardedAdLoaded) return;
    await this.preloadRewardedAd();
  }

  /**
   * Show a rewarded video ad. Returns true only when the user watched the full
   * ad and earned the reward. The actual value (Stepover Points / power charge)
   * is granted by AdMob's verified SSV callback server-side — pass ssvUserId so
   * the callback can attribute it, and ssvCustomData to ride the callback's
   * custom_data param (the power-charge flow passes ONLY the opaque ad-intent
   * id there; the server treats anything else as absent).
   */
  /**
   * True when the DEDICATED power-charge rewarded unit can be requested. An
   * AdMob ad unit has exactly ONE server-side-verification URL, so the power
   * flow can never ride the Points unit — showing the Points unit for a charge
   * intent would mint +20 Points via /ssv/points and the charge would never
   * arrive. Until ops creates the power unit (env admobPowerRewarded*), the
   * ad-for-charge row must simply not exist.
   */
  isPowerRewardedAvailable(): boolean {
    if (!Capacitor.isNativePlatform() || !this.initialized) return false;
    const prodId =
      Capacitor.getPlatform() === 'ios'
        ? environment.admobPowerRewardedIos
        : environment.admobPowerRewardedAndroid;
    // Test-ads mode exercises the flow without a live unit id.
    return !!prodId || this.shouldUseTestAds(!!prodId);
  }

  async showRewardedAd(
    trigger: string,
    opts?: {
      ssvUserId?: string;
      ssvCustomData?: string;
      /** Which rewarded unit to show. 'power' = the dedicated charge unit
       *  (SSV → /ssv/power); default = the Points unit (SSV → /ssv/points).
       *  The units are NOT interchangeable — one unit, one SSV URL. */
      purpose?: 'points' | 'power';
    },
  ): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return this.suppressRewarded(trigger, 'not_supported');
    if (!this.initialized) return this.suppressRewarded(trigger, 'not_initialized');
    const purpose = opts?.purpose ?? 'points';
    if (purpose === 'power' && !this.isPowerRewardedAvailable()) {
      return this.suppressRewarded(trigger, 'not_supported');
    }

    try {
      // Prepare with the SSV user id (when supplied) so AdMob's server-side
      // verification callback can attribute the reward — the Points grant is
      // applied ONLY via that verified callback.
      await this.preloadRewardedAd(opts?.ssvUserId, opts?.ssvCustomData, purpose);
      const { AdMob } = await this.loadAdMob();
      const reward = await AdMob.showRewardVideoAd();
      this.analytics.track('ad_rewarded_shown', { trigger, purpose, reward_type: reward.type, reward_amount: reward.amount });
      // Fire-and-forget preload of the DEFAULT unit for next use (the plugin
      // holds one prepared rewarded ad at a time).
      void this.preloadRewardedAd();
      return true;
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------
  // Private helpers
  // ------------------------------------------------------------------

  /** Store UMP consent status + whether the privacy-options re-entry applies. */
  private applyConsentInfo(info: AdmobConsentInfo, captureBoot: boolean): void {
    this.consentStatus = info.status;
    if (captureBoot) this.bootConsentStatus = info.status;
    // privacyOptionsRequirementStatus is a string enum ("REQUIRED"); compared by
    // value so the runtime enum need not be eagerly imported into the web bundle.
    this.privacyOptionsAvailable.set(
      (info.privacyOptionsRequirementStatus as string) === 'REQUIRED',
    );
  }

  /**
   * Resolve with the promise's value, or null if it doesn't settle within `ms`.
   * Lets a hung UMP consent modal fail open to ad init (see runInit).
   */
  private raceTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
    return Promise.race([
      p,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
    ]);
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Resolve once the native app is foreground/active, or after `timeoutMs`.
   * iOS drops the ATT prompt when presentation is attempted pre-foreground, so
   * the ATT request waits on this. Fails open: a plugin error or the timeout
   * resolves rather than blocking init.
   */
  private async waitForAppActive(timeoutMs: number): Promise<void> {
    try {
      const state = await CapacitorApp.getState();
      if (state.isActive) return;
    } catch {
      return; // App plugin unavailable (web/tests) — fail open
    }
    await new Promise<void>((resolve) => {
      let done = false;
      let handle: PluginListenerHandle | undefined;
      const finish = () => {
        if (done) return;
        done = true;
        void handle?.remove();
        resolve();
      };
      void CapacitorApp.addListener('appStateChange', (s) => {
        if (s.isActive) finish();
      }).then((h) => {
        handle = h;
        if (done) void h.remove();
      });
      setTimeout(finish, timeoutMs);
    });
  }

  /**
   * Fire the ATT prompt and record the resulting status into live + boot
   * diagnostics and analytics. Returns the post-request status.
   */
  private async requestAttPrompt(captureBoot: boolean): Promise<string> {
    const { AdMob } = await this.loadAdMob();
    await AdMob.requestTrackingAuthorization();
    const { status } = await AdMob.trackingAuthorizationStatus();
    this.attStatus = status;
    if (captureBoot) this.bootAttStatus = status;
    this.analytics.track('att_prompt_result', { status });
    return status;
  }

  /** Guard so the dropped-prompt recovery below is armed at most once. */
  private attRetryScheduled = false;

  /**
   * One-shot recovery for a dropped cold-start ATT prompt: when the request
   * completed but the status is still notDetermined (iOS presented nothing),
   * re-request on the next background→foreground transition, when presentation
   * is reliable.
   */
  private scheduleAttRetryOnResume(captureBoot: boolean): void {
    if (this.attRetryScheduled) return;
    this.attRetryScheduled = true;
    let handle: PluginListenerHandle | undefined;
    let fired = false;
    void CapacitorApp.addListener('appStateChange', (state) => {
      if (!state.isActive || fired) return;
      fired = true;
      void handle?.remove();
      void (async () => {
        try {
          await this.delay(ATT_PROMPT_SETTLE_MS);
          await this.requestAttPrompt(captureBoot);
        } catch {
          this.analytics.track('att_prompt_error', {});
        }
      })();
    }).then((h) => {
      handle = h;
      if (fired) void h.remove();
    });
  }

  private suppressRewarded(trigger: string, reason: SuppressReason): false {
    this.analytics.track('ad_suppressed', { trigger, reason });
    return false;
  }

  private async preloadRewardedAd(
    ssvUserId?: string,
    ssvCustomData?: string,
    purpose: 'points' | 'power' = 'points',
  ): Promise<void> {
    if (!this.initialized) return;
    try {
      const isIos = Capacitor.getPlatform() === 'ios';
      const prodId =
        purpose === 'power'
          ? isIos
            ? environment.admobPowerRewardedIos
            : environment.admobPowerRewardedAndroid
          : isIos
            ? environment.admobRewardedIos
            : environment.admobRewardedAndroid;

      const adId = this.shouldUseTestAds(!!prodId)
        ? (isIos ? TEST_REWARDED_IOS : TEST_REWARDED_ANDROID)
        : prodId;

      this.lastRewardedAdId = adId;
      const options: RewardAdOptions = { adId };
      // SSV options only when provided, so non-verified rewards are unchanged.
      // customData (the plugin supports it alongside userId) carries only the
      // opaque power ad-intent id; the backend falls back to the user's most
      // recent live intent when it's absent, so older prepares still work.
      if (ssvUserId && ssvCustomData) {
        options.ssv = { userId: ssvUserId, customData: ssvCustomData };
      } else if (ssvUserId) {
        options.ssv = { userId: ssvUserId };
      } else if (ssvCustomData) {
        options.ssv = { customData: ssvCustomData };
      }
      const { AdMob } = await this.loadAdMob();
      await AdMob.prepareRewardVideoAd(options);
      this.rewardedAdLoaded = true;
      this.lastLoadError = null;
    } catch (err) {
      this.rewardedAdLoaded = false;
      this.lastLoadError = String(err);
      this.analytics.track('ad_load_failed', { kind: 'rewarded' });
    }
  }
}
