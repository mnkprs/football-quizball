import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.stepovr.app',
  appName: 'Stepover',
  webDir: 'dist/football-quizball-frontend/browser',
  server: {
    allowNavigation: [
      'npwneqworgyclzaofuln.supabase.co',
      'football-quizball-production.up.railway.app',
    ],
  },
  plugins: {
    Keyboard: {
      resize: 'none',
      style: 'dark',
    },
    GoogleAuth: {
      scopes: ['profile', 'email'],
      // iOS OAuth client ID (type=2 in Google Cloud — registered with iOS bundle id)
      iosClientId: '215249721443-dldujn3efff1onlmft2u30ikih89q294.apps.googleusercontent.com',
      // Android uses the Web OAuth client as the audience for requestIdToken()
      // because the @southdevs/capacitor-google-auth plugin's initialize() reads
      // androidClientId → clientId → R.string.server_client_id, in that order.
      // The Web client has no SHA fingerprint, but it's what Supabase validates.
      androidClientId: '215249721443-drub176d1u1jha7pl9uvvuo596uspbo5.apps.googleusercontent.com',
      // Same Web client id, also exposed via the dedicated serverClientId field
      // for the plugin paths that read it directly.
      serverClientId: '215249721443-drub176d1u1jha7pl9uvvuo596uspbo5.apps.googleusercontent.com',
      forceCodeForRefreshToken: true,
    },
    AdMob: {
      appIdIos: 'ca-app-pub-7781323448253047~5298641906',
      appIdAndroid: 'ca-app-pub-7781323448253047~6079077395',
    },
    SplashScreen: {
      // Manual hide from app.ts#initSplash so the native splash stays up
      // until the first Angular render — avoids a white flash on slower
      // cold starts where launchAutoHide would fire before the root view
      // has painted. A safety force-hide kicks in there as a backstop.
      launchAutoHide: false,
      launchShowDuration: 4000,
      backgroundColor: '#000000',
      showSpinner: false,
      launchFadeOutDuration: 600,
    },
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
  },
};

export default config;
