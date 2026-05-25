# Test Coverage Gap Remediation Plan

**Date**: 2026-05-25
**Scope**: Backend (NestJS, TypeScript) + Frontend (Angular, TypeScript)
**Excluded**: Battle Royale, Bot module (deferred)

---

## Step 1 — AppModule DI-wiring smoke test

**Intent**: Add `backend/test/di-wiring.e2e-spec.ts` that bootstraps the real `AppModule` via `Test.createTestingModule({ imports: [AppModule] }).compile()` with **no guard overrides**, then asserts every controller's guards resolve from the real DI container. This is the cross-cutting fix for the PR #235 outage class (module forgets `AuthModule` import → unit tests pass, app crashes on boot). Single highest-leverage test in the repo.
**Tags**: test
**Acceptance**: Spec compiles AppModule with zero mocked providers; spec walks every Controller via DiscoveryService and asserts guard metadata resolves; spec fails when a module's guard dep is removed (verified by deliberate regression).
**Out of scope**: per-route business logic assertions.

---

## Step 2 — Subscription / IAP webhook hardening

**Intent**: Webhook endpoints `apple-notification` and `google-notification` in `backend/src/subscription/subscription.controller.ts` have no `@UseGuards` and rely solely on JWS verification. Add integration coverage for: invalid/missing JWS, replayed notifications, missing claims, subscription transitions (trial→paid, refund, expiry, billing-retry). Money path; existing specs are thin on edge cases.
**Tags**: impl, security
**Acceptance**: All four webhook failure modes return correct status without granting entitlement; replayed notification is idempotent; one happy-path end-to-end entitlement flow (purchase → validate → Pro flag set) covered.
**Out of scope**: frontend IAP UI changes.

---

## Step 3 — Admin controller authorization metadata test

**Intent**: `backend/src/admin/admin.controller.ts` has 33 destructive routes (e.g. `grant-pro`, `reset-elo`, `delete-by-version`, `cleanup-questions`). Add a unit spec that uses metadata reflection (same technique as `game.controller.spec.ts`'s AuthGuard enforcement block) to assert every method carries `@UseGuards(AdminApiKeyGuard)`. Plus one integration test hitting a route without the key to confirm a real 401.
**Tags**: security, review
**Acceptance**: Reflection test enumerates every method on AdminController and asserts AdminApiKeyGuard present; removing a guard from any method makes the test fail; integration 401 verified end-to-end.
**Out of scope**: rewriting existing admin delegation specs.

---

## Step 4 — Auth service / guard edge-case audit

**Intent**: Audit existing `backend/src/auth/auth.service.spec.ts` and `auth.guard.spec.ts` for coverage gaps: expired JWT, malformed token, Supabase outage (must fail-closed), user_id mismatch between token and request body. Fill only the specific gaps.
**Tags**: review, security
**Acceptance**: Each of the four edge cases above has a named test; coverage delta reported; no rewrite of passing tests.
**Out of scope**: changes to AuthService implementation.

---

## Step 5 — Reports controller guard triage

**Intent**: `backend/src/reports/reports.controller.ts` `@Post('problem')` has no `@UseGuards`. Anonymous write to DB, only rate-limited by `UserThrottlerGuard` (keyed by user id → single shared bucket for anonymous → trivial DoS). Decide intentional vs. bug; if intentional, add abuse-resistance tests (payload size limits, schema validation, content sanitization). If unintentional, add the guard.
**Tags**: security, review
**Acceptance**: Decision recorded in spec file comment; if intentional, size/schema/sanitization tests added; if bug, guard added with spec coverage.
**Out of scope**: redesigning the rate-limiter.

---

## Step 6 — Onboarding controller audit

**Intent**: `backend/src/onboarding/onboarding.controller.ts` `@Get('questions')` is unauthenticated (pre-signup). Confirm response does not leak admin-only data; audit any `POST` mutation routes are guarded. Read existing `onboarding.controller.spec.ts` and `onboarding.service.spec.ts` — fill gaps, do not rebuild.
**Tags**: security, review
**Acceptance**: Spec asserts response shape contains no admin fields; every mutation route has guard assertion via metadata reflection.
**Out of scope**: changing the onboarding question schema.

---

## Step 7 — Online-game backend service + frontend store coverage

**Intent**: `backend/src/online-game/online-game.service.ts` and `online-game-runner.service.ts` have specs — verify they cover invite-code spoofing and host-reassignment races (same pattern duel had pre-PR #233). Then add new frontend specs for `frontend/src/app/features/online-play/online-game.store.ts` and the `online-play.ts` lifecycle component, which currently have zero coverage.
**Tags**: impl, test
**Acceptance**: Backend gaps closed (named race tests); frontend store spec covers all reducers/effects; lifecycle component spec covers join/leave/disconnect flows.
**Out of scope**: backend API surface changes.

---

## Step 8 — Solo + ELO branch coverage audit

**Intent**: Audit `backend/src/solo/solo.service.spec.ts`, `elo.service.spec.ts`, `solo-question.generator.spec.ts` for branch coverage of: forfeit, disconnect mid-game, double-submit, max/min rating clamps. Confirm AntiCheatModule rejection path is exercised in an integration test (not overridden).
**Tags**: review
**Acceptance**: Each named edge case has a test; one integration test with real `AntiCheatModule` triggers a rejection path.
**Out of scope**: ELO formula tuning.

---

## Step 9 — Profile service audit

**Intent**: `backend/src/profile/profile.service.ts` and `username-moderation.spec.ts` already have strong coverage. Quick audit only: confirm username collision under concurrent claim and country update auth are tested.
**Tags**: review
**Acceptance**: Concurrent-claim test exists or is added; country-update auth assertion exists or is added.
**Out of scope**: rewriting any passing test.

---

## Step 10 — Frontend `duel-play.ts` component spec

**Intent**: `frontend/src/app/features/duel/duel-play.ts` is ~600 LOC with **zero coverage** — explicitly flagged as the single biggest gap in `docs/testing/duel-coverage-baseline.md`. Add an Angular TestBed/Vitest component spec covering: question render, timer behavior, answer submit, opponent disconnect overlay, end-screen routing.
**Tags**: impl, test
**Acceptance**: Coverage on duel-play.ts ≥ 70% lines; all five flows above have a named test; spec runs in under 5s.
**Out of scope**: refactoring duel-play.ts itself.

---

## Step 11 — Frontend core game flow component specs

**Intent**: Add component specs for `frontend/src/app/features/game/game.ts`, `features/question/question.ts`, `features/question/result.ts`, `features/results/results.ts`, `features/board/board.ts`. The store has `game.store.spec.ts` but no consumer has coverage. Tests should focus on: rendering against store states, navigation, lifeline interactions, double-down.
**Tags**: impl, test
**Acceptance**: Each of the five files has its own `.spec.ts`; lifeline + double-down interactions covered in question/result specs; navigation assertions for game.ts and results.ts.
**Out of scope**: any component refactoring.

---

## Step 12 — Match-history authorization audit

**Intent**: Audit `backend/src/match-history/match-history.service.spec.ts` for pagination correctness and cross-user authorization (a user must not read another user's history). Low-likelihood but high-impact leak path.
**Tags**: security, review
**Acceptance**: Cross-user read attempt test exists and rejects; pagination boundary test (first page, last page, empty page) exists.
**Out of scope**: pagination API redesign.

---

## Step 13 — Push notifications audit

**Intent**: Audit `backend/src/push/push.service.spec.ts` and `frontend/.../push-notifications.service.spec.ts` for: token registration, dedup on re-register, unregister on logout. Failure degrades gracefully — non-blocking.
**Tags**: review
**Acceptance**: Three named tests above exist or are added.
**Out of scope**: notification template changes.

---

## Step 14 — In-app notifications duel fan-out

**Intent**: Add coverage to `backend/src/notifications/notifications.service.spec.ts` for the duel-result fan-out dispatch (flagged untested in duel coverage baseline).
**Tags**: test
**Acceptance**: A test triggers duel result, verifies notification dispatch to both players with correct payload.
**Out of scope**: notification persistence schema.

---

## Step 15 — Leaderboard service + frontend page

**Intent**: `backend/src/leaderboard/leaderboard.service.ts` has no `.spec.ts` (only controller spec). Add service-level unit tests for ranking math, tiebreak ordering, and pagination. Frontend `leaderboard.ts` page (not the `lb-section` sub-component) also has no spec — add a component spec.
**Tags**: impl, test
**Acceptance**: Service spec covers ranking math + ties + pagination; frontend page spec covers tab switching and empty/loading states.
**Out of scope**: leaderboard caching layer.

---

## Step 16 — Achievements unlock branches + notification dispatch

**Intent**: Audit `backend/src/achievements/achievements.service.spec.ts` for per-unlock-condition branch coverage; add the missing achievement-unlocked notification dispatch test (flagged in duel coverage baseline).
**Tags**: review, test
**Acceptance**: Every unlock condition has at least one happy-path and one near-miss test; notification dispatch test exists.
**Out of scope**: adding new achievements.

---

## Step 17 — Daily challenge generation audit

**Intent**: Audit `backend/src/daily/today.generator.spec.ts`, `daily.service.spec.ts`, `daily.controller.spec.ts` for: same-day idempotency, timezone handling, regeneration on LLM failure.
**Tags**: review
**Acceptance**: Three named tests above exist or are added.
**Out of scope**: daily challenge UI.

---

## Step 18 — Mayhem mode audit

**Intent**: Audit `backend/src/mayhem/*.spec.ts` for branch coverage on session lifecycle (start, mid-game disconnect, finalize).
**Tags**: review
**Acceptance**: Coverage report shows ≥ 80% on mayhem service + mayhem-session service.
**Out of scope**: mayhem rules tuning.

---

## Step 19 — News mode frontend component spec

**Intent**: Backend `news.service.spec.ts` exists. Add a component spec for `frontend/src/app/features/news-mode/news-mode.ts`.
**Tags**: impl, test
**Acceptance**: Component renders news items from store; selection and submit interactions covered.
**Out of scope**: news ingestion pipeline.

---

## Step 20 — Logo quiz frontend component spec

**Intent**: Backend specs solid. Add `frontend/src/app/features/logo-quiz/logo-quiz.ts` component spec.
**Tags**: impl, test
**Acceptance**: Quiz round flow covered (logo render → guess → reveal → next).
**Out of scope**: logo asset pipeline.

---

## Step 21 — Frontend solo component spec

**Intent**: Add component spec for `frontend/src/app/features/solo/solo.ts`. Core single-player surface, no spec today.
**Tags**: impl, test
**Acceptance**: Solo start, in-round, end flow covered.
**Out of scope**: solo backend changes.

---

## Step 22 — Frontend onboarding + login component specs

**Intent**: Add component specs for `frontend/src/app/features/onboarding/onboarding.ts` and `features/login/login.ts`. First-touch UX — regressions here block all new users.
**Tags**: impl, test
**Acceptance**: Onboarding step navigation and field validation covered; login happy-path and validation-error path covered; one Playwright E2E happy-path through onboarding → first solo game.
**Out of scope**: auth provider integration changes.
