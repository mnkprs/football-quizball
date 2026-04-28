import { Injectable, NgZone } from '@angular/core';
import { Capacitor } from '@capacitor/core';

@Injectable({ providedIn: 'root' })
export class AnalyticsService {
  constructor(private ngZone: NgZone) {}

  // Lazy-loaded so the Firebase Analytics shim stays out of the web bundle.
  // Cache the promise so concurrent calls share a single dynamic import.
  private moduleLoader?: Promise<typeof import('@capacitor-firebase/analytics')>;
  private load(): Promise<typeof import('@capacitor-firebase/analytics')> {
    return (this.moduleLoader ??= import('@capacitor-firebase/analytics'));
  }

  track(event: string, params?: Record<string, unknown>): void {
    if (!Capacitor.isNativePlatform()) return;
    this.ngZone.runOutsideAngular(() => {
      void this.load().then(({ FirebaseAnalytics }) =>
        FirebaseAnalytics.logEvent({ name: event, params: params ?? {} }),
      );
    });
  }

  identify(userId: string): void {
    if (!Capacitor.isNativePlatform()) return;
    void this.load().then(({ FirebaseAnalytics }) => FirebaseAnalytics.setUserId({ userId }));
  }

  reset(): void {
    if (!Capacitor.isNativePlatform()) return;
    void this.load().then(({ FirebaseAnalytics }) => FirebaseAnalytics.resetAnalyticsData());
  }
}
