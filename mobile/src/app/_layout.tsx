import { Stack } from 'expo-router';

import { startCrashReports } from '@/lib/crashlytics';
import { MoneyProvider } from '@/lib/money';
import { SessionProvider } from '@/lib/session';
import { StoreProvider } from '@/lib/store';

// Before any screen draws, so a crash or an unhandled rejection from the very start is reported.
startCrashReports();

// A deep link straight into a run (stepover://solo) still gets the tabs underneath it.
export const unstable_settings = { anchor: '(tabs)' };

export default function RootLayout() {
  return (
    <SessionProvider>
      <MoneyProvider>
        <StoreProvider>
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="(tabs)" />
            {/* A run covers the tabs and has no swipe-to-dismiss, so "End run" is the way out. */}
            <Stack.Screen name="solo" options={{ presentation: 'fullScreenModal' }} />
            <Stack.Screen name="logo-quiz" options={{ presentation: 'fullScreenModal' }} />
            <Stack.Screen name="daily" options={{ presentation: 'fullScreenModal' }} />
            {/* Join the Board or change the name (/name?mode=join|rename): "Not now" or "Cancel" is the way out. */}
            <Stack.Screen name="name" options={{ presentation: 'fullScreenModal' }} />
            <Stack.Screen name="settings" />
          </Stack>
        </StoreProvider>
      </MoneyProvider>
    </SessionProvider>
  );
}

// The last resort, for an error outside every screen: here the providers and the navigator are unmounted while it shows.
export { ErrorBoundary } from '@/components/route-error';
