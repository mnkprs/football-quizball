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

const isProd = process.env['NODE_ENV'] === 'production';

/**
 * Env-overridable sample rate. Outside production we always sample fully —
 * local volume is trivial and full traces are what make dev useful. In
 * production the value can be raised at runtime (Railway env var) during an
 * investigation without a redeploy. Out-of-range or unparseable values fall
 * back to the default rather than silently disabling or maxing sampling.
 */
function sampleRate(envVar: string, prodDefault: number): number {
  if (!isProd) return 1.0;
  const raw = process.env[envVar];
  if (raw === undefined) return prodDefault;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1
    ? parsed
    : prodDefault;
}

const dsn = process.env['SENTRY_DSN'];

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env['NODE_ENV'] ?? 'development',
    release: process.env['RELEASE_VERSION'],
    sendDefaultPii: true,
    integrations: nodeProfilingIntegration ? [nodeProfilingIntegration()] : [],
    // Production sample rates are deliberately low and env-overridable.
    //
    // 0.1 was fine at ~4 WAU and ruinous at launch volume: at 1,500 req/s it
    // is ~13M sampled transactions/day, and the CPU profiler adds real
    // overhead on the hot path for every sampled request. Start at 1%/0.1%
    // and raise SENTRY_TRACES_SAMPLE_RATE temporarily when investigating.
    tracesSampleRate: sampleRate('SENTRY_TRACES_SAMPLE_RATE', 0.01),
    profilesSampleRate: sampleRate('SENTRY_PROFILES_SAMPLE_RATE', 0.001),
  });
}
