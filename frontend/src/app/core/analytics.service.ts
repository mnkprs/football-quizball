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

  /**
   * Fire-and-forget tracking — never throws to callers and never leaves an
   * unhandled rejection if the dynamic import fails (e.g. chunk-load
   * network blip). Original eager-import behaviour also silently no-op'd
   * on web (Capacitor.isNativePlatform() guard), so silent failure here is
   * consistent with prior semantics; we surface a single console.warn so
   * native chunk-load problems don't go completely invisible in dev.
   */
  private fireAndForget(method: string, fn: (mod: typeof import('@capacitor-firebase/analytics')) => unknown): void {
    void this.load()
      .then(fn)
      .catch((err) => console.warn(`[AnalyticsService] ${method} failed:`, err));
  }

  track(event: string, params?: Record<string, unknown>): void {
    if (!Capacitor.isNativePlatform()) return;
    this.ngZone.runOutsideAngular(() => {
      this.fireAndForget('track', ({ FirebaseAnalytics }) =>
        FirebaseAnalytics.logEvent({ name: event, params: params ?? {} }),
      );
    });
  }

  identify(userId: string): void {
    if (!Capacitor.isNativePlatform()) return;
    this.fireAndForget('identify', ({ FirebaseAnalytics }) => FirebaseAnalytics.setUserId({ userId }));
  }

  reset(): void {
    if (!Capacitor.isNativePlatform()) return;
    this.fireAndForget('reset', ({ FirebaseAnalytics }) => FirebaseAnalytics.resetAnalyticsData());
  }
}
