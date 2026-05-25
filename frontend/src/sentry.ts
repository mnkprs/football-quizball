import * as Sentry from '@sentry/angular';

import { environment } from './environments/environment';

/**
 * Bootstraps Sentry for the browser/Capacitor runtime.
 *
 * Called from `main.ts` BEFORE `bootstrapApplication` so the SDK can patch
 * `fetch`/`XHR` and install global handlers before Angular wires its zone.
 *
 * No-ops when `environment.sentryDsn` is empty so dev, tests, and any
 * misconfigured build silently skip Sentry instead of crashing on init.
 */
export function initSentry(): void {
  if (!environment.sentryDsn) return;

  Sentry.init({
    dsn: environment.sentryDsn,
    environment: environment.production ? 'production' : 'development',
    release: environment.appVersion,
    sendDefaultPii: true,
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.replayIntegration(),
    ],
    tracesSampleRate: environment.production ? 0.1 : 1.0,
    // Errors-only replay: never record idle sessions, always record the
    // 30s window leading up to an error. Keeps replay quota predictable
    // and minimises the privacy surface vs. session-sampled replay.
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 1.0,
  });
}
