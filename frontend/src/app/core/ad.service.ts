import { Injectable, inject, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import type { AdOptions, RewardAdOptions } from '@capacitor-community/admob';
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

const DEFAULT_AD_CONFIG: AdConfig = {
  answerReveal: { everyNthQuestion: 3 },
  endGame: { enabled: true },
  rewardedVideo: { enabled: false },
  firstSessionAdsDisabled: true,
  minIntervalMs: 30000,
  maxAdsPerSession: 4,
  preloadOnGameStart: true,
};

// Google-provided test ad unit IDs — used in dev mode
const TEST_INTERSTITIAL_ANDROID = 'ca-app-pub-3940256099942544/1033173712';
const TEST_INTERSTITIAL_IOS = 'ca-app-pub-3940256099942544/4411468910';
const TEST_REWARDED_ANDROID = 'ca-app-pub-3940256099942544/5224354917';
const TEST_REWARDED_IOS = 'ca-app-pub-3940256099942544/1712485313';

const FIRST_SESSION_KEY = 'stepovr_first_session_done';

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

  /** Initialize AdMob and preload the first interstitial. Call once at app startup. */
  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (!Capacitor.isNativePlatform()) {
      console.warn('[ads] skipped initialize — not a native platform');
      return;
    }

    try {
      const { AdMob } = await this.loadAdMob();

      // iOS only: surface the App Tracking Transparency prompt before initialize
      // so AdMob knows whether IDFA is available. Without this, ads serve as
      // non-personalized only and Apple may reject the build for declaring
      // NSUserTrackingUsageDescription without ever requesting authorization.
      if (Capacitor.getPlatform() === 'ios') {
        try {
          const { status } = await AdMob.trackingAuthorizationStatus();
          if (status === 'notDetermined') {
            await AdMob.requestTrackingAuthorization();
            const { status: result } = await AdMob.trackingAuthorizationStatus();
            this.analytics.track('att_prompt_result', { status: result });
          } else {
            this.analytics.track('att_prompt_skipped', { status });
          }
        } catch {
          this.analytics.track('att_prompt_error', {});
        }
      }

      await AdMob.initialize({ initializeForTesting: !environment.production });
      this.initialized = true;
      console.info('[ads] AdMob initialized', {
        platform: Capacitor.getPlatform(),
        testing: !environment.production,
      });
      await this.preloadInterstitial();
    } catch (err) {
      console.error('[ads] AdMob.initialize failed', err);
      this.analytics.track('ad_init_failed', { error: String(err) });
    }
  }

  /** Override the default ad config (e.g. from a remote config endpoint). */
  setConfig(config: AdConfig): void {
    this.config.set(config);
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
  async showRewardedAd(trigger: string): Promise<boolean> {
    if (this.pro.isPro()) return this.suppressRewarded(trigger, 'pro');
    if (!Capacitor.isNativePlatform()) return this.suppressRewarded(trigger, 'not_supported');
    if (!this.initialized) return this.suppressRewarded(trigger, 'not_initialized');

    try {
      await this.preloadRewardedAd();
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
  // Private helpers
  // ------------------------------------------------------------------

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

  private async preloadRewardedAd(): Promise<void> {
    if (!this.initialized) return;
    try {
      const isIos = Capacitor.getPlatform() === 'ios';
      const prodId = isIos
        ? environment.admobRewardedIos
        : environment.admobRewardedAndroid;

      const adId = environment.production && prodId ? prodId
        : isIos ? TEST_REWARDED_IOS
        : TEST_REWARDED_ANDROID;

      const options: RewardAdOptions = { adId };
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

      const adId = environment.production && prodId ? prodId
        : isIos ? TEST_INTERSTITIAL_IOS
        : TEST_INTERSTITIAL_ANDROID;

      const options: AdOptions = { adId };
      const { AdMob } = await this.loadAdMob();
      await AdMob.prepareInterstitial(options);
      this.adLoaded = true;
      console.info('[ads] interstitial preloaded', { adId });
    } catch (err) {
      this.adLoaded = false;
      console.warn('[ads] interstitial preload failed', err);
      this.analytics.track('ad_load_failed', { kind: 'interstitial' });
    }
  }
}
