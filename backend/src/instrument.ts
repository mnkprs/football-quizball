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
  });
}
