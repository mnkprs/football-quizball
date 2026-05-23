# TDD Rollout — Risk Inventory

Maps each in-scope file to user-harm behaviors that need characterization tests. Compiled from Step 1 of the TDD rollout plan (`tdd-rollout-plan.md`). Behaviors are flagged as either `[correct]` (test should lock in the current behavior) or `[suspected bug]` (test should be `.skip`'d with a tracked follow-up — do not green-pave).

---

## Plan corrections (paths the original plan got wrong)

The original `tdd-rollout-plan.md` referenced files that do not exist in this codebase. Use the actual paths below in Steps 3–6.

| Plan said | Reality |
|---|---|
| `backend/src/auth/auth.controller.ts` | **Does not exist.** No auth controller — auth is enforced via guards (`auth.guard.ts`, `pro.guard.ts`, `duel-pro.guard.ts`) attached to other controllers. |
| `backend/src/auth/jwt.strategy.ts` | **Does not exist.** Supabase owns the JWT lifecycle. `AuthService.validateToken()` delegates to `supabase.auth.getUser(token)`. There is no local JWT signing or strategy. |
| `backend/src/session/session.service.ts` | Actual file: `backend/src/session/session-store.service.ts` (thin Redis wrapper). |
| `frontend/src/app/guards/*` | Contains only `auth.guard.ts`. |

Effect on Steps 3–6:
- Drop `auth.controller.spec.ts` and `jwt.strategy.spec.ts`. Add `auth.guard.spec.ts` instead.
- Rename target: `session.service.spec.ts` → `session-store.service.spec.ts`.
- Frontend guards spec is a single file.

---

## Backend

### `backend/src/auth/auth.service.ts`

**Surface:** `validateToken(token)`, `getUserFromRequest(req)`, related auth helpers. Delegates token validation to Supabase.

**User-harm behaviors:**
- [correct] `validateToken` returns the user object for a valid Supabase JWT — harm if broken: every authenticated endpoint 401s.
- [correct] `validateToken` returns null/throws for an invalid or expired token — harm if broken: invalid tokens accepted, security hole.
- [correct] Errors from `supabase.auth.getUser` surface as 401 (not 500) — harm if broken: users see misleading error states.

**Mock strategy:** `makeSupabaseMock()` from `backend/test/helpers/supabase.mock.ts` — override `auth.getUser` to return success/failure shapes that match Supabase's real `{ data, error }` envelope.

**Acceptance:** (1) valid-token path returns user. (2) invalid-token path returns null/throws. (3) supabase error → 401-mapped error, not unhandled exception.

---

### `backend/src/auth/auth.guard.ts`

**Surface:** NestJS `CanActivate` guard. Pulls bearer token from request, calls `AuthService.validateToken`, attaches user to request or throws 401.

**User-harm behaviors:**
- [correct] Missing/malformed `Authorization` header → 401, request never reaches the controller.
- [correct] Valid bearer token → `req.user` populated, controller proceeds.
- [correct] Token validation failure → 401, no user state leaks.

**Mock strategy:** Mock `AuthService.validateToken`. Build an `ExecutionContext` test double around a fake request with the appropriate header.

**Acceptance:** (1) absent header → throws UnauthorizedException. (2) valid token → attaches user, returns true. (3) invalid token → throws, does not attach partial state.

---

### `backend/src/session/session-store.service.ts`

**Surface:** Redis-backed session store. Thin wrapper around `RedisService` for game-session state (start/end lifecycle, lock semantics, expiry).

**User-harm behaviors:**
- [correct] Session create writes a key with the expected TTL — harm if broken: sessions never expire (memory leak) or expire instantly (users kicked mid-game).
- [correct] Session lookup returns null for missing keys, parsed object for present keys.
- [correct] Lock acquire blocks concurrent writers; release frees the lock — harm if broken: race conditions on score updates.
- [suspected bug] Anti-replay / dedup: verify by reading the file — if no replay protection exists, this needs explicit follow-up rather than a passing characterization test.

**Mock strategy:** Map-backed `redis.mock.ts` honors lock semantics. Use it instead of mocking `ioredis` directly.

**Acceptance:** (1) create/read roundtrip with TTL. (2) missing key → null. (3) lock contention — second `acquireLock` blocks/fails until release.

---

### `backend/src/game/game.service.ts`

**Surface:** Match orchestration — create, advance, submit answer, override, finish. Coordinates `SessionStore`, `XpService`, `QuestionPool`.

**User-harm behaviors:**
- [correct] `submitAnswer` rejects when `session.status === 'FINISHED'`.
- [correct] Score accumulates monotonically across answers in a session.
- [correct] Finishing a session returns pool to availability and finalizes score.
- [suspected bug] `overrideAnswer` does **not** check `session.status !== 'FINISHED'` (unlike `submitAnswer`). Admin override after FINISHED silently mutates the score and bypasses the pool-return path. **Test should be `.skip`'d + follow-up filed.**
- [suspected bug] `isMathematicallyWon` assumes `doubleBonus = maxCellPoints` — couples to board layout assumptions that are not asserted. Document the assumption explicitly; do not lock it in until verified intentional.

**Mock strategy:** `makeSupabaseMock()` + `redis.mock` for session state; `makeProfile()` factory for the actor; stub `XpService` and `QuestionPool` at their service boundaries.

**Acceptance:** (1) submit on FINISHED → rejected. (2) score accumulates across submissions. (3) override after FINISHED → `.skip`'d test asserting current (buggy) behavior with a `FIXME(tdd-rollout)` comment.

---

### `backend/src/game/game.controller.ts`

**Surface:** HTTP shape over `GameService`. DTO validation, auth-guard wiring, error envelopes.

**User-harm behaviors:**
- [correct] Endpoints reject requests missing required DTO fields with 400 (not 500).
- [correct] Endpoints are guarded by `AuthGuard` — unauthenticated requests get 401.
- [correct] Error envelopes match the project's API response format (consistent shape, no stack traces leaked).

**Mock strategy:** NestJS `Test.createTestingModule` with `GameService` and `AuthService` mocked at the service boundary. `supertest` for HTTP shape assertions if helpful, otherwise direct controller invocation.

**Acceptance:** (1) missing field → 400. (2) no auth → 401. (3) happy path → service called with parsed DTO.

---

### `backend/src/xp/xp.service.ts`

**Surface:** XP grant calls into Supabase RPC `award_xp`, level-up triggers, anti-cheat hooks.

**User-harm behaviors:**
- [suspected bug] `award` passes **no idempotency key** to the RPC. Under HTTP retry / network glitch the same user can be granted XP twice for the same event. The plan (Step 4) explicitly demanded "no double-grant under retry" — confirmed real, not theoretical. **Test should be `.skip`'d asserting the current behavior + `FIXME(tdd-rollout)` follow-up to add the idempotency key.**
- [suspected bug] `award` swallows RPC errors silently and returns zeros — user loses XP with no telemetry surfaced to the caller. Same treatment: `.skip` + follow-up.
- [correct] Level-up trigger fires when accumulated XP crosses a threshold returned by the RPC.
- [correct] Anti-cheat hooks (if present) block grants above a per-window ceiling.

**Mock strategy:** `makeSupabaseMock()` with `rpc('award_xp', ...)` stubbed to return the canned `{ data, error }` shape. Verify the call arguments — that's where idempotency would be passed once fixed.

**Acceptance:** (1) success path returns granted XP + new total. (2) retry-double-grant `.skip`'d test documents the current bug. (3) RPC error swallow `.skip`'d test documents the current bug.

---

## Frontend

### `frontend/src/app/core/auth.service.ts`

**Surface:** Login/logout/refresh via Supabase client. Persists session locally. Provides `freshToken()` to the interceptor.

**User-harm behaviors:**
- [correct] `login` flows (email, Apple, Google) populate `_session()` signal on success.
- [correct] `logout` clears `_session()` and any persisted tokens.
- [correct] `freshToken` returns a valid token from `supabase.auth.getSession()` when the SDK succeeds.
- [suspected bug] `freshToken` — on `getSession()` error, **falls back to the cached (possibly expired) `_session().access_token`**. The interceptor will then ship a stale JWT and the user sees a spurious 401. **`.skip`'d test + follow-up: error path should refresh-or-logout, not return stale.**

**Mock strategy:** `configureStandalone()` from `frontend/src/test-helpers/test-bed.ts`. Mock the Supabase client at the boundary (the service holds the client reference) — don't mock `@supabase/supabase-js` internals.

**Acceptance:** (1) login success → signal populated. (2) logout → signal cleared. (3) `freshToken` happy path. (4) `.skip`'d test: `freshToken` returns cached token on getSession error.

---

### `frontend/src/app/core/auth-token.interceptor.ts`

**Surface:** Angular HttpInterceptor. Attaches `Authorization: Bearer <token>` to outgoing requests, retries once on 401 after refreshing token.

**User-harm behaviors:**
- [correct] Outbound requests get the `Authorization` header populated from `AuthService.freshToken()`.
- [correct] Requests to public endpoints (login, refresh) are not decorated.
- [correct] 401 response → calls refresh, retries the original request **once** (no infinite loop).
- [correct] Second 401 → propagates the error to the caller (no infinite retry).

**Mock strategy:** `HttpTestingController` from `@angular/common/http/testing` for the request flight; mock `AuthService` to control token + refresh behavior.

**Acceptance:** (1) header injection on protected URLs. (2) no header on public URLs. (3) 401-refresh-retry path. (4) second 401 propagates, does not loop.

---

### `frontend/src/app/core/auth-modal.service.ts`

**Surface:** Triggers the auth modal from anywhere in the app. State signal for "modal is open" + open/close methods.

**User-harm behaviors:**
- [correct] `open()` flips the signal, `close()` flips it back.
- [correct] Idempotent: calling `open()` twice doesn't enqueue two modals.

**Mock strategy:** Pure service — no mocks needed.

**Acceptance:** (1) open → signal true. (2) close → signal false. (3) open twice → still single state.

*(Optional spec — add only if Step 5 surfaces it during the auth.service work.)*

---

### `frontend/src/app/guards/auth.guard.ts`

**Surface:** Angular route guard. Allows authenticated routes through, redirects to login (or opens auth modal) when not authenticated.

**User-harm behaviors:**
- [correct] Authenticated user → returns `true`, route activates.
- [correct] Unauthenticated user → returns `UrlTree` redirect (or `false` + side effect).
- [correct] Redirect target preserves intended URL for post-login restore (if the implementation does this — verify before locking in).

**Mock strategy:** `configureStandalone()` with mocked `AuthService` and `Router`. Build a minimal `ActivatedRouteSnapshot` for the guard's input.

**Acceptance:** (1) authenticated → allow. (2) unauthenticated → redirect target asserted. (3) intended-URL preservation locked in or flagged as `[correct]` if intentionally absent.

---

### `frontend/src/app/core/game.store.ts`

**Surface:** Angular signal store. Owns the in-flight game state — current question, score, board state, abandon. Persists to local storage and restores on init.

**User-harm behaviors:**
- [correct] Question advance updates current question signal + clears the answer signal.
- [correct] Score accumulates correctly across submissions.
- [correct] Abandon flow clears active game + storage atomically.
- [correct] Restore from storage on init rehydrates state correctly.
- [suspected bug] `restoreGame` clears `STORAGE_KEY` on **any** failure path — does not distinguish "game expired (24h TTL — correct to clear)" from "network blip (should retry, not destroy)". User can lose an active game from a transient API failure. **`.skip`'d test + follow-up.**

**Mock strategy:** Direct store test — instantiate the store with mocked dependencies. Use `vi.spyOn(localStorage, ...)` or replace with an in-memory shim.

**Acceptance:** (1) advance question. (2) score accumulation. (3) abandon clears state. (4) restore-on-init success path. (5) `.skip`'d test: transient API failure during restore destroys storage.

---

### `frontend/src/app/core/game-timer.ts`

**Surface:** Countdown timer for a question / round. Start, pause, expire callback.

**User-harm behaviors:**
- [correct] `start(ms)` begins counting down at the expected cadence.
- [correct] `pause()` halts the countdown without losing accumulated time.
- [correct] Expire fires the registered callback exactly once.
- [suspected bug] Uses `setInterval` with 1000 ms cadence — drifts under tab/app background. Worst case: timer "runs out" later than intended on suspended tabs. Mitigation is wall-clock anchoring, not interval count. **Document; if intentional, lock in with `[correct]`. If unintended, `.skip` + follow-up.**

**Mock strategy:** `vi.useFakeTimers()` + `vi.advanceTimersByTime(ms)`. **Never use real wall-clock waits in this spec.**

**Acceptance:** (1) start → expire fires after `ms` of fake-advanced time. (2) pause holds the timer. (3) expire callback fires exactly once across `advanceTimersByTime` boundaries.

---

## Helper inventory (verified to exist)

Backend (`backend/test/helpers/`):
- `supabase.mock.ts` — `makeSupabaseMock()` typed factory. `getProStatus` already stubbed.
- `redis.mock.ts` — Map-backed, honors `acquireLock` / `releaseLock`.
- `llm.mock.ts` — deterministic stub.

Backend (`backend/test/factories/`):
- `profile.factory.ts`, `match.factory.ts`, `question.factory.ts` — `makeProfile()`, `makeMatch()`, `makeQuestion()`.

Frontend (`frontend/src/test-helpers/`):
- `test-bed.ts` — `configureStandalone()` one-call setup for router, http, animations, auth stubs.
- `api-mocks.ts` — per-service factories (`makeSoloApiMock()`, etc.).
- `factories.ts` — mirrors backend factory shapes.

---

## Summary of `.skip` follow-ups

Six explicit follow-ups for the `FIXME(tdd-rollout)` queue:

1. `xp.service.ts` — add idempotency key to `award_xp` RPC call.
2. `xp.service.ts` — surface RPC errors to caller instead of returning zeros.
3. `game.service.ts` `overrideAnswer` — add `session.status !== 'FINISHED'` guard.
4. `auth.service.ts` `freshToken` — error path should refresh-or-logout, not return cached stale token.
5. `game.store.ts` `restoreGame` — distinguish expired-game (24h TTL) from transient API failure.
6. `game-timer.ts` — wall-clock-anchored expiry if drift under background tab is unintended.

These are real bugs surfaced by the inventory pass. They should become tracked issues before Wave 2 backfills the corresponding `.skip`'d specs.
