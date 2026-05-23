# IAP Phase 1 — Verification Report

**Date:** 2026-05-23
**Verifying:** `docs/testing/iap-phase1-audit.md` (audit dated 2026-05-23, against HEAD `8ca8754`)
**Verifier working tree:** dirty (modified subscription controller/service + new spec files — see drift section)
**Method:** Re-read source files cited in the audit; confirm literal values; flag any working-tree drift.

---

## Bundle / Application ID

Both platforms ship under the identifier **`com.stepovr.app`**.

| Surface | File:Line | Literal |
|---------|-----------|---------|
| iOS Debug | `frontend/ios/App/App.xcodeproj/project.pbxproj:429` | `PRODUCT_BUNDLE_IDENTIFIER = com.stepovr.app;` |
| iOS Release | `frontend/ios/App/App.xcodeproj/project.pbxproj:455` | `PRODUCT_BUNDLE_IDENTIFIER = com.stepovr.app;` |
| Android namespace | `frontend/android/app/build.gradle:5` | `namespace "com.stepovr.app"` |
| Android applicationId | `frontend/android/app/build.gradle:8` | `applicationId "com.stepovr.app"` |

**Verdict:** Matches audit (`com.stepovr.app`). iOS Debug and Release agree; Android `applicationId` and `namespace` agree. **CONSISTENT.**

Cross-check needed externally (not in scope here): App Store Connect record and Play Console package name must each equal `com.stepovr.app`.

---

## Record-Purchase Endpoint (route, auth, payload, idempotency)

### Route
**`POST /api/subscription/validate-receipt`** — declared at `backend/src/subscription/subscription.controller.ts:85`-`88` via `@Post('validate-receipt')` on a controller with `@Controller('api/subscription')` (line 25).

### Auth guard
`@UseGuards(AuthGuard)` at `backend/src/subscription/subscription.controller.ts:86`. `AuthGuard` imported from `../auth/auth.guard` (line 13) — standard user JWT (Supabase session). No admin guard. Anonymous requests are rejected before the handler runs.

### Payload shape
Body destructured inline (no DTO class, no `class-validator`/Zod). Type literal at `subscription.controller.ts:89`-`95`:

```
{
  platform: 'ios' | 'android';
  receipt?: string;       // Android: Google Play purchaseToken
  transactionId?: string; // iOS: StoreKit 2 transactionId
  productId: string;      // e.g. 'stepovr_pro_lifetime_v2'
}
```

Manual validation (`subscription.controller.ts:103`-`115`):
- `!platform || !productId || (!receipt && !transactionId)` → `HTTP 400 "Missing required fields: platform, productId, and one of receipt|transactionId"`.
- `platform` not in `{ios, android}` → `HTTP 400 "Platform must be ios or android"`.
- Android branch with no `receipt` → `HTTP 400 "Android requires receipt (purchaseToken)"` (`subscription.controller.ts:138`-`142`).

### Execution path
1. iOS + `transactionId` → `IapValidationService.validateAppleTransactionId(transactionId, productId)` (`subscription.controller.ts:127`-`130`).
2. iOS + raw `receipt` (legacy) → `validateAppleReceipt(receipt, productId)` (`subscription.controller.ts:132`-`135`).
3. Android → `validateGoogleReceipt(receipt, productId)` (`subscription.controller.ts:144`-`147`).
4. On `result.valid === false` → `HTTP 400 "Receipt validation failed"` (`subscription.controller.ts:161`-`166`).
5. On success → `SupabaseService.setProStatus(userId, …)` writes entitlement (`subscription.controller.ts:170`-`178`) keyed by `iapOriginalTransactionId = result.originalTransactionId ?? result.transactionId`.

### Idempotency behavior
**No idempotency mechanism on the client-initiated `validate-receipt` endpoint.** Each call re-invokes Apple/Google APIs and re-writes the `profiles` row via `setProStatus()`. Because the write is an UPDATE (not INSERT), repeated calls converge on the same DB state — but there is no dedup guard, no transaction ledger, no Redis lock on this path.

Server-side notification handlers (`POST /api/subscription/apple-notification` at `subscription.controller.ts:190`-`203`; `POST /api/subscription/google-notification` at `subscription.controller.ts:205`-`217`) DO use Redis-locked idempotency (24h TTL, per audit §7). That mechanism is absent from the client path.

**Verdict on audit claim:** Confirmed. Audit §4 "Idempotency on validate-receipt" correctly states the absent dedup.

---

## v2 Product IDs found in code

The active v2 product ID is **`stepovr_pro_lifetime_v2`**. Confirmed at:

| File:Line | Role |
|-----------|------|
| `frontend/src/app/core/iap.service.ts:41` | `const PRODUCT_LIFETIME = 'stepovr_pro_lifetime_v2';` |
| `frontend/src/app/core/iap.service.ts:47` | `KNOWN_IAP_PRODUCTS = new Set([PRODUCT_LIFETIME])` |
| `frontend/src/app/core/iap.service.ts:102` | Registration `id: PRODUCT_LIFETIME` (NON_CONSUMABLE) |
| `frontend/src/app/core/iap.service.ts:129` | `purchaseLifetime()` → `purchase(PRODUCT_LIFETIME)` |
| `frontend/src/app/core/iap.service.ts:320,324` | `store.get(PRODUCT_LIFETIME)` + fallback product mapping |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts:43` | `products.find(p => p.id === 'stepovr_pro_lifetime_v2')` |
| `backend/src/subscription/iap-validation.service.ts:42` | `APPLE_LIFETIME_PRODUCT = 'stepovr_pro_lifetime_v2'` |
| `backend/src/subscription/iap-validation.service.ts:50` | `GOOGLE_LIFETIME_PRODUCT = 'stepovr_pro_lifetime_v2'` |

**Legacy subscription product IDs** (backend-only allow-list; not registered on the frontend store):

| File:Line | Product |
|-----------|---------|
| `backend/src/subscription/iap-validation.service.ts:39` | `'stepovr_pro_monthly'` (Apple) |
| `backend/src/subscription/iap-validation.service.ts:40` | `'stepovr_pro_yearly'` (Apple) |
| `backend/src/subscription/iap-validation.service.ts:47` | `'stepovr_pro_monthly'` (Google) |
| `backend/src/subscription/iap-validation.service.ts:48` | `'stepovr_pro_yearly'` (Google) |

`TODO(subscription-refinement)` comments at `iap-validation.service.ts:34` and `:44` mark these for removal once lapsed yearly subscribers age out.

**Test fixtures** (new since audit) reference the same v2 ID across `backend/src/subscription/{subscription.controller.spec,subscription.service.spec,iap-validation.service.spec}.ts` and `frontend/src/app/{core/iap.service.spec,shared/upgrade-modal/upgrade-modal.spec}.ts` — see drift section.

**Verdict:** Single live v2 product ID `stepovr_pro_lifetime_v2`, identical across frontend wrapper, paywall modal, and backend validators. Matches audit.

---

## Drift vs `iap-phase1-audit.md`

The audit was written against HEAD `8ca8754`. The working tree has since been modified — most changes are **additive (spec files + observability service)** and do **not** invalidate Phase 1 findings, but two structural deltas are worth flagging.

### Modified files (per `git status`)
- `backend/src/admin/admin.controller{.ts,.spec.ts}` — observability endpoint plumbing.
- `backend/src/admin/admin.module.ts` — DI wiring for new service.
- `backend/src/subscription/iap-validation.service.ts` — additive `IapValidationReason` type + `reason?` field on `IapValidationResult`; classification logic. Product-ID constants unchanged.
- `backend/src/subscription/subscription.controller.ts` — adds `IapStatsService` injection + counter increments; **business logic for `validate-receipt` (route, guard, payload, idempotency) unchanged**.
- `backend/src/subscription/subscription.{module,service}.ts` — module registration; stats wiring.
- `frontend/src/app/core/iap.service.ts` — verified: `PRODUCT_LIFETIME` constant still at line 41 with value `stepovr_pro_lifetime_v2`.
- `frontend/src/app/shared/upgrade-modal/upgrade-modal.{ts,html}` — pricing UI tweaks; v2 product lookup unchanged at line 43.
- iOS `Podfile`, Android `capacitor.build.gradle`/`capacitor.settings.gradle`, `gradle/gradle-daemon-jvm.properties` — toolchain only; bundle/applicationId untouched.

### New files
- `backend/src/subscription/iap-stats.service{.ts,.spec.ts}` — Phase 5 observability scaffolding (NEW).
- `backend/src/subscription/{iap-validation,subscription.controller,subscription.service}.spec.ts` — Phase 4 test scaffolding (NEW).
- `frontend/src/app/core/iap.service.spec.ts`, `frontend/src/app/shared/upgrade-modal/upgrade-modal.spec.ts` — Phase 4 frontend specs (NEW).
- `docs/testing/{IAP_TEST_PLAN.md, iap-phase1-audit.md, iap-phase2-qa-execution.md, iap-phase3-audit.md, _audit_writer.ps1, _write_audit.js}` — Phase docs/tooling.

### Drift items (concrete)

1. **Audit §4 "Idempotency on validate-receipt" — STILL ACCURATE.** Working tree adds attempt/outcome counters but no dedup. Re-read of `subscription.controller.ts:85`-`188` confirms unchanged idempotency posture (none).
2. **Audit §4 "Execution path" — supplemented, not contradicted.** Steps 1–4 of the audit remain correct. New: counter side-effects bracket the validation call (`iapStatsService.incrementAttempt()` at `:99`, outcome classification at `:152`/`:157`). These are fail-open metrics; they cannot change request outcome or DB state.
3. **Audit §3 "Backend IAP libraries" — partial drift.** `IapValidationResult` interface gained an optional `reason?: IapValidationReason` field (`iap-validation.service.ts:17`-`32`). Does not change validator surface or product-ID logic.
4. **Audit §7 "Summary table" — drift on observability row.** Audit predates the `IapStatsService` introduction. An `/api/admin/iap-stats` style endpoint and the supporting service now exist in the working tree (Phase 5 scaffold). Phase 1 gate is unaffected.
5. **Audit §1 (Bundle IDs), §2 (Product IDs), §5 (Pricing display location) — NO DRIFT.** Re-verified literal values at the cited lines.

**Net:** No drift invalidates any Phase 1 audit finding. All deltas are additive (test specs, observability counters, audit/plan docs).

---

## Phase 1 gate status: **PASS-WITH-NOTES**

**PASS — code-side preconditions:**
- iOS `PRODUCT_BUNDLE_IDENTIFIER` matches Android `applicationId` exactly: `com.stepovr.app` (frontend/ios/App/App.xcodeproj/project.pbxproj:429,455 ≡ frontend/android/app/build.gradle:8).
- Record-purchase endpoint identified, fully documented (`POST /api/subscription/validate-receipt`, `AuthGuard`, inline body literal, no dedup).
- v2 product ID `stepovr_pro_lifetime_v2` consistent across frontend wrapper, paywall, and both validator constants.

**NOTES (do not block Phase 1, but must be acknowledged before Phase 2/4):**
1. **No idempotency on `validate-receipt`.** A retry or double-tap that reaches the backend will hit Apple/Google twice and re-write the `profiles` row. Phase 4 Jest case for "idempotent on duplicate (user_id, product_id)" will FAIL against the current implementation — either add a dedup guard or revise the acceptance criterion. (`subscription.controller.ts:85`-`188`.)
2. **No DTO/schema validation.** Body is destructured with manual null checks; `class-validator`/Zod is absent. Phase 4 "rejects unknown product IDs" and "rejects requests for another user's account" tests are not currently enforceable at the controller layer — the second test in particular is not enforced anywhere (the handler trusts `req.user.id` and `body.productId` independently; an authenticated user could record a purchase for an arbitrary `productId` that they did not actually buy, provided Apple/Google's API surfaces a matching transaction for that account's store identity).
3. **External (out-of-scope) preconditions still untested by this verification:** ASC product status `Ready to Submit`, ASC sandbox testers (USD + EUR), Play Console product `Active`, Play Console License-testing list, Internal-track build install. Audit §1 of the test plan (lines 25–29 of `IAP_TEST_PLAN.md`) — explicitly external.
4. **Working tree dirty.** Phase 1 verification was conducted against uncommitted changes layered on `8ca8754`. None of the modified files alter Phase 1 findings, but Phase 2 manual matrix should ideally run against a committed SHA so failures can be bisected.

**Recommendation:** Proceed to Phase 2 once the external (ASC + Play Console) checklist items in `IAP_TEST_PLAN.md` lines 25–29 are confirmed by the human operator. Track Notes 1 and 2 as known Phase-4 gaps before writing the Jest assertions.
