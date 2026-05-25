# Sentry Setup — Step-by-Step

Scaffolding is prepared as documentation rather than pre-installed deps so it doesn't risk breaking the current build. Follow these steps when you're ready to wire Sentry (≈15 min).

> **Why deferred:** Adding `@sentry/nestjs` and `@sentry/angular` imports into code that isn't installed yet would break the build. This doc lets you enable Sentry atomically in one session.

---

## 1. Create a Sentry account

- Go to https://sentry.io/signup/
- Create an org (free tier allows 5K errors/month — enough for early launch)
- Create **two projects**:
  - `stepovr-backend` — platform: Node.js / NestJS
  - `stepovr-frontend` — platform: Angular
- Copy both DSNs.

## 2. Install dependencies

```bash
cd backend && npm install --save @sentry/nestjs @sentry/profiling-node
cd ../frontend && npm install --save @sentry/angular
```

## 3. Backend wiring

### Create `backend/src/sentry.ts`

```ts
import * as Sentry from '@sentry/nestjs';
import { nodeProfilingIntegration } from '@sentry/profiling-node';

export function initSentry(): void {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return;

  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV ?? 'development',
    release: process.env.RELEASE_VERSION,
    tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 1.0,
    profilesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 1.0,
    integrations: [nodeProfilingIntegration()],
  });
}
```

### Wire into `backend/src/main.ts`

Add the import at the **top of the file** (must be before NestJS imports so Sentry instruments them):

```ts
import './sentry'; // must be first
import { initSentry } from './sentry';
initSentry();
// ... existing imports
```

Register the filter in `app.module.ts`:

```ts
import { SentryGlobalFilter } from '@sentry/nestjs/setup';
import { APP_FILTER } from '@nestjs/core';

@Module({
  providers: [
    { provide: APP_FILTER, useClass: SentryGlobalFilter }, // ADD THIS FIRST
    { provide: APP_FILTER, useClass: AllExceptionsFilter }, // existing
  ],
})
```

## 4. Frontend wiring

> **Shipped 2026-05-26** in `feat/sentry-frontend-wiring`. Files referenced
> below exist on disk — this section is the maintenance reference, not a
> set of steps to redo. Open a fresh PR if you change the wiring.

### `frontend/src/sentry.ts`

`initSentry()` is invoked from `main.ts` before `bootstrapApplication`.
Empty DSN → silent no-op (dev, tests, misconfigured builds).

Config notes:
- `sendDefaultPii: true` — sends IP + request headers. Already covered by
  the existing analytics privacy declaration; revisit if Apple privacy
  nutrition labels narrow.
- `replayIntegration` with `replaysSessionSampleRate: 0` +
  `replaysOnErrorSampleRate: 1.0` — errors-only replay, no idle recording.
  Predictable replay quota, minimal privacy surface.
- `tracesSampleRate: 0.1` in prod, `1.0` in dev.

### `frontend/src/environments/environment*.ts`

`sentryDsn` is a public client identifier (designed to ship in JS bundles),
committed to `environment.prod.ts` next to `supabaseAnonKey`. Empty in
`environment.ts` so local dev stays out of the Sentry project.

### `frontend/src/main.ts`

```ts
import { initSentry } from './sentry';
initSentry();
bootstrapApplication(App, appConfig).catch(...);
```

### `frontend/src/app/app.config.ts`

We keep `GlobalErrorHandler` registered (it ships to Crashlytics on
native) and chain Sentry inside it via `Sentry.captureException` —
**do not** replace it with `Sentry.createErrorHandler()` or you lose the
mobile crash pipeline. Router tracing is wired separately:

```ts
{ provide: Sentry.TraceService, deps: [Router] },
provideAppInitializer(() => { inject(Sentry.TraceService); }),
```

### `frontend/src/app/core/global-error-handler.ts`

`handleError` now calls both `crashlytics.recordException` and
`Sentry.captureException`. Both no-op gracefully when their respective
SDK isn't initialised — failures stay independent.

### Not yet shipped — source-map upload

`@sentry/wizard -i sourcemaps` would patch `angular.json` to upload
source maps during build. Skipped in this PR because it requires a
`SENTRY_AUTH_TOKEN` repo secret + interactive wizard run. Until done,
stack traces in Sentry will reference minified bundle names. Track as a
follow-up under P2-3.

## 5. Env vars

### Railway backend

- `SENTRY_DSN=https://xxxxx@o000000.ingest.us.sentry.io/0000000`
- `RELEASE_VERSION=0.7.3.1` (optional but recommended)

### Vercel frontend

- The frontend DSN is **public** (safe to ship in the bundle) but put it in `environment.prod.ts` rather than as an env var so it's compiled in.

## 6. Verify

After deploy, trigger a test error:

```bash
curl https://football-quizball-production.up.railway.app/api/sentry-test
```

Add this temporary endpoint to confirm:

```ts
@Get('/api/sentry-test')
testSentry(): never {
  throw new Error('Sentry backend test');
}
```

Delete it after you see the event land in Sentry.

## Cost check

- Free tier: 5K errors/month, 10K transactions/month
- At 400 concurrent users, realistic errors ≈ 500–2000/mo — well within free
- If you cross the limit, the cheapest paid plan is $26/mo (50K errors)
