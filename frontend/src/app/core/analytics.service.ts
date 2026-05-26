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

  // True once we've logged the "native bridge missing FirebaseAnalytics" warning
  // for this session. Prevents Xcode/logcat spam when a build is out-of-sync —
  // every login/logout would otherwise emit a duplicate UNIMPLEMENTED line
  // (see app.ts comment around the identify/reset calls).
  private bridgeMissingWarned = false;

  // Returns true when we should actually attempt a plugin call. On web the
  // service has always been a no-op. On native, we additionally require the
  // FirebaseAnalytics plugin to be visible to the Capacitor bridge —
  // otherwise `registerPlugin`'s proxy silently falls back to the web shim,
  // whose `resetAnalyticsData()` throws CapacitorException{code:'UNIMPLEMENTED'}.
  private canDispatch(): boolean {
    if (!Capacitor.isNativePlatform()) return false;
    // Defensive: `isPluginAvailable` is part of the native bridge surface and
    // can be absent in partially-polyfilled environments (e.g. jsdom test
    // shims that expose Capacitor without the full plugin registry). Treat a
    // missing method as "plugin not available" rather than crashing.
    if (typeof Capacitor.isPluginAvailable === 'function' && Capacitor.isPluginAvailable('FirebaseAnalytics')) return true;
    if (!this.bridgeMissingWarned) {
      this.bridgeMissingWarned = true;
      const platform = Capacitor.getPlatform();
      console.warn(
        `[AnalyticsService] FirebaseAnalytics plugin not registered with the native bridge on ${platform} — ` +
          `analytics calls will be dropped this session. Run \`npx cap sync ${platform}\` and rebuild.`,
      );
    }
    return false;
  }

  /**
   * Fire-and-forget tracking — never throws to callers and never leaves an
   * unhandled rejection if the dynamic import fails (e.g. chunk-load
   * network blip).
   */
  private fireAndForget(method: string, fn: (mod: typeof import('@capacitor-firebase/analytics')) => unknown): void {
    void this.load()
      .then(fn)
      .catch((err) => console.warn(`[AnalyticsService] ${method} failed:`, err));
  }

  track(event: string, params?: Record<string, unknown>): void {
    if (!this.canDispatch()) return;
    this.ngZone.runOutsideAngular(() => {
      this.fireAndForget('track', ({ FirebaseAnalytics }) =>
        FirebaseAnalytics.logEvent({ name: event, params: params ?? {} }),
      );
    });
  }

  identify(userId: string): void {
    if (!this.canDispatch()) return;
    this.fireAndForget('identify', ({ FirebaseAnalytics }) => FirebaseAnalytics.setUserId({ userId }));
  }

  reset(): void {
    if (!this.canDispatch()) return;
    this.fireAndForget('reset', ({ FirebaseAnalytics }) => FirebaseAnalytics.resetAnalyticsData());
  }
}
