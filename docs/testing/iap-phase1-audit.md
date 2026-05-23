# IAP Phase 1 Audit

**Date:** 2026-05-23
**Branch:** main (HEAD: 8ca8754)
**Scope:** Read-only recon -- no source files modified.

---

## 1. Bundle / Package Identifiers

### iOS Bundle ID

File: `frontend/ios/App/App.xcodeproj/project.pbxproj`, lines 429 and 455 (Debug and Release):

    PRODUCT_BUNDLE_IDENTIFIER = com.stepovr.app;

### Android Application ID

File: `frontend/android/app/build.gradle`, line 8:

    applicationId "com.stepovr.app"

Both platforms use the same identifier: **`com.stepovr.app`**

---

## 2. Product ID v2 References

The active lifetime SKU is `stepovr_pro_lifetime_v2`. All occurrences in source:

| File | Line | Context |
|------|------|---------|
| `frontend/src/app/core/iap.service.ts` | 41 | Constant `PRODUCT_LIFETIME` assigned to `stepovr_pro_lifetime_v2` |
| `frontend/src/app/core/iap.service.ts` | 47 | `KNOWN_IAP_PRODUCTS` Set constructed from `PRODUCT_LIFETIME` |
| `frontend/src/app/core/iap.service.ts` | 327 | Fallback `priceMicros: 4990000` in `refreshProducts()` |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts` | 43 | `products.find(p => p.id === 'stepovr_pro_lifetime_v2')` |
| `backend/src/subscription/iap-validation.service.ts` | 26 | `APPLE_LIFETIME_PRODUCT = 'stepovr_pro_lifetime_v2'` |
| `backend/src/subscription/iap-validation.service.ts` | 31 | `GOOGLE_LIFETIME_PRODUCT = 'stepovr_pro_lifetime_v2'` |

**Pricing references** (launch offer $4.99, anchor $9.99):

| File | Line | Context |
|------|------|---------|
| `frontend/src/app/core/iap.service.ts` | 28-35 | Block comment explaining launch offer and anchor strategy |
| `frontend/src/app/core/iap.service.ts` | 327 | `price: pricing?.price \|\| fallback $4.99` |
| `frontend/src/app/core/iap.service.ts` | 328 | `priceMicros: pricing?.priceMicros \|\| 4990000` |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts` | 53 | `return this.lifetimeProduct()?.price ?? '$4.99';` |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts` | 63 | `readonly anchorPrice = '$9.99';` |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts` | 64 | `readonly launchOfferActive = true;` |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts` | 65 | `readonly launchBadgeLabel = '-50% LAUNCH';` |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts` | 68 | `const price = this.lifetimeProduct()?.price ?? '$4.99';` |

**Legacy subscription product IDs** (backend only, for lapsed yearly subscribers):

| File | Lines | Products |
|------|-------|---------|
| `backend/src/subscription/iap-validation.service.ts` | 25, 30 | `stepovr_pro_monthly`, `stepovr_pro_yearly` (both platforms) |

These legacy IDs are not registered in the frontend store. A `TODO(subscription-refinement)` comment on lines 21 and 28 tracks planned removal.

---

## 3. IAP / Billing / Store SDK Usage

### Plugin in use: `cordova-plugin-purchase` v13

File: `frontend/package.json` line 57:

    "cordova-plugin-purchase": "^13.13.1"

The plugin exposes a global `CdvPurchase` namespace injected at native build time. No `@capacitor-community/in-app-purchases`, RevenueCat, `BillingClient`, or `StoreKit` import exists in the project.

### Primary IAP service (frontend wrapper)

**`frontend/src/app/core/iap.service.ts`** -- sole frontend file that calls `CdvPurchase`.

Key responsibilities:

- `initialize()` (line 77): registers `stepovr_pro_lifetime_v2` as `NON_CONSUMABLE`, wires `approved`/`finished`/`verified` event listeners, calls `store.initialize()`.
- `purchaseLifetime()` (line 128): delegates to `purchase(PRODUCT_LIFETIME)`.
- `restore()` (line 133): calls `store.restorePurchases()`.
- `onApproved()` (line 222, private): extracts `transactionId` (iOS) or `purchaseToken` (Android); POSTs to `/api/subscription/validate-receipt`; calls `ProService.refreshStatus()`; calls `transaction.verify()`.
- `refreshProducts()` (line 315, private): maps the store product object to the typed `IAPProduct` interface.

Re-entrancy guard: a `pendingApproval` Map keyed by productId (lines 65-68) prevents duplicate in-flight purchases. A 60-second timeout (line 170) rejects if receipt validation does not complete.

Non-IAP transaction filtering: `KNOWN_IAP_PRODUCTS` set at line 47 guards `onApproved()` -- the bundle-level application receipt emitted on every app open is silently skipped at line 239.

### Backend IAP libraries

**`@apple/app-store-server-library`** -- used in:
- `backend/src/subscription/iap-validation.service.ts`: `AppStoreServerAPIClient`, `JWSTransactionDecodedPayload`, `Environment`
- `backend/src/subscription/apple-jws-verifier.service.ts`: `SignedDataVerifier`, `VerificationException`, `VerificationStatus`, `ResponseBodyV2DecodedPayload`

**`googleapis`** (Google APIs Node.js client) -- used in:
- `backend/src/subscription/iap-validation.service.ts`: `google.androidpublisher({ version: 'v3' })` for `purchases.products.get` (lifetime) and `purchases.subscriptions.get` (subscription).

---

## 4. Record Purchase Backend Endpoint

### Route

**`POST /api/subscription/validate-receipt`**

File: `backend/src/subscription/subscription.controller.ts` lines 35-95

### Auth guard

`@UseGuards(AuthGuard)` -- standard user JWT authentication (Supabase session token). No admin guard. Requires a valid authenticated session.

`AuthGuard` is imported from `backend/src/auth/auth.guard.ts`.

### Request DTO shape

No dedicated DTO class -- body destructured inline at line 39:

    platform: "ios" | "android"
    receipt?: string        // Android: Google Play purchaseToken
    transactionId?: string  // iOS: StoreKit 2 transactionId
    productId: string       // e.g. stepovr_pro_lifetime_v2

Validation is manual (lines 43-57): missing fields throw `HttpException(400)`. No `class-validator` decorator or Zod schema.

### Execution path

1. **iOS path** (line 62): calls `IapValidationService.validateAppleTransactionId(transactionId, productId)` which uses `AppStoreServerAPIClient.getTransactionInfo()` then `AppleJwsVerifierService.verifyTransaction()` for cert-chain verification.
2. **Android path** (line 71): calls `IapValidationService.validateGoogleReceipt(receipt, productId)` which calls `androidpublisher.purchases.products.get` (lifetime) or `purchases.subscriptions.get` (subscription).
3. On `result.valid === false` (line 74): throws `HttpException(400)`.
4. On success (lines 79-87): calls `SupabaseService.setProStatus()` to write entitlement; `iapOriginalTransactionId` set to `result.originalTransactionId ?? result.transactionId`.

### Idempotency on validate-receipt

**No idempotency mechanism on this endpoint.** Multiple calls with the same transactionId each call `setProStatus()` again. Because `setProStatus()` performs an UPDATE (not INSERT), repeated calls produce the same final DB state, but there is no guard preventing redundant Apple/Google API calls or concurrent race conditions.

Idempotency IS implemented for server-side notifications (section 7) via Redis locks, but not for the client-initiated path.

### Database table storing entitlements

Table: **`profiles`** (Supabase / Postgres)

Columns written by `SupabaseService.setProStatus()` (`backend/src/supabase/supabase.service.ts` lines 623-649):

| Column | Type | Purpose |
|--------|------|---------|
| `is_pro` | boolean | Master entitlement flag |
| `purchase_type` | string | subscription, lifetime, or admin_grant |
| `pro_lifetime_owned` | boolean | Permanent lifetime flag; survives subscription expiry events |
| `subscription_expires_at` | timestamp / null | Expiry for subscriptions; null for lifetime |
| `iap_platform` | string | ios or android |
| `iap_original_transaction_id` | string | Apple originalTransactionId or Android orderId; lookup key for server notification routing |
| `pro_purchased_at` | timestamp | Set when proLifetimeOwned = true |

Interface definition: `backend/src/common/interfaces/profile.interface.ts` lines 26-43 (`ProStatus`, `SetProParams`).

**No separate IAP transaction table exists.** All IAP state lives in the `profiles` row per user. No append-only transaction ledger.

---

## 5. Pricing Display Location

The Angular paywall / upgrade modal:

**`frontend/src/app/shared/upgrade-modal/upgrade-modal.ts`**

Companion template: `frontend/src/app/shared/upgrade-modal/upgrade-modal.html`
Companion styles: `frontend/src/app/shared/upgrade-modal/upgrade-modal.css`

Key pricing fields in the component class:

| Line | Field | Value |
|------|-------|-------|
| 63 | `anchorPrice` | $9.99 -- hardcoded, displayed as crossed-out was-price |
| 64 | `launchOfferActive` | true -- controls badge and CTA label display |
| 65 | `launchBadgeLabel` | -50% LAUNCH |
| 52-54 | `selectedPrice` getter | Returns live store price via `lifetimeProduct()?.price` with hardcoded $4.99 fallback |
| 67-72 | `selectedCtaLabel` getter | "Claim Launch Offer -- $X.XX" or "Continue -- $X.XX" depending on `launchOfferActive` |

Live price fetched from native store via `IapService.getProducts()` in `loadProducts()` (lines 36-49). Anchor price is hardcoded; not fetched from any API.

`IapService` initialized lazily when modal opens (`ngOnInit` -> `loadProducts()` -> `iap.initialize()`), not at app startup.

---

## 6. Existing Push-Stats Pattern (for Phase 5 Reuse)

### Controller endpoint

File: `backend/src/admin/admin.controller.ts` lines 577-581

    GET /api/admin/push-stats
    Header: x-admin-key: <ADMIN_API_KEY>

Decorated with `@UseGuards(AdminApiKeyGuard)`. Returns `this.pushService.getStats()` directly.

### Admin guard

**`AdminApiKeyGuard`** -- file: `backend/src/common/guards/admin-api-key.guard.ts`

Mechanism: reads `x-admin-key` request header; compares against `process.env.ADMIN_API_KEY`. Returns 401 if env var is not configured or header does not match. No JWT -- pure static API key comparison. Decorates all `AdminController` endpoints.

### getStats() return shape

Interface `PushStatsSnapshot` at `backend/src/push/push.service.ts` lines 38-49:

    window_seconds: number   -- always 300 (5-minute rolling window)
    success: number          -- FCM tokens with successful delivery in window
    failure: number          -- FCM tokens with failed delivery + batch errors
    no_op: number            -- sendPush() calls skipped (FCM not ready)
    observed_at_iso: string  -- ISO 8601 snapshot timestamp

`getStats()` implemented at `backend/src/push/push.service.ts` lines 97-104.

### Rolling-window mechanism

Single 5-minute bucket in a plain in-process `WindowState` object (lines 52-70). Rotation is lazy: `maybeRotateWindow()` fires on every increment and on every `getStats()` call. When `Date.now() - windowStart > 300_000 ms` the counters zero and the window restarts. No Redis, no setInterval -- pure per-process state.

Documented quirk: at `MAX_WORKERS=4` (Railway cluster default) each worker tracks approximately 25% of total push volume. A single `/api/admin/push-stats` call returns one worker slice only.

### Module wiring

`PushService` injected into `AdminController` via constructor (line 59 of `admin.controller.ts`). `PushService` depends only on `SupabaseService`. `SubscriptionModule` registered in `app.module.ts` at line 115; admin module registered at the app level.

---

## 7. Gaps Confirmed

### CORRECTION: Server-side receipt validation IS present

The team description (client tells backend user X bought product Y) is inaccurate. **The backend performs full server-side receipt validation before granting entitlement.** The `validate-receipt` endpoint independently fetches and verifies each purchase from Apple / Google before writing any entitlement to the database.

- **iOS**: `AppStoreServerAPIClient.getTransactionInfo(transactionId)` fetches the signed JWS from Apple; verified via cert chain against three bundled Apple root CAs with OCSP enabled (`enableOnlineChecks = true`, `apple-jws-verifier.service.ts` line 78). See `iap-validation.service.ts` lines 89-118; `apple-jws-verifier.service.ts` lines 59-91.
- **Android**: `androidpublisher.purchases.products.get` or `purchases.subscriptions.get` called with Google service account credentials. See `iap-validation.service.ts` lines 221-302.

Apple root CA bundles:
- `backend/src/subscription/apple-certs/AppleRootCA-G3.cer`
- `backend/src/subscription/apple-certs/AppleRootCA-G2.cer`
- `backend/src/subscription/apple-certs/AppleComputerRootCertificate.cer`

### App Store Server Notifications handler -- PRESENT

`POST /api/subscription/apple-notification` at `subscription.controller.ts` lines 97-108.

Handled notification types (`subscription.service.ts` lines 86-162): `REFUND`, `DID_RENEW`, `EXPIRED`, `GRACE_PERIOD_EXPIRED`, `DID_CHANGE_RENEWAL_STATUS`. Outer JWS verified via `AppleJwsVerifierService.verifyNotification()`; inner `signedTransactionInfo` verified via second `verifyTransaction()` call. Idempotency via Redis lock keyed by `apple:notification:<notificationUUID>`, 24-hour TTL (lines 69-75). Returns HTTP 200 unconditionally to prevent Apple retries.

No HTTP auth guard -- Apple authenticates via JWS signature verified server-side.

### Google RTDN / Pub/Sub handler -- PRESENT (with one gap)

`POST /api/subscription/google-notification` at `subscription.controller.ts` lines 110-120.

Handled subscription notification types (`subscription.service.ts` lines 224-264): 1 (RECOVERED), 2 (RENEWED), 3 (CANCELED), 4 (PURCHASED), 5 (ON_HOLD), 6 (IN_GRACE_PERIOD), 7 (RESTARTED), 12 (REVOKED), 13 (EXPIRED). One-time product notifications (lines 267-308): 1 (PURCHASED), 2 (CANCELED/refunded). Pub/Sub payload base64-decoded from `payload.message.data`. Idempotency via Redis lock keyed by `google:sub:<type>:<purchaseToken>` or `google:otp:<type>:<purchaseToken>`, 24-hour TTL.

**GAP: No Pub/Sub OIDC bearer token validation.** The endpoint has no authentication guard. Any HTTP client that can reach the endpoint and POST a structurally valid payload can trigger subscription state changes. Google recommended pattern for Pub/Sub push subscriptions is to validate the OIDC bearer token in the `Authorization` header before processing. This validation is absent.

### Summary table

| Feature | Status |
|---------|--------|
| Server-side receipt validation (validate-receipt) | **Present** -- Apple ASA API + Google Play API verification with cert-chain checks |
| App Store Server Notifications v2 handler | **Present** -- JWS-verified outer + inner, idempotent (Redis 24h), 5 notification types handled |
| Google RTDN / Pub/Sub handler | **Present** -- subscription + one-time notifications, idempotent (Redis 24h); **no Pub/Sub OIDC auth** |
| Idempotency on validate-receipt (client-initiated) | **Absent** -- no dedup; repeated calls re-validate with Apple/Google and re-write the DB row |
| Separate IAP transaction ledger | **Absent** -- all state in a single profiles row per user; no append-only transaction history |
| class-validator / schema validation on receipt body | **Absent** -- manual field presence checks only |
