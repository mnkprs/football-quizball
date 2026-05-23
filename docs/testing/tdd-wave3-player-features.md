# TDD Wave 3 — Player-Feature Characterization Backfill

**Scope:** Backfill characterization specs for every untested player-facing surface, excluding bot infrastructure and admin/internal tooling.
**Builds on:** Wave 1 + 2 (PR #200/#201 + commit 08205d3 + bug-fix commit 48acb92).
**Method:** Same characterization-first pattern as Wave 2 — lock current behavior with passing tests, `.skip` anything that smells wrong with a tracked `FIXME(tdd-wave3)` + GH issue.

## Out-of-scope (already covered or intentionally deferred)

- `bot/*` runners and matchmaker — not player-facing, deferred to a separate wave.
- `admin/*`, `analytics/*` reporting, `llm/*`, `football-api/*`, `cache/*`, `supabase/*`, `redis/*` — infra glue, lower user-harm payoff.
- `questions/generators/*`, `questions/validators/*`, `questions/diversity/*`, `questions/steering/*` — content pipeline, separate Wave 4 target.
- `common/throttler/*`, `common/anti-cheat/*`, `common/filters/*`, `common/guards/admin-api-key.guard` — partly covered; treat as separate cross-cutting wave.

## Wave 3 status

| Step | Status | Deliverable |
|---|---|---|
| 1 — Entitlement guards | Pending | `pro.guard.spec.ts`, `duel-pro.guard.spec.ts`, `core/pro.service.spec.ts` |
| 2 — Real-time PvP backend | Pending | `online-game`, `duel`, `battle-royale`, `blitz` controller + service specs |
| 3 — Content-mode backend | Pending | `daily`, `mayhem`, `news`, `solo` controller + service specs |
| 4 — Profile + social backend | Pending | `profile`, `leaderboard`, `match-history`, `achievements`, `reports` specs |
| 5 — Onboarding + delivery backend | Pending | `onboarding`, `config`, `notifications`, `push` controller specs |
| 6 — Frontend core service wave | Pending | 10 highest-harm `frontend/src/app/core/*` services |

---

## Step 1 — Entitlement guards (Pro / Duel-Pro)

Lock current Pro and Duel-Pro entitlement behavior with characterization specs covering both the backend NestJS guards and the frontend client-side entitlement cache. Highest-harm surface — bugs here either let free users bypass paywalls or block paying users from features they bought.

**In-scope files:**
- `backend/src/auth/pro.guard.ts`
- `backend/src/auth/duel-pro.guard.ts`
- `frontend/src/app/core/pro.service.ts`

**Acceptance:**
- Each guard: spec covers (a) non-pro user -> ForbiddenException, (b) pro user -> passes, (c) missing/invalid entitlement metadata -> ForbiddenException (not 500).
- `pro.service`: spec covers cache hit, cache miss -> refresh, expiry -> refresh, network failure -> safe-default behavior.
- Any anomaly that smells like a bug is `.skip`'d with `FIXME(tdd-wave3)` + GH issue filed.

**Out of scope:** Cross-tenant entitlement sharing; family-plan inheritance.

---

## Step 2 — Real-time PvP backend

Characterize the four real-time PvP modes' HTTP shape and service-level state transitions. These run live in production with zero spec coverage.

**In-scope files:**
- `backend/src/online-game/online-game.controller.ts`, `online-game.service.ts`
- `backend/src/duel/duel.controller.ts` (duel.service.spec.ts already exists - augment if gaps found)
- `backend/src/battle-royale/battle-royale.controller.ts`, `battle-royale.service.ts`
- `backend/src/blitz/blitz.controller.ts`, `blitz.service.ts`

**Acceptance:**
- Each controller: auth-guard decorator presence test (mirrors #212 pattern), DTO rejection on missing fields -> 400, success path returns expected envelope.
- Each service: lifecycle state transitions (create -> join -> start -> finish), idempotency on retry, FINISHED-session guards on mutation endpoints.
- New `.skip`s become GH issues; any auth-guard hole is treated as CRITICAL.

**Out of scope:** Matchmaking algorithm tuning; ELO recalibration.

---

## Step 3 — Content-mode backend (Daily / Mayhem / News / Solo)

Lock content-delivery mode behavior. Silent breakage here = empty UI for every player on that mode.

**In-scope files:**
- `backend/src/daily/daily.controller.ts`, `daily.service.ts` (today.generator.spec.ts already exists)
- `backend/src/mayhem/mayhem.controller.ts`, `mayhem.service.ts`, `mayhem-session.service.ts`
- `backend/src/news/news.controller.ts`, `news.service.ts`
- `backend/src/solo/solo.controller.ts`, `solo.service.ts` (elo.service.spec.ts + solo-question.generator.spec.ts already exist)

**Acceptance:**
- Each controller: auth-guard presence, DTO validation, success envelope shape.
- Each service: today's-content selection determinism (same-day -> same-content), pool exhaustion handling, error-path returns 5xx with logged context (not silent empty array).

**Out of scope:** Question generator internals (Wave 4 target).

---

## Step 4 — Profile + social backend

Characterize profile, leaderboard, match-history, achievements, and reports HTTP surfaces.

**In-scope files:**
- `backend/src/profile/profile.controller.ts`, `profile.service.ts`
- `backend/src/leaderboard/leaderboard.controller.ts`
- `backend/src/match-history/match-history.controller.ts` (match-history.service.spec.ts already exists)
- `backend/src/achievements/achievements.controller.ts` (achievements.service.spec.ts already exists)
- `backend/src/reports/reports.controller.ts`, `reports.service.ts`

**Acceptance:**
- Each controller: auth-guard presence, pagination/limit enforcement on list endpoints, no PII leakage in error envelopes.
- `reports.service`: rate-limiting on report submission, deduplication of duplicate reports from same reporter.
- Any unguarded mutating endpoint -> CRITICAL `.skip` + issue.

**Out of scope:** Anti-cheat anomaly flag logic (already covered).

---

## Step 5 — Onboarding + delivery backend

Characterize first-run onboarding, remote config gate, and notification/push delivery shapes. Push controller covers today's #202 rolling-window work that landed without controller-level specs.

**In-scope files:**
- `backend/src/onboarding/onboarding.controller.ts`, `onboarding.service.ts`
- `backend/src/config/config.controller.ts`
- `backend/src/notifications/notifications.controller.ts` (notifications.service.spec.ts already exists)
- `backend/src/push/push.controller.ts` (push.service.spec.ts already exists)

**Acceptance:**
- Onboarding: idempotent on retry (re-running setup doesn't double-create profile rows).
- Config: response shape is stable across versions (clients depend on field presence); auth-optional behavior verified.
- Notifications/push controllers: auth-guard presence; rolling-window counter from #202 exposed and asserted.

**Out of scope:** Push provider SDK internals (APNs/FCM).

---

## Step 6 — Frontend core service wave

Spec the highest-harm `frontend/src/app/core/*` services. Skip presentational components - covered by visual regression later.

**In-scope files:**
- `frontend/src/app/core/achievement-unlock.service.ts`
- `frontend/src/app/core/level-up.service.ts`
- `frontend/src/app/core/tier-promotion.service.ts`
- `frontend/src/app/core/error.interceptor.ts`
- `frontend/src/app/core/network.service.ts`
- `frontend/src/app/core/duel-quota.service.ts`
- `frontend/src/app/core/push-notifications.service.ts`
- `frontend/src/app/core/profile-store.service.ts`
- `frontend/src/app/core/daily-indicator.service.ts`
- `frontend/src/app/core/auth-modal.service.ts`

**Acceptance:**
- Each service: configureStandalone + HttpTestingController pattern (mirrors Wave 2).
- `error.interceptor`: 401 vs 5xx vs network-failure paths each route correctly.
- `network.service`: offline -> online transitions don't lose pending requests.
- `level-up.service` / `tier-promotion.service` / `achievement-unlock.service`: dedup on rapid repeat events (prevents double-celebration UX bugs).

**Out of scope:** Angular feature-component rendering tests (deferred to Playwright visual regression wave).
