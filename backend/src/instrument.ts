/**
 * Sentry instrumentation — MUST be imported as the first statement in
 * `main.ts` so the SDK can patch `http`, `fetch`, and `process.on` hooks
 * before NestJS loads any modules. Anything imported above this line
 * will not be instrumented.
 *
 * Reads `SENTRY_DSN` from the process environment so the value can be
 * rotated per-environment via Railway without rebuilding. No-ops when
 * the env var is unset, which keeps local dev and tests silent.
 */
import * as Sentry from '@sentry/nestjs';
import { nodeProfilingIntegration } from '@sentry/profiling-node';

const dsn = process.env['SENTRY_DSN'];

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env['NODE_ENV'] ?? 'development',
    release: process.env['RELEASE_VERSION'],
    sendDefaultPii: true,
    integrations: [nodeProfilingIntegration()],
    tracesSampleRate: process.env['NODE_ENV'] === 'production' ? 0.1 : 1.0,
    profilesSampleRate: process.env['NODE_ENV'] === 'production' ? 0.1 : 1.0,
    // Drop client-error events (4xx). NestJS `HttpException` exposes
    // `getStatus()`, and any exception with that shape is treated as
    // routed-through-the-filter — duck-typed so this file doesn't have
    // to import `@nestjs/common` (which would defeat the "instrument.ts
    // is the very first import" guarantee).
    //
    // Rationale: without this filter every 404 from a bot probe or
    // typo'd URL becomes a Sentry event and burns the free-tier 5K/mo
    // quota in days. 5xx still flows through.
    beforeSend(event, hint) {
      const ex = hint?.originalException as
        | { getStatus?: () => unknown }
        | null
        | undefined;
      if (ex && typeof ex.getStatus === 'function') {
        const status = ex.getStatus();
        if (typeof status === 'number' && status >= 400 && status < 500) {
          return null;
        }
      }
      return event;
    },
  });
}
