# Post-#245 Follow-Up Plan

**Date:** 2026-05-25
**Origin:** PR #245 (test coverage remediation across 22 plan steps) + Wave3 remnants + cross-cutting findings from the cloud ultrareview.

## Context

PR #245 landed ~450 new tests, fixed 3 real bugs in-session (`subscription.service` DID_RENEW indefinite-Pro grant, `auth.service` 500-leak on Supabase outage, `auth.service` missing log on outage), and documented 8 follow-up bugs in its PR body. This plan captures the remaining work after #245 + the cloud ultrareview's `f08311f` fix commit (which only addressed `auth.service` Logger.warn and pinned `TZ='UTC'` in test setup).

## Already shipped on 2026-05-25

| PR | Description |
|---|---|
| #237 | duel-pro guard fail-closed on Supabase outage |
| #238 | achievements route scoped to `/me` (was anonymous `/:userId`) |
| #239 | news.service ingestion race window closed |
| #240 | mayhem admin guards + DTO validate `/answer` |
| #241 | pro.service 5-minute web TTL |
| #242 | tier-promotion + achievement-unlock signal dedup |
| #243 | news admin guards + DTO `/answer` |
| #244 | daily `fetchForDate` error logging + DTO |
| #245 | Comprehensive coverage remediation across 22 plan steps |
| #246 | `import type AuthenticatedRequest` build fix |

## Housekeeping (no PR — issue closures)

| Issue | Resolution | Reference |
|---|---|---|
| #216 reports POST /problem unguarded | Won't-fix — intentional design | `reports.controller.spec.ts` header (PR #245 triage) |
| #218 reports no reporter identity | Won't-fix — intentional design | Same |

## Remaining work — prioritized

### P0 — CRITICAL (exploitable today)

**1. Horizontal privilege escalation across endpoints trusting `req.body.user_id`**

- **Source:** #245 documented follow-up #1; `it.todo` placeholder in `backend/src/auth/auth.guard.spec.ts`.
- **Exposure:** Any authenticated user can pass another user's UUID in a request body. `AuthGuard` does not compare JWT identity to body identity.
- **Scope:**
  - Design `UserIdMatchGuard` — when `request.body.user_id` is present, must equal `request.user.id`. Reject otherwise with `ForbiddenException`.
  - Sweep every controller for endpoints accepting `user_id` in body.
  - Apply the guard, OR refactor the endpoint to derive `user_id` from JWT directly (preferable where the route is already user-scoped).
  - Preserve admin/service-to-service paths that legitimately accept arbitrary `user_id` (e.g., admin grant-pro). Those must explicitly carry `AdminApiKeyGuard`, not `UserIdMatchGuard`.
- **Effort:** Medium. Single-threaded — needs coherent cross-controller sweep.
- **Acceptance:**
  - New guard with full spec coverage.
  - Sweep documented in PR body — for each endpoint that accepted body.user_id: before/after decision recorded.
  - `auth.guard.spec.ts` `it.todo` lifted with mismatch + match tests.
  - Full backend test suite green.

### P1 — HIGH (real bugs / shipped breakage)

**2. `daily.service` timezone source bug**

- **Source:** #245 documented #2; `describe.skip` in `daily.service.spec.ts`.
- **What:** DB lookup key uses `new Date().toISOString().slice(0,10)` (UTC) but generator args derive from local `getDate()/getMonth()`. East-of-UTC users see yesterday's content after midnight local; west-of-UTC users see tomorrow's before midnight UTC. The ultrareview pinned `TZ='UTC'` in test env (stabilizes tests, source bug remains in prod).
- **Effort:** Small. Pick one: (a) thread `userTimezone` through generator + lookup; (b) UTC everywhere. Lift skip.

**3. Frontend follow-up: `/api/achievements/:userId` → `/api/achievements/me`**

- **Source:** PR #238 body flagged.
- **Risk:** Old route now 404s. If any production frontend caller still hits it, the achievements UI has been silently broken since #238 merged.
- **Effort:** Tiny grep + URL swap. Check `frontend/src/app/core/achievements.service.ts` and direct callers.

**4. `POST /reports/problem` IP-based throttle (wave3 #217 + #245 documented #3)**

- **What:** Anonymous endpoint with no rate limit. `UserThrottlerGuard` keys by user-id which is undefined for anonymous → single shared bucket → trivial DoS.
- **Effort:** Small. Implement `IpThrottlerGuard` or `@nestjs/throttler` IP-keyed. Lift the skipped throttle test in `reports.controller.spec.ts`.

### P2 — MEDIUM (correctness gaps, no immediate exploit)

**5. ELO ceiling enforcement (#245 documented #4)**

- Characterization test in `elo.service.spec.ts` skipped. Decide cap value, enforce in `solo.service.ts`, lift skip.

**6. `match-history` public-by-default — product decision required (#245 documented #5)**

- Steam/FIFA style (public) vs private-by-default with friend-only sharing. **Not engineering work** — needs product owner sign-off, then implementation follows.

### P3 — LOW / Tech debt

**7. Onboarding template `@for` missing `track` expression (#245 documented #6)**

- Add `track question.id`. One line. DOM re-creation perf nit.

**8. Mayhem spec style debt — 16 `(service as any).logger` (#245 documented #7)**

- Mechanical refactor to `jest.spyOn(Logger.prototype, 'warn')`. No behavior change.

**9. Playwright config — Step 22 Part C deferred (#245 documented #8)**

- Bootstrap task. Add `playwright.config.ts`, install `@playwright/test`, port the one E2E spec from #245's plan.

## Execution shape

1. **Single-threaded first**: Item #1 (horizontal priv-esc sweep + `UserIdMatchGuard`).
2. **Then parallel worktrees**: Items #2, #3, #4, #5, #7, #8 — six small PRs concurrently.
3. **Out-of-band**: Item #6 (product owner decision), Item #9 (infra bootstrap).

## Operational lessons from today

- Three of nine wave3 PRs merged without CI verification (no required-check branch protection); one of them (#238) introduced the TS1272 regression that PR #245's CI caught hours later. Recommend: enable required status checks in branch protection before the next parallel fan-out.
- The "audit-wave produces TODO ledger" pattern (wave3, #245) keeps generating documented-but-unfixed bugs. Each audit wave should pre-commit a fix wave on the calendar before the audit starts.
- Frontend has had zero comparable audit pass — schedule one within the next month while the muscle memory is fresh.
