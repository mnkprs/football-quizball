# IAP Phase 2 — Verification Report

**Verifier:** Phase 2 readiness/drift agent
**Date:** 2026-05-23 18:40 GMT+3
**Subject under verification:** `docs/testing/iap-phase2-qa-execution.md`
**Plan reference:** `docs/testing/IAP_TEST_PLAN.md` lines 36–51
**Code references:**
- `frontend/src/app/core/iap.service.ts` (working tree)
- `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts` (working tree)
- `frontend/src/app/shared/upgrade-modal/upgrade-modal.html` (working tree)

---

## QA doc drift vs current code

I cross-checked every concrete reference in `iap-phase2-qa-execution.md` against the current working-tree implementation. Findings below — none are blockers, two are minor.

| Drift item | QA doc reference | Current code (file:line) | Status |
|---|---|---|---|
| CTA button label `Claim Launch Offer — $4.99` | `iap-phase2-qa-execution.md:70`, `:71`, `:166`, `:215` | Built dynamically in `upgrade-modal.ts:73-78` (`selectedCtaLabel`) using template literal `Claim Launch Offer — ${price}` while `launchOfferActive=true` (`upgrade-modal.ts:70`). Rendered at `upgrade-modal.html:113`. | ✅ matches |
| Restore Purchases button | `iap-phase2-qa-execution.md:122`, `:259` | Actual label is `Restore Purchase` (singular) at `upgrade-modal.html:120`. Handler `restore()` at `upgrade-modal.ts:109`. | ⚠️ MINOR — QA doc says "Restore Purchases" (plural) in narrative; testers must locate "Restore Purchase". |
| Purchase state machine | `iap-phase2-qa-execution.md:215-218` (Scenario 7 expects re-entrancy guard) | Two guards: (a) UI guard `if (this.state() === 'purchasing') return` at `upgrade-modal.ts:81`; (b) service guard via `pendingApproval` Map at `iap.service.ts:65-68, 162-165`. | ✅ matches the expectation |
| `pendingApproval` Map cited as `iap.service.ts:65–68` | `iap-phase2-qa-execution.md:218` | Map declared at `iap.service.ts:65-68`; lookup at `iap.service.ts:162`; 60s timeout at `iap.service.ts:170-176`. | ✅ exact line match |
| `IapService.onApproved()` fires when connectivity returns | `iap-phase2-qa-execution.md:172` | `onApproved()` defined at `iap.service.ts:222`; calls `validate-receipt` at `iap.service.ts:275-277`; flips Pro via `pro.refreshStatus()` at `iap.service.ts:281`. | ✅ matches |
| Server-side validation IS implemented | `iap-phase2-qa-execution.md:6` | Endpoint POSTed at `iap.service.ts:276`, AuthGuard at `backend/src/subscription/subscription.controller.ts:86`. | ✅ matches Phase 1 audit |
| Build version `0.9.5.0` placeholder | `iap-phase2-qa-execution.md:20`, `:359` | `frontend/package.json` current version not re-verified by this agent; doc itself flags "_verify current value_". | ⚠️ MINOR — tester instructed to verify, but stale value risks confusion. Recommend updating to current `frontend/package.json` version pre-session. |
| Hardcoded $9.99 anchor in `upgrade-modal.ts:63` | `iap-phase2-qa-execution.md:100`, `:240` | NOT hardcoded anymore — `anchorPrice` is now derived from `priceMicros * 2` via `Intl.NumberFormat` at `upgrade-modal.ts:64-69`. | ⚠️ DRIFT — Scenario 2 (`:100`) cites `upgrade-modal.ts:63` claiming anchor is display-only; the line referenced no longer holds that hardcode. Scenario 8 (`:240`) says anchor "may remain `$9.99` (currently hardcoded — flag as a Phase 3 finding)" — this is now FALSE, anchor IS localized off `priceMicros`. EUR storefront should see `9,99 €`, not `$9.99`. |
| "purchase_type" column in backend verification | `iap-phase2-qa-execution.md:106` | Not present in current `profiles` schema based on Phase 1 verification text (`is_pro`, `pro_lifetime_owned`, `iap_platform`, `iap_original_transaction_id`, `pro_purchased_at`). | ⚠️ MINOR — likely a typo for `pro_lifetime_owned`; tester should ignore or treat as N/A. |
| "Maybe later" close button | not referenced in QA doc | Exists at `upgrade-modal.html:124` and is disabled during `purchasing` (`upgrade-modal.html:123`). | ℹ️ note for testers — backdrop dismiss is also blocked during `purchasing` (`upgrade-modal.ts:223`). |
| Error state copy `Purchase failed. Please try again.` | not specified in QA doc | Set at `upgrade-modal.ts:105`. | ℹ️ tester should expect exact string for failure paths. |
| `state` enum: `idle | loading | purchasing | success | error` | implicit in `iap-phase2-qa-execution.md` | Declared at `upgrade-modal.ts:26`. No `cancelled` state — cancellation returns to `idle` (`upgrade-modal.ts:101`, swallowed in service at `iap.service.ts:206-208`). | ✅ aligned, but Phase 4 spec at `IAP_TEST_PLAN.md:71` calls out `cancelled` as a distinct state — flag for Phase 4 author. |

**Summary:** Two semantic drifts (anchor pricing in Scenarios 2 & 8, `purchase_type` column) and two cosmetic drifts (label plurality, build version). None invalidate the QA flow; testers can execute today.

---

## Automatable subset per matrix row

Each row in `IAP_TEST_PLAN.md:40-50` mapped to its automation potential. Vitest can cover state-machine, gating, and pricing-format pieces; Jest can cover backend idempotency and auth. The store-side interactions (StoreKit/Play Billing UI, real refunds, real network drop) remain MANUAL.

| # | Scenario (short) | Tag | Automatable portion | Manual remainder |
|---|---|---|---|---|
| 1 | Fresh install, buy $4.99 | PARTIALLY_AUTOMATABLE | Vitest: `IapService.purchaseLifetime()` calls `store.order(PRODUCT_LIFETIME)` and posts `validate-receipt` with `{platform, productId, transactionId}` shape (`iap.service.ts:247-258`). Jest: VR endpoint accepts authenticated 200. | Real StoreKit sheet + entitlement persistence on device. |
| 2 | Fresh install, buy $9.99 anchor | MANUAL_ONLY | None — there is no `$9.99` SKU; anchor is a derived display from `priceMicros * 2` (`upgrade-modal.ts:64-69`). Pricing-format unit test belongs to Phase 3. | Visual confirmation of strikethrough anchor on real store metadata. |
| 3 | Restore Purchases | PARTIALLY_AUTOMATABLE | Vitest: `IapService.restore()` toggles `purchasing` and calls `store.restorePurchases()` (`iap.service.ts:133-141`). Jest: VR endpoint is idempotent on same `original_transaction_id`. | Real store roundtrip + DB cross-check. |
| 4 | Cross-platform iOS→Android | PARTIALLY_AUTOMATABLE | Jest: entitlement read from `profiles.is_pro` independent of platform (already covered by `ProService` characterization in Phase 4 plan). | Two physical devices, two store accounts, one backend account. |
| 5 | Network drop mid-purchase | MANUAL_ONLY | None — Vitest cannot reproduce airplane-mode mid-StoreKit flow. Could partially fault-inject HTTP failure for `validate-receipt` (`iap.service.ts:275-277`) and assert the transaction stays in approved state (`iap.service.ts:301-304`), but that's a degenerate proxy. | Real airplane-mode toggle + relaunch. |
| 6 | Buy → kill → reopen | PARTIALLY_AUTOMATABLE | Jest: `is_pro` persists across sessions (DB-backed). Vitest: re-init store does not re-fire `approved` for finished transactions. | Real OS-level kill + cold start. |
| 7 | Tap Buy twice rapidly | FULLY_AUTOMATABLE | Vitest: invoke `subscribe()` twice synchronously while `state()==='purchasing'`; assert second call returns early at `upgrade-modal.ts:81`. Also: `iap.service.ts:162-165` re-entrancy guard via `pendingApproval` — assert `store.order` called once. | None — this is now a pure state-machine assertion. |
| 8 | EUR storefront `4,99 €` | PARTIALLY_AUTOMATABLE | Vitest: feed `IAPProduct` with `priceMicros: 4_990_000, currency: 'EUR'` and assert `anchorPrice` renders `9,99 €` via `Intl.NumberFormat` (`upgrade-modal.ts:64-69`); assert `selectedCtaLabel` interpolates the localized price. (This is exactly what Phase 4 row 1 already covers — `IAP_TEST_PLAN.md:69`.) | Native Play/ASC localized `formattedPrice` string verification on a EUR-region tester. |
| 9 | Different store account → no leak | PARTIALLY_AUTOMATABLE | Jest: VR endpoint scoped to `req.user.id`; restore for a fresh user yields no entitlement. Maps to `IAP_TEST_PLAN.md:77` ("Rejects requests for another user's account"). | Real two-account device switch. |
| 10 | Already-purchased reopens paywall | FULLY_AUTOMATABLE | Vitest: with `pro.isPro()===true`, opening the modal does NOT fire `subscribe()` automatically, and the CTA gate behavior is observable. Practically: assert upstream `pro.showUpgradeModal()` gate. | None strictly required, but visual confirmation cheap to include. |
| 11 | Refund via store | MANUAL_ONLY | None for the issuance step. Backend ASSN/RTDN handlers ARE unit-testable in Jest (already-covered by existing `subscription.service.spec.ts` per Phase 1 audit), but plan explicitly accepts row 11 as a KNOWN GAP. | Real refund issuance from ASC/Play Console; ASSN/RTDN delivery latency. |

**Tally:** FULLY_AUTOMATABLE: 2 (rows 7, 10) · PARTIALLY_AUTOMATABLE: 6 (rows 1, 3, 4, 6, 8, 9) · MANUAL_ONLY: 3 (rows 2, 5, 11).

The Phase 4 Vitest/Jest list in `IAP_TEST_PLAN.md:68-77` already implicitly covers rows 1, 3, 7, 8, 9, 10. Recommended additions: state-machine cancellation path (row 1 cancel branch, `iap.service.ts:206-208`) and `pendingApproval` timeout (`iap.service.ts:170-174`).

---

## Pre-execution readiness gate

Beyond the obvious ASC/Play Console prerequisites already enumerated in `iap-phase2-qa-execution.md:39-48`, the following must be settled before a tester opens scenario 1:

1. **Build version sync.** Doc placeholder `0.9.5.0` at `iap-phase2-qa-execution.md:20` and `:359` must be replaced with the actual `frontend/package.json` version that was uploaded to the Internal track / TestFlight. Latest commit is `v0.10.1.1` per the recent push (`8ca8754`).
2. **Fix anchor-pricing language in Scenarios 2 & 8.** The doc still tells testers the anchor "may remain `$9.99` (currently hardcoded — flag as a Phase 3 finding)" (`iap-phase2-qa-execution.md:240`). Current code derives the anchor from store `priceMicros`. EUR testers should now expect `9,99 €`. Leaving this stale will cause a false-positive Phase 3 finding to be logged in §4 BUG template.
3. **Decide on `purchase_type` field.** Scenario 2 backend verification references `purchase_type` (`iap-phase2-qa-execution.md:106`); this column is not in the verified Phase 1 schema. Either replace with `pro_lifetime_owned` or document the intended column.
4. **Backend reachability probe.** The 401 probe at `iap-phase2-qa-execution.md:43` requires the tester to know the active environment base URL. Provision this in §0 before the session — currently a fillable blank (`iap-phase2-qa-execution.md:30`).
5. **Fresh backend account creation flow.** `iap-phase2-qa-execution.md:45` requires a new Supabase user with `is_pro=false`, `pro_lifetime_owned=false`, `iap_original_transaction_id=null`. Confirm tester has DB-write access or a documented self-service signup that yields this state.
6. **Sandbox refund tooling availability.** Scenario 11 lists `xcrun simctl … refundTransaction` (`iap-phase2-qa-execution.md:301`) — this only works against the StoreKit Configuration File simulator flow, not against real sandbox StoreKit. Real device refunds require ASC sandbox refund tooling or a TestFlight-side flow. Clarify in the doc which path is being used; otherwise scenario 11 is BLOCKED.
7. **Correlation ID surface.** Receipt Validation Observation Log (`iap-phase2-qa-execution.md:323-339`) needs a way to correlate device events to backend log lines. No correlation header is sent today per Phase 1 audit; without it, `user_id` is the only join key and the §3 "duplicate VR call detection" question becomes a manual grep. Either accept this limitation explicitly in §3 or add a simple `X-Request-Id` header before the QA window opens (not a blocker, but a friction point).
8. **`paywall_purchase_started` / `paywall_purchase_completed` analytics events.** Cited at `upgrade-modal.ts:91, 97` — tester should know whether Analytics dest is live in the QA environment, otherwise the funnel can only be reconstructed from backend logs.

None of items 4–8 are hard blockers, but 1–3 will cause noise in the recorded results. Items 6 is the only one that could BLOCK a specific scenario (refund tooling availability for row 11).

---

## Phase 2 status: READY-WITH-NOTES

The QA execution sheet is **executable today** on real devices once ASC/Play Console prerequisites in `iap-phase2-qa-execution.md:39-48` are confirmed. Code paths referenced by the doc match the working-tree implementation in every load-bearing case (`pendingApproval` map, `validate-receipt` endpoint, state machine, restore handler).

**Required edits before printing the sheet:**
- Update build version placeholder (`iap-phase2-qa-execution.md:20`, `:359`).
- Refresh anchor-price language in Scenario 2 step 5 (`:100`) and Scenario 8 expected (`:240`) to reflect the derived `priceMicros * 2` anchor at `upgrade-modal.ts:64-69`.
- Replace `purchase_type` with `pro_lifetime_owned` at `iap-phase2-qa-execution.md:106`.
- Tighten Scenario 11 step 1 to specify ASC sandbox refund flow (not `xcrun simctl`) since this is a real-device session.

**Automation prefetch for Phase 4** (high-leverage, low cost): rows 7 and 10 are fully automatable today and would shrink the manual sheet by ~2 of 11 rows immediately. Rows 1, 3, 8, 9 can be partially covered to reduce manual re-run cost on regression cycles.
