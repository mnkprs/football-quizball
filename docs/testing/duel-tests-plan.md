# Plan: Duel Mode Test Coverage

Add comprehensive tests for duel mode, with explicit emphasis on the matchmaking phase (queue → reserved → accepted → active). Cover the gaps left by the existing specs without re-testing what is already covered (`duel.service.spec.ts`, `duel.reservation.spec.ts`, `duel.controller.spec.ts`, `duel-pro.guard.spec.ts`).

Reviewer language: TypeScript (NestJS backend + Angular frontend).
Mock helper to reuse: `makeChainable` from `backend/src/duel/duel.reservation.spec.ts` (consider extracting to `backend/test/helpers/supabase-chain.mock.ts` if duplicated).

---

## Step 1 — Backend matchmaking core

**Goal**: lock in the queue → reserved transition that is the highest-risk part of matchmaking.

New file: `backend/src/duel/duel.matchmaking.spec.ts`

Cover `DuelService`:
- `joinQueue` happy paths:
  - Returns existing waiting/reserved/active row (singleton guard); skips invite-code waiting rows.
  - Empty queue → creates a new waiting row with `pool_question_ids`.
  - Open candidate found → CAS update flips `waiting → reserved`, stamps `reserved_at`, schedules timer, fires push notifications.
  - CAS race lost → falls through and creates own waiting row.
  - Empty question pool → `BadRequestException`.
  - Redis lock acquired then released in `finally`; lock failure does not crash.
- `scheduleReservationTimeout` with `jest.useFakeTimers({ doNotFake: ['nextTick'] })`: timer fires `forfeitOnReservationTimeout` at exactly `RESERVATION_WINDOW_MS = 10000`; replacement timer cancels prior one.
- `cleanupStaleReservations` cron sweep: queries `status='reserved'` and `reserved_at < cutoff`, idempotent with the timer path, capped at 50 rows.
- `sendReservationPush`: fans out two notifications (host + guest) with the right route and metadata.

## Step 2 — Backend gameplay surface

**Goal**: cover everything between match acceptance and finalize that is not already in `duel.reservation.spec.ts` or `duel.service.spec.ts`.

New file: `backend/src/duel/duel.gameplay.spec.ts`

Cover `DuelService`:
- `createGame`: singleton guard returns the existing waiting row; generates a 6-char invite code; records board history fire-and-forget; branches by `gameType` (`logo` uses `logoQuizService.drawLogosForTeamMode`, `standard` uses `questionPoolService.drawForDuel`).
- `joinByCode`: 404 unknown, 409 not-waiting, 400 self-join, 409 already-full, 400 game_type mismatch, CAS conflict on stale row.
- `markReady`: first ready patches only; second ready uses the activation CAS; CAS race loser falls back to ready-only patch (no double trial consumption).
- `submitAnswer`: correct + CAS claim updates scores/results/index, wrong answer awards XP only, correct race-loss returns `lostRace: true`, hitting `WIN_TARGET = 5` finalizes, hitting `MAX_QUESTIONS = 10` finalizes, stale `questionIndex` → 400.
- `timeoutQuestion` / `advanceTimedOutQuestion`: idempotent on stale index, finalize at `MAX_QUESTIONS`.

## Step 3 — Frontend queue widget

**Goal**: cover the floating matchmaking widget — the most user-facing matchmaking surface.

New files:
- `frontend/src/app/core/queue-state.service.spec.ts`
- `frontend/src/app/shared/ui/so-queue-widget/so-queue-widget.spec.ts`

Cover `QueueStateService`:
- State transitions: `hidden → searching` on `enterQueue`, `searching → reserved` on poll seeing `status='reserved'`, `reserved → hidden` on accept-then-navigate.
- `displayState` route awareness: returns `hidden` when current URL is `/duel/<activeGameId>`.
- `elapsedSeconds` counter advances; `LONELY_HINT_AFTER_S = 60` fires lonely-hours toast exactly once.
- `countdownSeconds` clamps to `[0, 10]` from server `reservation.secondsRemaining`.
- `iAccepted` toggle and "WAITING FOR OPPONENT" CTA swap.
- Reserved-without-local-accept → forfeit/expired toast.
- Cross-mode rejection toast wiring.

Cover `SoQueueWidgetComponent`:
- Renders the correct subtree per `displayState`.
- Clicks dispatch to service.
- Accessible markup (button names, aria-live for the countdown).

## Step 4 — Frontend store + API client

**Goal**: pin phase derivation, error handling, and the HTTP wire format so backend contract changes break tests, not users.

New files:
- `frontend/src/app/features/duel/duel.store.spec.ts`
- `frontend/src/app/features/duel/duel-api.service.spec.ts`

Cover `DuelStore`:
- `derivePhase` table-driven: every `status × guestUsername` combination maps to the right `DuelPhase`.
- Each method: success patches state correctly, failure sets `error` and clears `loading/submitting`.
- `sessionXpGained` accumulates from `result.xp.xp_gained` across calls.
- Realtime subscribe/unsubscribe lifecycle cleans up channel and poll timer.

Cover `DuelApiService`:
- `HttpClientTestingModule` verifies URL, method, body, and headers for each endpoint (especially `accept`, `queue`, `join`, `timeout`).

## Step 5 — E2E matchmaking handshake (optional)

**Goal**: prove the end-to-end matchmaking handshake against a real backend.

New file: `frontend/e2e/duel-matchmaking.spec.ts` (Playwright).

- Two browser contexts: both players join queue → both see Match Found → both tap Accept → both land on `/duel/:id` in `active` state.
- Second scenario: reservation timeout — one player ignores prompt → other player sees the forfeit/expired path.
- Skip cleanly if Playwright is not wired into CI yet; otherwise add to the existing E2E config.
