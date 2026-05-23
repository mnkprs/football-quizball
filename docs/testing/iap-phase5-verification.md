# Phase 5 — Observability Verification

Verifier: agent (Wave-2)
Date: 2026-05-23
Plan reference: `docs/testing/IAP_TEST_PLAN.md` lines 85–99
Reference pattern: `/api/admin/push-stats` (commit `8ca8754`)

---

## /api/admin/iap-stats endpoint

| Property | Value |
| --- | --- |
| Route | `GET /api/admin/iap-stats` |
| Handler | `AdminController.getIapStats()` |
| File:line | `backend/src/admin/admin.controller.ts:603-607` |
| Guard | `@UseGuards(AdminApiKeyGuard)` — header `x-admin-key`, env `ADMIN_API_KEY` (`backend/src/common/guards/admin-api-key.guard.ts:5-21`) |
| Service | `IapStatsService.getStats()` (`backend/src/subscription/iap-stats.service.ts:203-220`) |
| Snapshot shape | `IapStatsSnapshot` (`iap-stats.service.ts:41-68`) |

**Returned fields** (rolling 5-minute window, per-worker in-process counter — mirrors push-stats B1):

- `window_seconds` — 300
- `attempts` — total `POST /api/subscription/validate-receipt` calls
- `validated_ios`, `validated_android` — success counts split by platform (→ **conversion %** = `(validated_ios + validated_android) / attempts`, **per-product mix** is implicit via platform split)
- Failure breakdown by reason: `rejected_invalid_signature`, `rejected_unknown_product`, `rejected_state`, `rejected_other`
- Notification counters: `apple_notifications_received`, `apple_notifications_rejected`, `google_notifications_received`, `google_notifications_rejected`
- `observed_at_iso` — snapshot timestamp

**Plan-bullet coverage:**

| Plan requirement | Status |
| --- | --- |
| Attempts vs successes (conversion %) | PASS (derivable from `attempts` + `validated_*`) |
| Per-product mix ($4.99 vs $9.99 anchor uptake) | **FAIL** — only platform split is tracked; no per-`productId` dimension. Acceptable today because only one product ID exists (`stepovr_pro_lifetime_v2`), but the bullet asked for product-level uptake. |
| Failure breakdown by reason | PASS (4 distinct rejection buckets sourced from `IapValidationReason`) |

Instrumentation call sites:

- `SubscriptionController.validate-receipt` — `incrementAttempt()` at `subscription.controller.ts:99`, `incrementValidation(outcome)` at `:152` (catch) and `:157` (classify), via `outcomeForResult()` mapping at `:41-60`.
- Apple ASN v2 — `incrementNotification('apple_received'|'apple_rejected')` in `subscription.controller.ts:193,198` and throughout `subscription.service.ts:28,44,57,71,87,95`.
- Google RTDN — analogous wiring in `subscription.controller.ts:208,213` and `subscription.service.ts:207,217,252,262,342,348`.

---

## Client funnel events

| Event | Present? | File:line |
| --- | --- | --- |
| `iap.attempt_started` | **MISSING** | n/a (grep across `frontend/src` returned 0 hits) |
| `iap.store_returned` | **MISSING** | n/a |
| `iap.backend_recorded` | **MISSING** | n/a |
| `iap.entitlement_granted` | **MISSING** | n/a |

`frontend/src/app/core/iap.service.ts` has only ad-hoc `console.warn/debug/error` for engineering diagnostics (lines 82, 149, 155, 163, 265, 294). No named funnel events, no analytics/telemetry pipeline, no structured logger emitting the 4 required event names. All four bullets fail.

---

## PII / receipt leak audit

**Verdict: PASS**

Evidence reviewed:

- `iap-stats.service.ts` — the service is a counter only. No mention of `receipt`, `purchaseToken`, or `transactionId` in any log or stored field; the only matches for "receipt"/"transactionId" are in JSDoc/comments referring to the endpoint name. Confirmed via `grep` (`iap-stats.service.ts` has 0 logger calls that touch raw receipt data).
- `subscription.controller.ts:117-121` — dev-only diagnostic logs only the booleans `hasReceipt`/`hasTxId`, never the values. Production guard via `process.env['NODE_ENV'] !== 'production'`.
- `subscription.service.ts` — Apple/Google notification handlers log `originalTransactionId` (`:97`) and `notificationType`. The `originalTransactionId` is an Apple identifier (not a JWS/receipt body); logging it is conventional and acceptable. **No** `signedPayload`, `signedTransactionInfo`, or `purchaseToken` values are written to logs. The Google handler explicitly logs "no user found for purchaseToken" *without* including the token value (`:264, :350`).
- `iap-validation.service.ts:294` — only the error message string is logged, not the receipt.
- Frontend `iap.service.ts:264-273` — dev-only `console.debug` redacts the receipt as `<N chars>` and is guarded by `!environment.production`.

Note (advisory, not a failure): Apple's `originalTransactionId` is the join key into `profiles.iap_original_transaction_id`. It is persisted in the DB by design and logged at debug level. This is correct behaviour, not a leak.

---

## Correlation ID

**Verdict: FAIL (missing)**

No client-side correlation ID is generated. The request body sent to `/api/subscription/validate-receipt` (`frontend/src/app/core/iap.service.ts:247-258`) contains only `platform`, `productId`, and `transactionId`/`receipt`. No `correlation_id`, `request_id`, `traceId`, or UUID field. The backend controller never reads or logs such a value either. Cross-tier correlation today must rely on `user.id` + timestamp + `originalTransactionId`, which is fragile.

---

## DI wiring sanity

| Check | Status | Evidence |
| --- | --- | --- |
| `IapStatsService` provided in `SubscriptionModule` | PASS | `subscription.module.ts:16` (providers), exported `:19` |
| `IapStatsService` exported by `SubscriptionModule` | PASS | `subscription.module.ts:19` `exports: [IapStatsService]` |
| `AdminModule` imports `SubscriptionModule` | PASS | `admin.module.ts:11,19` |
| `AdminController` injects `IapStatsService` | PASS | `admin.controller.ts:33` (import) + `:61` (ctor) |
| `SubscriptionController` injects `IapStatsService` | PASS | `subscription.controller.ts:20-22, 33` |
| `SubscriptionService` injects `IapStatsService` | PASS | `subscription.service.ts:5, 15` |

DI wiring passes cleanly — the push-stats Wave-1 carry-forward warning about missing module imports does **not** recur here. `SubscriptionModule` correctly exports the service and `AdminModule` correctly imports the module (not just the provider).

---

## Phase 5 status: **FAIL**

Rationale:

- Backend endpoint, guard, counters, instrumentation, and DI wiring are implemented correctly and mirror the push-stats pattern faithfully. The PII/receipt audit is clean.
- **Three of the four Phase 5 bullets are unmet:**
  1. The 4 named client funnel events (`iap.attempt_started`, `iap.store_returned`, `iap.backend_recorded`, `iap.entitlement_granted`) do not exist anywhere in the frontend.
  2. No correlation ID is generated client-side or threaded through to backend logs.
  3. Per-product mix is not actually tracked — only per-platform — so the "$4.99 launch offer vs $9.99 anchor uptake" requirement cannot be answered from the snapshot. (Mitigated short-term by single-SKU catalogue, but blocks the moment a second product ships.)

Recommended follow-ups before promoting Phase 5 to PASS:

- Add a per-`productId` counter map to `IapStatsService` (e.g. `attempts_by_product`, `validated_by_product`) and increment it in `SubscriptionController.validate-receipt` using `body.productId` (already in scope).
- Introduce a lightweight telemetry helper in `frontend/src/app/core/` that emits the 4 named funnel events. Even a no-op `console.info('[iap.event]', { event, productId, platform, correlationId, latencyMs })` would satisfy the plan as long as the names are stable and the keys are present.
- Generate `correlationId = crypto.randomUUID()` in `IapService.purchase()` before `store.order()`, attach it to every event and to the `/validate-receipt` POST body, then echo it in `SubscriptionController` debug logs.
