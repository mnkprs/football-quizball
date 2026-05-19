# Testing — StepOver

How we test on this codebase. Read this once when you start writing tests; reference the cheatsheet when you forget the invocation.

---

## TL;DR

| Stack | Runner | Command | Where specs live |
|---|---|---|---|
| Frontend (Angular 20) | **Vitest** via `@analogjs/vitest-angular` | `cd frontend && npm test` | `frontend/src/**/*.spec.ts` |
| Backend (NestJS 11) | **Jest 30** | `cd backend && npm test` | `backend/src/**/*.spec.ts` + `backend/test/**/*.spec.ts` |
| E2E | Playwright (frontend) | `cd frontend && npm run test:e2e` | `frontend/e2e/**/*.spec.ts` |

---

## Frontend (Vitest)

```bash
cd frontend
npm test              # run once (CI mode)
npm run test:watch    # watch mode
npm run test:ui       # browser UI explorer
npm run test:ci       # one-shot + coverage
```

**Config**: `frontend/vitest.config.ts` (Angular plugin + jsdom + globals on).
**Setup**: `frontend/src/test-setup.ts` (loads zone.js, initializes TestBed via `@analogjs/vitest-angular/setup-testbed`).

**Run a single spec**:

```bash
npx vitest run src/app/features/landing/landing.spec.ts
```

**Helpers** live under `frontend/src/test-helpers/`:

- `test-bed.ts` — `configureStandalone()` provides router, http, animations, auth stubs in one call.
- `api-mocks.ts` — `makeSoloApiMock()`, `makeDuelApiMock()`, etc. for every service in `src/app/core/`.
- `factories.ts` — `makeProfile()`, `makeMatch()`, `makeQuestion()`.

**Coming from Jasmine?** The 12 specs that lived here under Karma have already been converted. The mechanical swaps:

| Jasmine | Vitest |
|---|---|
| `jasmine.createSpyObj('X', ['m'])` | `{ m: vi.fn() }` (just a typed plain object) |
| `jasmine.createSpy('name')` | `vi.fn()` |
| `spy.and.returnValue(v)` | `spy.mockReturnValue(v)` |
| `spy.and.callThrough()` | `vi.spyOn(obj, 'm')` |
| `jasmine.any(X)` | `expect.any(X)` |
| `jasmine.objectContaining(o)` | `expect.objectContaining(o)` |
| `jasmine.SpyObj<T>` | typed local interface |

`describe / it / expect / beforeEach` are unchanged — vitest exposes them as globals via `globals: true`.

---

## Backend (Jest)

```bash
cd backend
npm test              # all unit specs
npm run test:watch    # watch mode
npm run test:cov      # one-shot + coverage
npm run test:ci       # CI mode (--runInBand --ci --coverage)
npm run test:e2e      # E2E via test/jest-e2e.json
```

**Config**: `backend/jest.config.ts` (extracted out of `package.json` in May 2026 baseline pass).
**Global setup**: `backend/test/setup.ts` stubs the env vars `ConfigService` reads at module-init time (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `REDIS_URL`, `GEMINI_MODEL`, `JWT_SECRET`, …). You never need a real `.env` to run unit tests.

**Run a single spec**:

```bash
npx jest --testPathPatterns="solo/elo.service"
```

**Helpers** live under `backend/test/helpers/`:

- `supabase.mock.ts` — `makeSupabaseMock()` returns a typed `Partial<SupabaseService>` with `jest.fn()` per method our services actually call. Override only what your spec exercises.
- `redis.mock.ts` — in-memory `Map`-backed `RedisService` stub. Honors `acquireLock` / `releaseLock` semantics.
- `llm.mock.ts` — deterministic `LlmService` stub returning canned structured JSON.

**Factories** live under `backend/test/factories/`:

- `profile.factory.ts` → `makeProfile()`
- `match.factory.ts` → `makeMatch()`
- `question.factory.ts` → `makeQuestion()`

The frontend factories mirror these shapes — same `id` defaults, same field names — so a single profile flows from a backend spec into a frontend spec without translation.

---

## What to mock vs. what not to

**Mock at the service boundary, not at the HTTP / Supabase client.**

The backend `SupabaseService` is 1,663 lines with 80+ methods. Don't mock `@supabase/supabase-js` — mock `SupabaseService` itself via `makeSupabaseMock()`. The same applies to the frontend: mock `SoloApiService`, don't mock `HttpClient`.

**Mock everything external by default.** This baseline does not include an integration tier — no real Supabase, no real Redis, no real LLM, no real network. If a spec needs a real DB to verify behavior (cascading deletes, CAS race conditions, RPC return shapes), open a follow-up to add a Supabase staging tier; do not reach for the real client in a unit spec.

**Don't mock pure functions.** ELO math, fuzzy matching, prompt builders — call them directly with fixture inputs and assert outputs.

---

## Conventions

1. **Arrange / Act / Assert** structure. Empty line between phases.
2. **One assertion subject per `it`.** Multiple `expect()` calls are fine; multiple unrelated concerns are not.
3. **Descriptive names.** `it('returns empty array when no markets match query')` beats `it('works')`.
4. **No file-level mutable state shared across `it` blocks.** Use `beforeEach` to reset.
5. **Match real shapes.** If a service returns `{ data, error }`, your mock must too — drift will silently pass.
6. **Don't test framework code.** Don't write a spec that asserts Angular's `signal()` reacts to changes. Test *your* logic.

---

## CI

`.github/workflows/ci.yml` runs four jobs on every PR and `push` to `main`:

- `backend-build` — `npm run build`
- `backend-test` — `npm run test:ci` (initially non-blocking — see comment in workflow)
- `frontend-build` — `npm run build -- --configuration production`
- `frontend-test` — `npm run test:ci` (initially non-blocking)

The `-test` jobs are non-blocking during the baseline rollout. Once the gate runs green for a week, flip `continue-on-error: false` and promote them to required checks in branch protection.

---

## Coverage

The baseline ships with **permissive thresholds (0)**. The intent isn't to skip coverage — it's to avoid kneecapping in-flight PRs while we backfill tests across the existing 224 frontend modules and 59 backend services.

Ratcheting plan (separate PRs):

1. Pick a slice (e.g., `backend/src/solo/`).
2. Raise its directory threshold to a real number (start with what it already hits).
3. New PRs touching that slice must keep coverage at or above that number.
4. Repeat per slice. Don't try to set a global 80% threshold day one — that's how thresholds get disabled.

---

## Out of scope for this baseline (follow-ups)

- Backfilling tests for existing services / components.
- Real Supabase staging integration tier.
- Promoting CI to blocking.
- Coverage threshold ratcheting (see above).
- Playwright expansion beyond the existing queue-widget spec.
- Snapshot testing strategy (Vitest supports it via `@analogjs/vitest-angular/setup-snapshots`; not wired yet).
