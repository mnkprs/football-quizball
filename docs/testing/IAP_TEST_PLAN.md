# IAP Test Plan — iOS + Android

**Scope:** One-time purchases with v2 product IDs ($4.99 launch offer, $9.99 anchor) shipped in commit `6da854f`.
**Stack:** Angular + Capacitor frontend, NestJS backend.
**Status:** Draft — pending Phase 1 execution.

---

## Architecture Notes (as confirmed)

- **Product type:** One-time purchases (no subscriptions, no renewals, no upgrades/downgrades).
- **Server-side receipt validation:** NOT implemented. The client tells the backend "user X bought product Y"; backend persists entitlement against the user account.
- **Cross-platform entitlement:** Entitlements live on the backend user account. iOS purchase → Android login with same account → entitled (verified manually).
- **Family Sharing:** NOT enabled on products.
- **Refund handling:** No store webhook handler exists. Refunds will NOT auto-revoke entitlement.
- **Refund SLA target:** 60s (currently unachievable without webhook handler — tracked as gap).
- **Devices:** Real iOS + Android devices available for the QA window.

---

## Phase 1 — Pre-flight (0.5–1 day)

**Blocks everything else.**

- [ ] **App Store Connect:** v2 product IDs in `Ready to Submit` state (not `Missing Metadata` or `Developer Action Needed`)
- [ ] **ASC:** ≥2 sandbox testers — one USD storefront, one EUR storefront (for currency localization)
- [ ] **Play Console:** v2 products `Active`
- [ ] **Play Console:** testers added to Internal track AND License testing list
- [ ] **Play Console:** signed build uploaded to Internal track, install via Play Store link (sideloads cannot use Play Billing)
- [ ] Bundle ID in `frontend/ios/App/App.xcodeproj` matches ASC record exactly
- [ ] `applicationId` in `frontend/android/app/build.gradle` matches Play Console package name exactly
- [ ] Identify backend "record purchase" endpoint — auth method, payload shape, idempotency behavior

---

## Phase 2 — Core Test Matrix (1.5 days, run iOS and Android in parallel)

| # | Scenario | iOS expected | Android expected |
|---|----------|--------------|------------------|
| 1 | Fresh install, buy $4.99 launch offer | StoreKit prompt → entitled | Play Billing sheet → entitled |
| 2 | Fresh install, buy $9.99 anchor | Entitled at $9.99 | Entitled at $9.99 |
| 3 | Restore Purchases on reinstall (same store account) | No re-charge, entitlement restored | No re-charge, entitlement restored |
| 4 | **Cross-platform:** buy on iOS, log in on Android with same backend account | N/A | Entitled (regression formalization) |
| 5 | Network drops mid-purchase (airplane mode after tap) | Transaction resumes on next launch, no double-charge | Pending purchase resumed via `queryPurchasesAsync` |
| 6 | Buy → kill app → reopen | Entitlement persisted | Entitlement persisted |
| 7 | Tap Buy twice rapidly | One transaction only (UI disabled during pending) | One only |
| 8 | EUR storefront tester sees `4,99 €` | Localized from store metadata | Localized from store metadata |
| 9 | Different store account on same device | No cross-leak of entitlement | No cross-leak |
| 10 | Already-purchased user reopens paywall | "Owned" state or paywall hidden | Same |
| 11 | Refund issued via store (manual) | ⚠ Entitlement remains (KNOWN GAP — log finding) | ⚠ Same |

---

## Phase 3 — Pricing Display (0.5 day)

- [ ] Grep frontend templates for hardcoded `$4.99`, `$9.99`, `4.99`, `9.99` — all prices must come from `getProducts()` / store metadata
- [ ] USD tester: $4.99 with strikethrough $9.99 anchor renders correctly
- [ ] EUR tester: `4,99 €` formatted correctly (comma decimal, € symbol position)
- [ ] Discount percentage (if displayed) computed from the two store prices, NOT hardcoded
- [ ] Screen reader announces both prices ("was $9.99, now $4.99" or equivalent)

---

## Phase 4 — Automation (1–2 days)

Add to the CI gate established in PR #200.

### Vitest (frontend)
- [ ] Pricing component renders correct strings from mocked product data across USD/EUR/JPY locales
- [ ] Purchase-flow state machine: `idle → pending → success | error | cancelled`
- [ ] Already-owned product gates the buy button correctly

### Jest (backend)
- [ ] "Record purchase" endpoint requires authentication
- [ ] Idempotent on duplicate (user_id, product_id) — same purchase recorded twice does NOT create two entitlements
- [ ] Rejects unknown product IDs
- [ ] Rejects requests for another user's account

### Not automatable (manual sandbox only)
- Real StoreKit / Play Billing dialog interactions (system-owned UI)
- Real refund issuance from store consoles

---

## Phase 5 — Observability (1 day, recommended)

Mirror the `/api/admin/push-stats` pattern from commit `8ca8754`.

- [ ] `/api/admin/iap-stats` endpoint exposing:
  - Purchase attempts vs successes (conversion %)
  - Per-product mix ($4.99 launch offer vs $9.99 anchor uptake)
  - Failure breakdown by reason
- [ ] Client-side funnel logging:
  - `iap.attempt_started` (product_id, platform, user_id, timestamp)
  - `iap.store_returned` (success/failure, store error code)
  - `iap.backend_recorded` (latency)
  - `iap.entitlement_granted`
- [ ] **Never** log receipts/tokens — hashes or IDs only
- [ ] Correlation ID across client → backend per purchase

---

## Acceptance Criteria

A release is ready when:

- [ ] All 11 Phase 2 rows pass on both platforms, OR row 11 (refund) explicitly accepted as a known limitation with a tracked follow-up ticket
- [ ] Phase 3 pricing audit complete — no hardcoded currency strings remain
- [ ] Phase 4 automated tests passing in CI
- [ ] Risk register reviewed; decisions made on receipt validation and refund handling gaps

---

## Risk Register

| # | Risk | Severity | Mitigation |
|---|------|----------|------------|
| 1 | **No server-side receipt validation** — a tampered client could claim a purchase it never made | HIGH (fraud surface) | Explicit decision: accept the risk, OR schedule a follow-up to add Apple App Store Server API + Google Play Developer API verification (est. 3–5 days backend work) |
| 2 | **No refund webhook handler** — refunded users keep entitlement | MEDIUM (revenue / trust) | Decide: accept, OR build ASSN v2 + Google RTDN handlers (est. 2–3 days). Today's 60s refund SLA is not achievable without this |
| 3 | Hardcoded prices in templates surviving the v2 rollout | MEDIUM | Phase 3 grep audit catches |
| 4 | Same v2 product ID claimable by multiple backend accounts | MEDIUM (fraud / refund abuse) | Phase 4 Jest test for "record purchase" idempotency + ownership enforcement |
| 5 | v2 product IDs stuck in "Missing Metadata" in ASC → silent sandbox failures | HIGH (blocks all iOS testing) | Phase 1 explicit status check |
| 6 | Play Console product propagation lag (up to ~24h) → `ITEM_UNAVAILABLE` mid-test | MEDIUM | Set up products ≥24h before test window |
| 7 | Manual matrix skipped under release pressure | HIGH | Make Phase 2 sign-off a release gate, not a recommendation |

---

## Estimate Summary

| Phase | Effort |
|-------|--------|
| 1. Pre-flight | 0.5–1 day |
| 2. Manual matrix | 1.5 days |
| 3. Pricing display | 0.5 day |
| 4. Automation | 1–2 days |
| 5. Observability | 1 day |
| **Total** | **~4–5 days** |

Building out the two known gaps (receipt verification + refund webhooks) would add ~5–8 days but would close the HIGH-severity fraud risk and unlock a real refund SLA.
