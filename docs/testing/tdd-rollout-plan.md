# TDD Adoption + Critical-Path Backfill — Rollout Plan

**Scope:** Auth + game/session/xp backfill. Per-slice jest coverage thresholds (no external service). Pure-unit (no real Supabase/Redis).
**Builds on:** PR #200/#201 baseline (jest.config.ts, vitest.config.ts, mock helpers, factories, non-blocking CI jobs).
**Already covered (do not redo):** IAP/payments, ELO, difficulty scoring, anti-cheat anomaly flags, username moderation, throttler.

> **Update 2026-05-24:** Codecov was originally planned as the patch-coverage gate (Step 2) but was removed before any external upload happened. The repo relies on jest's built-in `coverageThreshold` per-directory ratcheting (Wave 3) and GitHub Actions artifact uploads for coverage retrieval. Lower-paragraph mentions of "codecov" below are historical — they describe what Step 2 ORIGINALLY built, not the current state.

## Wave 1 + 2 + 3 status

| Step | Status | Deliverable |
|---|---|---|
| 1 — Recon inventory | ✅ Complete | `docs/testing/tdd-rollout-inventory.md` |
| 2 — Patch-coverage gate | ❌ Removed | Was `.github/codecov.yml` + CI upload — reverted 2026-05-24. Coverage still measured by jest/vitest; jest `coverageThreshold` (Wave 3) is the gate. |
| 8 — Workflow doc | ✅ Complete | `docs/testing/tdd-workflow.md`, `.github/PULL_REQUEST_TEMPLATE.md` (codecov section/checkbox removed) |
| 3 — Backend auth + session specs | ✅ Complete | `auth.service.spec.ts`, `auth.guard.spec.ts`, `session-store.service.spec.ts` |
| 4 — Backend game + xp specs | ✅ Complete | `game.service.spec.ts`, `game.controller.spec.ts`, `xp.service.spec.ts` |
| 5 — Frontend auth + guards specs | ✅ Complete | `auth.service.spec.ts`, `auth-token.interceptor.spec.ts`, `guards/auth.guard.spec.ts` |
| 6 — Frontend game.store + game-timer specs | ✅ Complete | `game.store.spec.ts`, `game-timer.spec.ts` |
| Wave 2.5 — Bug fixes for the 10 issues filed | ✅ Complete | Issues #203–#212 resolved (commit 48acb92) |
| 7 — Promote CI gate to blocking | ⏸ Deferred | After one green CI cycle on main |

## Path corrections (from Step 1 inventory)

The original plan assumed files that do not exist. Apply these substitutions in Wave 2:

| Wrote in plan | Use instead |
|---|---|
| `backend/src/auth/auth.controller.spec.ts` | **Drop** — no auth controller exists |
| `backend/src/auth/jwt.strategy.spec.ts` | **Replace with `backend/src/auth/auth.guard.spec.ts`** — Supabase owns JWT; there is no local strategy |
| `backend/src/session/session.service.spec.ts` | `backend/src/session/session-store.service.spec.ts` |
| `frontend/src/app/guards/*.spec.ts` | Only one file: `frontend/src/app/guards/auth.guard.spec.ts` |

## Suspected bugs found during inventory (6 follow-ups)

See `tdd-rollout-inventory.md` for details. Each becomes a `.skip`'d test + tracked issue in Wave 2:

1. `xp.service.ts` — no idempotency key on `award_xp` RPC (double-grant on retry)
2. `xp.service.ts` — swallows RPC errors silently (user loses XP, no telemetry)
3. `game.service.ts` `overrideAnswer` — missing `session.status !== 'FINISHED'` guard
4. `auth.service.ts` `freshToken` — error path returns cached stale token
5. `game.store.ts` `restoreGame` — destroys storage on transient API failure
6. `game-timer.ts` — `setInterval`-based drift under background tab

---

## Step 1 — Reconnaissance & risk inventory

Read each in-scope file and map its public surface to **user-harm behaviors** that need characterization tests. No code yet.

In-scope files:

- Backend: `backend/src/auth/{auth.service,auth.controller,jwt.strategy}.ts`, `backend/src/session/session.service.ts`, `backend/src/game/{game.service,game.controller}.ts`, `backend/src/xp/xp.service.ts`
- Frontend: `frontend/src/app/core/{auth.service,auth-token.interceptor,auth-modal.service,game.store,game-timer}.ts`, every file under `frontend/src/app/guards/`

Deliverable: `docs/testing/tdd-rollout-inventory.md` listing, per file, the behaviors that cause real user harm if silently broken (lost session, wrong XP, broken login, abandoned match losing score). Flag each as **correct behavior** or **suspected bug** — bugs become `.skip`'d tests + tracked follow-ups, not green-paved characterization.

Out of scope: writing the tests themselves.

---

## Step 2 — Codecov patch-coverage gate wiring

Add `.github/codecov.yml`:

- `coverage.status.patch`: target = 70% on new lines, **informational on `main`**, **required** on PR.
- `coverage.status.project`: informational only (no global gate — README explicitly warns against it).
- Per-directory carve-outs preserving current levels for `backend/src/subscription/`, `backend/src/solo/`, `backend/src/questions/`.

Wire codecov upload into `.github/workflows/ci.yml` after the existing `backend-test` and `frontend-test` jobs. Keep the patch check non-blocking for one cycle before promoting.

Out of scope: creating the `CODECOV_TOKEN` repo secret (one-time manual user step — surface this in the PR description).

---

## Step 3 — Backend backfill: implement auth + session specs

Write characterization specs covering:

- `auth.service.spec.ts` — login (email/password, Apple, Google), refresh, token revocation, JWT signing, OAuth edge paths
- `auth.controller.spec.ts` — endpoint shape, error envelopes, throttler integration
- `jwt.strategy.spec.ts` — token validation, expired/malformed handling
- `session.service.spec.ts` — start/end lifecycle, Redis lock contention, expiry, anti-replay

Use existing helpers: `makeSupabaseMock()`, the Map-backed `redis.mock`, `makeProfile()`. Use **real JWT signing via jose** (already a dep); mock only the storage layer. Ratchet per-directory thresholds in `jest.config.ts` to the level actually achieved — do not aspire above it.

---

## Step 4 — Backend backfill: implement game + xp specs

Write characterization specs covering:

- `game.service.spec.ts` — match creation, state transitions, scoring, abandonment
- `game.controller.spec.ts` — request validation, auth-guard wiring
- `xp.service.spec.ts` — award math, **no double-grant under retry**, level-up triggers, anti-cheat hooks

Same TDD loop. Ratchet `jest.config.ts` thresholds for `src/game/` and `src/xp/`.

---

## Step 5 — Frontend backfill: implement auth + guards specs

Write characterization specs covering:

- `auth.service.spec.ts` — login/logout/refresh, session persistence, error paths
- `auth-token.interceptor.spec.ts` — header injection, 401 → refresh → retry behavior
- Every file under `guards/` — allow + deny + redirect cases each

Use existing `configureStandalone()` helper and `api-mocks.ts`. Use Vitest patterns already proven in `landing.spec.ts` and `app.spec.ts`.

---

## Step 6 — Frontend backfill: implement game.store + game-timer specs

Write characterization specs covering:

- `game.store.spec.ts` — signal store transitions, question advance, score accumulation, abandon
- `game-timer.spec.ts` — start/pause/expire, drift handling (do not use real wall-clock waits — use Vitest fake timers)

Optional add: `auth-modal.service.spec.ts` if surfaced by Step 5.

---

## Step 7 — Promote CI gate to blocking

Run only after Steps 2–6 have been merged and green for one cycle.

- Flip `continue-on-error: false` on `backend-test` and `frontend-test` in `.github/workflows/ci.yml`.
- Promote codecov patch check to required in GitHub branch-protection (manual user step — surface in PR).
- Update `docs/testing/README.md` to drop the "non-blocking during baseline rollout" line.

---

## Step 8 — TDD workflow documentation

Write `docs/testing/tdd-workflow.md`:

- RED → GREEN → REFACTOR loop with project-specific examples (`jose` JWT signing, Map-backed `redis.mock` locks, Angular signal stores)
- When to skip TDD (UI scaffolding, type-only changes) and what to write instead (visual/Playwright)
- How to read the codecov patch report on a PR
- How per-slice threshold ratcheting works and how to raise one

Add `.github/PULL_REQUEST_TEMPLATE.md` with a "tests for new behavior" checkbox linking to the workflow doc.

---

## Risks (plan-wide)

| Severity | Risk | Mitigation |
|---|---|---|
| HIGH | Characterization tests lock in existing bugs as "expected" | Step 1 inventory flags suspected bugs explicitly; those tests are `.skip`'d with a tracked follow-up. |
| HIGH | Codecov patch gate blocks emergency hotfixes | `[hotfix]` PR label bypasses the gate. Document criteria. |
| MEDIUM | Specs that mock too aggressively pass without reflecting prod | Use real JWT signing; use the lock-honoring `redis.mock`; mock only `SupabaseService`, never `@supabase/supabase-js`. |
| MEDIUM | Per-slice threshold drift as files move | Tie thresholds to directory globs in `jest.config.ts`, not file lists. |
| LOW | Codecov outage blocks PRs | Configure soft-fail on upload error. |
