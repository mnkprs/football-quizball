import { Injectable, inject, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import type { AdOptions, RewardAdOptions, AdmobConsentInfo } from '@capacitor-community/admob';
import { ProService } from './pro.service';
import { AnalyticsService } from './analytics.service';
import { environment } from '../../environments/environment';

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
  adLoaded: boolean;
  attStatus: string | null;
  /** Latest UMP consent status (NOT_REQUIRED/OBTAINED/REQUIRED/UNKNOWN), or null. */
  consentStatus: string | null;
  /** UMP consent status captured by the startup init (boot snapshot). */
  bootConsentStatus: string | null;
  adUnitId: string | null;
  lastInitError: string | null;
  lastLoadError: string | null;
  /** True while the end-screen banner overlay is displayed. */
  bannerVisible: boolean;
  /** Ad unit id of the last banner shown (test or prod), null if never shown. */
  bannerAdId: string | null;
  /** Last banner show error, null on success. */
  lastBannerError: string | null;
  isPro: boolean;
  firstSession: boolean;
}

const DEFAULT_AD_CONFIG: AdConfig = {
  answerReveal: { everyNthQuestion: 3 },
  endGame: { enabled: true },
  rewardedVideo: { enabled: false },
  firstSessionAdsDisabled: true,
  minIntervalMs: 30000,
  maxAdsPerSession: 4,
  preloadOnGameStart: true,
};

// Google-provided test ad unit IDs — used in dev mode and when force-test-ads
// is enabled. These return a test creative on any device unconditionally
// (independent of fill, publish state, app-ads.txt, IDFA, or consent), so they
// verify the integration pipeline rather than real demand.
const TEST_INTERSTITIAL_ANDROID = 'ca-app-pub-3940256099942544/1033173712';
const TEST_INTERSTITIAL_IOS = 'ca-app-pub-3940256099942544/4411468910';
const TEST_REWARDED_ANDROID = 'ca-app-pub-3940256099942544/5224354917';
const TEST_REWARDED_IOS = 'ca-app-pub-3940256099942544/1712485313';
const TEST_BANNER_ANDROID = 'ca-app-pub-3940256099942544/6300978111';
const TEST_BANNER_IOS = 'ca-app-pub-3940256099942544/2934735716';

const FIRST_SESSION_KEY = 'stepovr_first_session_done';
/** Per-device opt-in (hidden debug panel). Off by default; never set for normal users. */
const FORCE_TEST_ADS_KEY = 'stepovr_force_test_ads';

/**
 * Max wait for the UMP consent form before failing open to ad init. The form is
 * a full-screen modal with the same pre-foreground hang risk as the ATT prompt
 * (initialize() is fired fire-and-forget from app.ts ngOnInit at cold start), so
 * a hang must not block ATT + ad serving. Generous so only a true hang trips it.
 */
const UMP_CONSENT_FORM_TIMEOUT_MS = 15000;

/** Which surface triggered the ad attempt. */
type AdTrigger = 'answer_reveal' | 'game_end' | 'rewarded';

/** Why an ad impression was suppressed without showing. */
type SuppressReason = 'pro' | 'first_session' | 'throttle' | 'cap' | 'not_loaded' | 'not_initialized' | 'not_supported';

@Injectable({ providedIn: 'root' })
export class AdService {
  private pro = inject(ProService);
  private analytics = inject(AnalyticsService);
  private config = signal<AdConfig>(DEFAULT_AD_CONFIG);
  private questionsSinceLastAd = 0;
  private lastAdShownAt = 0;
  private initialized = false;
  private adLoaded = false;
  private rewardedAdLoaded = false;
  private adsShownThisSession = 0;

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
  private lastInterstitialAdId: string | null = null;
  private lastInitError: string | null = null;
  private lastLoadError: string | null = null;

  // End-screen banner overlay state. `bannerWanted` is the *intent* (set on
  // show, cleared on hide) and is the source of truth for the show/hide race:
  // showBanner() is async, so a hide() that races in while showBanner is still
  // awaiting clears the intent and the resolved show then removes itself.
  // `bannerVisible` is the observed state, surfaced for diagnostics only.
  private bannerWanted = false;
  private bannerVisible = false;
  private lastBannerAdId: string | null = null;
  private lastBannerError: string | null = null;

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

  private get isFirstSession(): boolean {
    return !localStorage.getItem(FIRST_SESSION_KEY);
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
   * Initialize AdMob and preload the first interstitial. Call once at app
   * startup. This is the *boot* init — its outcome is captured immutably into
   * the boot diagnostics snapshot.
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
        const info = await AdMob.requestConsentInfo();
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
            await AdMob.requestTrackingAuthorization();
            const { status: result } = await AdMob.trackingAuthorizationStatus();
            this.attStatus = result;
            if (captureBoot) this.bootAttStatus = result;
            this.analytics.track('att_prompt_result', { status: result });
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
      await this.preloadInterstitial();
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
      adLoaded: this.adLoaded,
      attStatus: this.attStatus,
      consentStatus: this.consentStatus,
      bootConsentStatus: this.bootConsentStatus,
      adUnitId: this.lastInterstitialAdId,
      lastInitError: this.lastInitError,
      lastLoadError: this.lastLoadError,
      bannerVisible: this.bannerVisible,
      bannerAdId: this.lastBannerAdId,
      lastBannerError: this.lastBannerError,
      isPro: this.pro.isPro(),
      firstSession: this.isFirstSession,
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
      this.adLoaded = false;
      await this.runInit(false);
    } finally {
      this.reinitInFlight = false;
    }
  }

  /**
   * Load and show a Google *test* interstitial immediately, bypassing every
   * gameplay gate (pro / first-session / throttle / cap / preload). This is the
   * deterministic pipeline check: if a test ad appears, the integration works
   * and any "no ads" issue is real-fill/account-side; if it throws, the captured
   * error (and the boot snapshot) say why. Returns the outcome for the panel.
   */
  async showTestInterstitialNow(): Promise<{ ok: boolean; error: string | null }> {
    if (this.showingTestAd) return { ok: false, error: 'already in progress' };
    this.showingTestAd = true;
    try {
      if (!Capacitor.isNativePlatform()) {
        return { ok: false, error: 'not a native platform' };
      }
      // Ensure the SDK is initialized (foreground re-init recovers a boot hang).
      if (!this.initialized) await this.runInit(false);

      const { AdMob } = await this.loadAdMob();
      const adId = Capacitor.getPlatform() === 'ios' ? TEST_INTERSTITIAL_IOS : TEST_INTERSTITIAL_ANDROID;
      this.lastInterstitialAdId = adId;
      const options: AdOptions = { adId };
      await AdMob.prepareInterstitial(options);
      await AdMob.showInterstitial();
      this.lastLoadError = null;
      this.adLoaded = false;
      // Restore a normally-gated preload so gameplay ads still work afterwards.
      void this.preloadInterstitial();
      return { ok: true, error: null };
    } catch (err) {
      this.lastLoadError = String(err);
      return { ok: false, error: String(err) };
    } finally {
      this.showingTestAd = false;
    }
  }

  /**
   * Call after each answer submission.
   * Returns true if an interstitial was shown.
   */
  async onAnswerSubmitted(): Promise<boolean> {
    if (this.pro.isPro()) return false;
    this.questionsSinceLastAd++;
    const frequency = this.config().answerReveal.everyNthQuestion;
    if (this.questionsSinceLastAd >= frequency) {
      return this.tryShowInterstitial('answer_reveal');
    }
    return false;
  }

  /**
   * Call when a game ends.
   * Returns true if an interstitial was shown.
   */
  async onGameEnd(): Promise<boolean> {
    if (!this.config().endGame.enabled) return false;
    return this.tryShowInterstitial('game_end');
  }

  /** Mark first session as complete — future sessions will show ads. */
  markFirstSessionComplete(): void {
    localStorage.setItem(FIRST_SESSION_KEY, '1');
  }

  /** Reset question counter — call at the start of each new game. */
  resetQuestionCounter(): void {
    this.questionsSinceLastAd = 0;
  }

  /** Reset the per-session impression counter. Call when a new session begins. */
  resetSession(): void {
    this.adsShownThisSession = 0;
  }

  /**
   * Call at the start of each new game. Resets counter and, if
   * config().preloadOnGameStart, kicks off a preload.
   */
  onGameStart(): void {
    this.resetQuestionCounter();
    if (this.config().preloadOnGameStart && !this.adLoaded) {
      void this.preloadInterstitial();
    }
  }

  /**
   * Show a rewarded video ad. Returns true if the user watched the full ad
   * and earned the reward (50/50, 2x points, etc.).
   * Returns false if the ad couldn't load, user dismissed early, or user is Pro.
   */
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
   * UI ngOnInit when a reward CTA might be shown. No-op for Pro / web / pre-init.
   * Does NOT pass an SSV user id — that's attached at show time in showRewardedAd.
   */
  async warmRewardedAd(): Promise<void> {
    if (this.pro.isPro() || !Capacitor.isNativePlatform() || !this.initialized) return;
    if (this.rewardedAdLoaded) return;
    await this.preloadRewardedAd();
  }

  async showRewardedAd(
    trigger: string,
    opts?: { ssvUserId?: string },
  ): Promise<boolean> {
    if (this.pro.isPro()) return this.suppressRewarded(trigger, 'pro');
    if (!Capacitor.isNativePlatform()) return this.suppressRewarded(trigger, 'not_supported');
    if (!this.initialized) return this.suppressRewarded(trigger, 'not_initialized');

    try {
      // Prepare with the SSV user id (when supplied) so AdMob's server-side
      // verification callback can attribute the reward — used by the +1-duel
      // grant, which is applied ONLY via that verified callback.
      await this.preloadRewardedAd(opts?.ssvUserId);
      const { AdMob } = await this.loadAdMob();
      const reward = await AdMob.showRewardVideoAd();
      this.analytics.track('ad_rewarded_shown', { trigger, reward_type: reward.type, reward_amount: reward.amount });
      // Fire-and-forget preload for next use
      void this.preloadRewardedAd();
      return true;
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------
  // End-screen banner (results / game-over surfaces)
  // ------------------------------------------------------------------

  /**
   * Show an adaptive banner pinned to the bottom of the screen, intended for
   * end / results screens where the player is idle. Native banners are an
   * overlay ON TOP of the WebView (not an inline DOM element), so every caller
   * MUST pair this with hideBanner() on every exit path (play-again,
   * navigation, ngOnDestroy) or the banner bleeds over gameplay and home.
   *
   * Gated like interstitials: no banner for Pro, during the first (ad-free)
   * session, on web, before init, or when a production build has no real banner
   * unit for this platform (so a Google test banner never reaches real users).
   */
  async showEndScreenBanner(): Promise<void> {
    await this.showBannerAt('bottom', 'end_screen');
  }

  /**
   * Show an adaptive banner pinned to the TOP of the screen, intended for the
   * 2-player local lobby (the /game setup phase) where players linger entering
   * names. Uses the SAME single native overlay as the end-screen banner —
   * AdMob policy allows only one banner per screen, and these two surfaces are
   * never on screen at the same time, so sharing one overlay both reuses the
   * race-safe show/hide plumbing and structurally enforces the one-banner rule.
   *
   * Like the end-screen banner, every caller MUST pair this with hideBanner()
   * on every exit path (kick-off into the board, navigation, ngOnDestroy) or
   * the overlay bleeds over gameplay and home.
   */
  async showLobbyBanner(): Promise<void> {
    await this.showBannerAt('top', 'lobby');
  }

  /**
   * Shared banner show implementation. `position` picks the native overlay
   * anchor (TOP for the lobby, BOTTOM for end screens). `placement` is the
   * analytics label and also decides whether to toggle the bottom-space body
   * class — only the bottom end-screen banner needs the finished layouts to
   * reserve room; the top lobby banner drops into the lobby's empty top strip.
   *
   * Gated like interstitials: no banner for Pro, during the first (ad-free)
   * session, on web, before init, or when a production build has no real banner
   * unit for this platform (so a Google test banner never reaches real users).
   */
  private async showBannerAt(
    position: 'top' | 'bottom',
    placement: 'end_screen' | 'lobby',
  ): Promise<void> {
    if (this.pro.isPro()) return;
    if (!Capacitor.isNativePlatform()) return;
    if (!this.initialized) return;
    if (this.config().firstSessionAdsDisabled && this.isFirstSession) return;
    if (this.bannerWanted) return; // already shown or showing

    const isIos = Capacitor.getPlatform() === 'ios';
    const prodId = isIos ? environment.admobBannerIos : environment.admobBannerAndroid;
    // Never serve a Google test banner to real users: in a production build
    // with no configured banner unit for this platform, skip silently.
    if (environment.production && !this.forceTestAds() && !prodId) return;

    const adId = this.shouldUseTestAds(!!prodId)
      ? (isIos ? TEST_BANNER_IOS : TEST_BANNER_ANDROID)
      : prodId;

    this.bannerWanted = true;
    try {
      const { AdMob, BannerAdSize, BannerAdPosition } = await this.loadAdMob();
      this.lastBannerAdId = adId;
      await AdMob.showBanner({
        adId,
        adSize: BannerAdSize.ADAPTIVE_BANNER,
        position: position === 'top' ? BannerAdPosition.TOP_CENTER : BannerAdPosition.BOTTOM_CENTER,
      });
      this.lastBannerError = null;
      // A hideBanner() may have raced in while showBanner() was awaiting —
      // honor the latest intent so the overlay can't outlive its screen.
      if (!this.bannerWanted) {
        await AdMob.removeBanner();
        this.bannerVisible = false;
        this.setEndBannerBodyClass(false);
      } else {
        this.bannerVisible = true;
        this.setEndBannerBodyClass(placement === 'end_screen');
        this.analytics.track('ad_banner_shown', { placement });
      }
    } catch (err) {
      this.bannerWanted = false;
      this.bannerVisible = false;
      this.setEndBannerBodyClass(false);
      this.lastBannerError = String(err);
      this.analytics.track('ad_load_failed', { kind: 'banner' });
    }
  }

  /**
   * Remove the end-screen banner overlay. Idempotent and safe to call on every
   * exit path. Uses removeBanner (full teardown) rather than hideBanner so no
   * native view lingers behind the WebView.
   */
  async hideBanner(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    if (!this.bannerWanted && !this.bannerVisible) return;
    this.bannerWanted = false;
    try {
      const { AdMob } = await this.loadAdMob();
      await AdMob.removeBanner();
    } catch {
      // best-effort teardown — swallow
    } finally {
      this.bannerVisible = false;
      this.setEndBannerBodyClass(false);
    }
  }

  /**
   * Toggle a body-level class while the end-screen banner is on screen so
   * finished-screen layouts can reserve bottom space (the native banner is an
   * overlay, not inline DOM, so CSS can't otherwise know its height). Scoped
   * via :host-context(.stepovr-has-end-banner) in each finished stylesheet.
   * Guarded for non-DOM contexts (SSR / unit tests without a document).
   */
  private setEndBannerBodyClass(on: boolean): void {
    try {
      document.body.classList.toggle('stepovr-has-end-banner', on);
    } catch {
      /* no document available — ignore */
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

  private suppress(trigger: Exclude<AdTrigger, 'rewarded'>, reason: SuppressReason): false {
    console.info('[ads] suppressed', { trigger, reason });
    this.analytics.track('ad_suppressed', { trigger, reason });
    return false;
  }

  private suppressRewarded(trigger: string, reason: SuppressReason): false {
    this.analytics.track('ad_suppressed', { trigger, reason });
    return false;
  }

  private async tryShowInterstitial(trigger: Exclude<AdTrigger, 'rewarded'>): Promise<boolean> {
    if (this.pro.isPro()) return this.suppress(trigger, 'pro');
    if (this.config().firstSessionAdsDisabled && this.isFirstSession) return this.suppress(trigger, 'first_session');
    if (!this.initialized) return this.suppress(trigger, 'not_initialized');
    if (Date.now() - this.lastAdShownAt < this.config().minIntervalMs) return this.suppress(trigger, 'throttle');
    if (this.adsShownThisSession >= this.config().maxAdsPerSession) return this.suppress(trigger, 'cap');
    if (!this.adLoaded) {
      void this.preloadInterstitial();
      return this.suppress(trigger, 'not_loaded');
    }

    try {
      const { AdMob } = await this.loadAdMob();
      await AdMob.showInterstitial();
      this.lastAdShownAt = Date.now();
      this.questionsSinceLastAd = 0;
      this.adLoaded = false;
      this.adsShownThisSession++;
      this.analytics.track('ad_interstitial_shown', { trigger });
      // Fire-and-forget preload for next impression
      void this.preloadInterstitial();
      return true;
    } catch {
      return false;
    }
  }

  private async preloadRewardedAd(ssvUserId?: string): Promise<void> {
    if (!this.initialized) return;
    try {
      const isIos = Capacitor.getPlatform() === 'ios';
      const prodId = isIos
        ? environment.admobRewardedIos
        : environment.admobRewardedAndroid;

      const adId = this.shouldUseTestAds(!!prodId)
        ? (isIos ? TEST_REWARDED_IOS : TEST_REWARDED_ANDROID)
        : prodId;

      const options: RewardAdOptions = { adId };
      // SSV user id only when provided, so non-verified rewards are unchanged.
      if (ssvUserId) {
        options.ssv = { userId: ssvUserId };
      }
      const { AdMob } = await this.loadAdMob();
      await AdMob.prepareRewardVideoAd(options);
      this.rewardedAdLoaded = true;
    } catch {
      this.rewardedAdLoaded = false;
      this.analytics.track('ad_load_failed', { kind: 'rewarded' });
    }
  }

  private async preloadInterstitial(): Promise<void> {
    if (!this.initialized) return;
    try {
      const isIos = Capacitor.getPlatform() === 'ios';
      const prodId = isIos
        ? environment.admobInterstitialIos
        : environment.admobInterstitialAndroid;

      const adId = this.shouldUseTestAds(!!prodId)
        ? (isIos ? TEST_INTERSTITIAL_IOS : TEST_INTERSTITIAL_ANDROID)
        : prodId;

      this.lastInterstitialAdId = adId;
      const options: AdOptions = { adId };
      const { AdMob } = await this.loadAdMob();
      await AdMob.prepareInterstitial(options);
      this.adLoaded = true;
      this.lastLoadError = null;
      console.info('[ads] interstitial preloaded', { adId });
    } catch (err) {
      this.adLoaded = false;
      this.lastLoadError = String(err);
      console.warn('[ads] interstitial preload failed', err);
      this.analytics.track('ad_load_failed', { kind: 'interstitial' });
    }
  }
}
