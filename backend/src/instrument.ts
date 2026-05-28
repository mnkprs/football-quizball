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

// Profiling uses a native binary that ships prebuilt per Node major.
// On unsupported Node versions (e.g. very new releases before Sentry
// publishes a prebuild) the require throws MODULE_NOT_FOUND. Catch it
// so the rest of Sentry still works.
let nodeProfilingIntegration:
  | typeof import('@sentry/profiling-node').nodeProfilingIntegration
  | undefined;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ({ nodeProfilingIntegration } = require('@sentry/profiling-node'));
} catch (err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(
    `[sentry] CPU profiler unavailable for this Node version; profiling disabled. (${msg})`,
  );
}

const dsn = process.env['SENTRY_DSN'];

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env['NODE_ENV'] ?? 'development',
    release: process.env['RELEASE_VERSION'],
    sendDefaultPii: true,
    integrations: nodeProfilingIntegration ? [nodeProfilingIntegration()] : [],
    tracesSampleRate: process.env['NODE_ENV'] === 'production' ? 0.1 : 1.0,
    profilesSampleRate: process.env['NODE_ENV'] === 'production' ? 0.1 : 1.0,
  });
}
