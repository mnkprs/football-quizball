/**
 * Production environment. Fill in the blanks before deploying.
 * - supabaseUrl: Supabase project URL (Dashboard → Project Settings → API)
 * - supabaseAnonKey: Supabase anon/public key (Dashboard → Project Settings → API)
 * - apiUrl: Production backend API base URL
 * - appUrl: Production frontend URL (for OAuth redirects). Must match Supabase Auth → URL Configuration.
 */
export const environment = {
  production: true,
  appVersion: '3.0.1',
  apiUrl: 'https://football-quizball-production.up.railway.app',
  /** Frontend URL for OAuth redirects. Update to your production domain (e.g. Vercel, Netlify). */
  appUrl: 'https://football-quizball.vercel.app',
  supabaseUrl: 'https://npwneqworgyclzaofuln.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5wd25lcXdvcmd5Y2x6YW9mdWxuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI5ODU3ODEsImV4cCI6MjA4ODU2MTc4MX0.RutdVolELWFbYNv1FKC74xb6ZUrjY62OxsPFJgXmhOo', // Dashboard → Project Settings → API → anon public
  /** Email to receive question reports. Set to your email to receive reports directly. */
  reportEmail: 'admin@stepover.xyz',
  /** Google Ads tag ID (e.g. AW-123456789). Get from Google Ads → Tools → Conversions. Leave empty to disable. */
  googleAdsId: 'AW-18006514945',
  /** AdSense publisher ID (ca-pub-XXXXXXXXXXXXXXXX). Get from AdSense → Account → Sites. Leave empty to hide ads. */
  adSenseClientId: 'ca-pub-7781323448253047',
  /** AdSense ad slot ID (numeric). Create in AdSense → Ads → By ad unit. */
  adSenseSlotId: '9966834671',
  /** AdMob interstitial ad unit ID for iOS. Get from AdMob console → Ad units. */
  admobInterstitialIos: 'ca-app-pub-7781323448253047/9397669011',
  /** AdMob interstitial ad unit ID for Android. Get from AdMob console → Ad units. */
  admobInterstitialAndroid: 'ca-app-pub-7781323448253047/4423313001',
  /**
   * AdMob rewarded video ad unit ID for iOS (SSV → /api/ads/ssv/points).
   * MUST be an ad unit of format "Rewarded" — the app requests rewarded VIDEO
   * (AdMob.prepareRewardVideoAd). This previously pointed at .../8084587342,
   * which is a "Rewarded interstitial" unit: a different format with a
   * different SDK class, so it never loaded and the iOS Points faucet never
   * paid out. Do not point this at a rewarded-interstitial unit again.
   */
  admobRewardedIos: 'ca-app-pub-7781323448253047/7055853732',
  // Dedicated power-charge rewarded unit (SSV → /api/ads/ssv/power). One unit
  // has one SSV URL, so sharing the Points unit would mint +20 Points instead
  // of the charge. Empty disables the ad-for-charge row rather than breaking it.
  admobPowerRewardedIos: 'ca-app-pub-7781323448253047/3388071460',
  /** AdMob rewarded video ad unit ID for Android. Get from AdMob console → Ad units. */
  admobRewardedAndroid: 'ca-app-pub-7781323448253047/7729899558',
  admobPowerRewardedAndroid: 'ca-app-pub-7781323448253047/7999455655',
  /** AdMob App ID for iOS. Format: ca-app-pub-XXXXXXXXXXXXXXXX~XXXXXXXXXX. */
  admobAppIdIos: 'ca-app-pub-7781323448253047~5298641906',
  /** AdMob App ID for Android. Format: ca-app-pub-XXXXXXXXXXXXXXXX~XXXXXXXXXX. */
  admobAppIdAndroid: 'ca-app-pub-7781323448253047~6079077395',
  /** AdMob banner ad unit ID for iOS. */
  admobBannerIos: 'ca-app-pub-7781323448253047/8618727786',
  /** AdMob banner ad unit ID for Android. */
  admobBannerAndroid: 'ca-app-pub-7781323448253047/8197336240',
  /** Admin API key. Leave empty in prod; admin dashboard requires key from env. */
  adminApiKey: undefined as string | undefined,
  /** Google OAuth Web Client ID — used by Android as the id_token audience and by the Supabase web OAuth flow. */
  googleWebClientId: '215249721443-drub176d1u1jha7pl9uvvuo596uspbo5.apps.googleusercontent.com',
  /** Google OAuth iOS Client ID — used by the iOS native Google Sign-In flow. */
  googleIosClientId: '215249721443-dldujn3efff1onlmft2u30ikih89q294.apps.googleusercontent.com',
  /** Apple Client ID (bundle identifier) for Sign in with Apple. */
  appleClientId: 'com.stepovr.app',
  /** Landing-only mode — when true, root and all unknown routes render the marketing landing page. Flipped to true on native-app launch. */
  landingMode: false,
  /** App store links + smart-banner ID. Placeholders until launch. */
  stores: {
    appStoreUrl: 'https://apps.apple.com/app/id6762849377',
    playStoreUrl: 'https://play.google.com/store/apps/details?id=com.stepovr.app',
    appStoreId: '6762849377',
  },
  /**
   * Sentry DSN for the frontend project.
   * Source: Sentry → Project `stepovr-frontend` → Client Keys (DSN).
   * Corrected on 2026-06-02 — the previous value pointed at a different
   * Sentry org/project, so events were silently dropped. If init logs an
   * "invalid DSN" warning, verify against the dashboard and correct here.
   * DSNs are public client identifiers (designed to ship in JS bundles),
   * so committing them follows the same pattern as `supabaseAnonKey` above.
   */
  sentryDsn: 'https://8505818f9a2cd6fac8ca407748a5c738@o4511054718304256.ingest.de.sentry.io/4511054722498640',
};
