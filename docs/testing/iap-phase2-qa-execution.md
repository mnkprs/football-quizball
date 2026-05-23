# IAP Phase 2 — Manual QA Execution Sheet

**Purpose:** Fillable test record for the 11 Phase 2 scenarios from `IAP_TEST_PLAN.md`.
**Print or duplicate** this file per test session — one filled copy per (tester, build, day).
**Scope:** Lifetime one-time purchase `stepovr_pro_lifetime_v2` at $4.99 launch / $9.99 anchor.
**Backend endpoint under exercise:** `POST /api/subscription/validate-receipt` (server-side receipt validation IS implemented — see `iap-phase1-audit.md` §7).

---

## 0. Session Header

Fill in **before** opening any device.

| Field | Value |
|-------|-------|
| Tester name | _______________________________ |
| Date | YYYY-MM-DD |
| Session start time (local + TZ) | _____ : _____ ______ |
| Session end time | _____ : _____ ______ |
| Build version (from `frontend/package.json`) | `v0.10.1.1` _(verify current value)_ |
| Build commit SHA | _______________________________ |
| iOS device model | _______________________________ |
| iOS version | _____._____._____ |
| Android device model | _______________________________ |
| Android version (API level) | Android ____ (API ____) |
| Sandbox ASC account email | _______________________________@_______________________________ |
| Play License tester account | _______________________________@_______________________________ |
| Storefront under test | [ ] USD  [ ] EUR  [ ] JPY  [ ] Other: _______________________________ |
| Backend environment | [ ] sandbox  [ ] staging  [ ] production |
| Backend base URL | https://_______________________________ |
| Network conditions | [ ] WiFi  [ ] Cellular LTE  [ ] Cellular 5G |

---

## 1. Pre-Flight Verification

**Every box below MUST be checked before starting scenario 1.** If any box fails, stop and escalate.

- [ ] **ASC product status:** `stepovr_pro_lifetime_v2` shows **Ready to Submit** (NOT `Missing Metadata` or `Developer Action Needed`) in App Store Connect → My Apps → In-App Purchases.
- [ ] **Play Console product status:** `stepovr_pro_lifetime_v2` shows **Active** in Play Console → Monetize → In-app products.
- [ ] **Android install source:** App was installed via Play Store internal-track link, NOT sideloaded via `adb install` or APK drop. (Sideloads bypass Play Billing and will fail every test.)
- [ ] **iOS install source:** Build delivered via TestFlight or sandbox-signed install. The Apple ID on the device under Settings → App Store is signed out of production and a sandbox tester will be used at purchase time.
- [ ] **Backend reachability:** `curl -i <backend>/api/subscription/validate-receipt` returns `401 Unauthorized` (proves endpoint exists; the 401 is expected without an auth token).
- [ ] **Backend env:** `ADMIN_API_KEY`, Apple ASA credentials, Google service-account creds confirmed populated in the active environment.
- [ ] **Fresh backend account:** A new Supabase user has been created with `is_pro = false`, `pro_lifetime_owned = false`, `iap_original_transaction_id = null`. Email used: _______________________________
- [ ] **Bundle IDs match:** iOS bundle `com.stepovr.app` and Android `applicationId com.stepovr.app` match the IDs registered in ASC and Play Console.
- [ ] **Tester logged out of production accounts:** No production Apple ID receipt cached on iOS; previous Play Store purchase history cleared from device for the licensed tester account.

Pre-flight signed off by: _______________________________   Time: _____ : _____

---

## 2. Execution Matrix

Each scenario block contains: **Steps → Expected → Actual iOS → Actual Android → Backend verification → Screenshots → Notes.**

For "Backend verification," capture:
- **VR call:** Did `/api/subscription/validate-receipt` return `200`? Latency ms?
- **DB state:** `profiles` row for the test user — record `is_pro`, `pro_lifetime_owned`, `iap_platform`, `iap_original_transaction_id`, `pro_purchased_at`.

---

### Scenario 1 — Fresh install + buy $4.99 launch offer

**Steps:**
1. Uninstall the app from the device (or use a never-installed device).
2. Install from Play Store internal track (Android) / TestFlight or sandbox-signed Xcode build (iOS).
3. Launch the app and log in with the fresh backend account from §1.
4. Open the upgrade modal (trigger via any pro-gated CTA).
5. Tap the **Claim Launch Offer — $4.99** button.
6. Complete the native StoreKit / Play Billing purchase dialog with the sandbox tester credentials.

**Expected — iOS:** StoreKit sheet shows $4.99, purchase completes, modal closes, pro features unlock.
**Expected — Android:** Play Billing sheet shows $4.99, purchase completes, modal closes, pro features unlock.

**Backend verification:**
- VR call returned: [ ] 200  [ ] other: ____   Latency: ____ ms
- `profiles.is_pro` after: [ ] true  [ ] false
- `profiles.pro_lifetime_owned` after: [ ] true  [ ] false
- `iap_platform` recorded: [ ] ios  [ ] android  [ ] (mismatch)
- `iap_original_transaction_id` populated? [ ] yes  [ ] no — value: _______________________________

**Actual — iOS:**       [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________
**Actual — Android:**   [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________

**Screenshots:** `[scenario01-ios.png]` `[scenario01-android.png]`

---

### Scenario 2 — Fresh install + buy $9.99 anchor

**Steps:**
1. Uninstall and reinstall on a clean device (or use a second fresh test account).
2. Log in with a different fresh backend account.
3. Open upgrade modal.
4. Verify the **$9.99 anchor** is displayed (strikethrough beside the $4.99 launch price).
5. If a separate $9.99 SKU exists, purchase it; otherwise document that current architecture only exposes the launch-offer SKU and the anchor is display-only.
6. Confirm entitlement granted.

**Expected — iOS:** Entitlement granted at the price actually charged ($9.99 if a distinct SKU; otherwise document that the anchor is derived from priceMicros × 2 via Intl.NumberFormat (upgrade-modal.ts:64-69); EUR tester sees `9,99 €` localized from store metadata).
**Expected — Android:** Same.

**Backend verification:**
- VR call returned: [ ] 200  [ ] other: ____   Latency: ____ ms
- `pro_lifetime_owned` after: [ ] true  [ ] false
- `pro_lifetime_owned` after: [ ] true  [ ] false   |   `product_id` after: _______________________________   |   `purchase_type` after (per `subscription.service.ts:111`, used for lifetime refund detection): _______________________________

**Actual — iOS:**       [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________
**Actual — Android:**   [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________

**Screenshots:** `[scenario02-ios.png]` `[scenario02-android.png]`

---

### Scenario 3 — Restore Purchases on reinstall (same store account)

**Steps:**
1. Starting from the device used in Scenario 1, sign out of the backend account in-app.
2. Uninstall the app.
3. Reinstall the app (same store-account credentials remain on device).
4. Log back into the same backend account.
5. Open the upgrade modal and tap **Restore Purchase**.

**Expected — iOS:** No re-charge dialog appears. Entitlement is restored; pro features unlock. `IapService.restore()` triggers `store.restorePurchases()` → backend receives the same transactionId via VR endpoint.
**Expected — Android:** No re-charge. Entitlement restored. `restorePurchases()` returns the prior Play Billing token.

**Backend verification:**
- VR call returned: [ ] 200  [ ] other: ____   Latency: ____ ms
- `iap_original_transaction_id` unchanged from Scenario 1? [ ] yes  [ ] no — old: ________________ new: ________________
- No double row created (still single `profiles` row): [ ] yes  [ ] no

**Actual — iOS:**       [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________
**Actual — Android:**   [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________

**Screenshots:** `[scenario03-ios.png]` `[scenario03-android.png]`

---

### Scenario 4 — Cross-platform: iOS purchase → Android login with same backend account

**Steps:**
1. On iOS, log in with backend account A and purchase the lifetime SKU (or reuse Scenario 1's state).
2. On the Android device, log in with the **same backend account A** (use a Play License tester unrelated to the Apple sandbox tester).
3. Open the app; do NOT tap Restore.
4. Navigate to any pro-gated feature.

**Expected — iOS:** N/A (purchase already complete).
**Expected — Android:** App reads pro entitlement from backend (`is_pro = true`) on session load. Pro features available immediately. NO Play Billing purchase prompt appears.

**Backend verification:**
- `profiles` row for account A: `is_pro = true`, `iap_platform = ios` (set by Scenario 1 step).
- Android client uses backend `is_pro` flag, NOT Play Billing query, to gate features.

**Actual — iOS:**       [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________
**Actual — Android:**   [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________

**Screenshots:** `[scenario04-ios.png]` `[scenario04-android.png]`

---

### Scenario 5 — Network drops mid-purchase (airplane mode after tap)

**Steps:**
1. Fresh device, fresh backend account, fresh store tester.
2. Open upgrade modal.
3. Tap **Claim Launch Offer — $4.99**.
4. The instant the StoreKit / Play Billing sheet appears, enable **Airplane Mode** (swipe to control center / quick settings).
5. Confirm the native purchase dialog (TouchID / FaceID / fingerprint / password).
6. Wait 30 seconds, disable airplane mode.
7. Force-quit the app, relaunch, log in to same backend account.

**Expected — iOS:** StoreKit retries the transaction on next launch. `IapService.onApproved()` fires when connectivity returns; VR endpoint is called once. No double-charge.
**Expected — Android:** `queryPurchasesAsync` returns the pending purchase on relaunch; VR endpoint called once.

**Backend verification:**
- VR call returned: [ ] 200  [ ] other: ____   Latency: ____ ms
- Exactly ONE successful VR call observed for the transaction: [ ] yes  [ ] no (count: ____)
- `iap_original_transaction_id` populated: [ ] yes  [ ] no
- No duplicate charge in store console: [ ] confirmed iOS  [ ] confirmed Android

**Actual — iOS:**       [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________
**Actual — Android:**   [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________

**Screenshots:** `[scenario05-ios.png]` `[scenario05-android.png]`

---

### Scenario 6 — Buy → kill app → reopen

**Steps:**
1. Fresh state (uninstall or new account).
2. Purchase the lifetime SKU and wait for entitlement to be granted in-app.
3. Force-quit the app (swipe up from recents on both platforms).
4. Reopen the app.

**Expected — iOS:** On launch, app reads `is_pro = true` from backend session; pro features are unlocked with no re-purchase prompt.
**Expected — Android:** Same.

**Backend verification:**
- `profiles.is_pro = true` persisted across the kill: [ ] yes  [ ] no
- No second VR call fired on app reopen: [ ] yes  [ ] no (if a call did fire, it must be idempotent — record it in the observation log)

**Actual — iOS:**       [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________
**Actual — Android:**   [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________

**Screenshots:** `[scenario06-ios.png]` `[scenario06-android.png]`

---

### Scenario 7 — Tap Buy twice rapidly

**Steps:**
1. Fresh state.
2. Open upgrade modal.
3. Tap the **Claim Launch Offer** button TWICE within ~300 ms (double-tap as hard as you can).
4. Complete whichever native dialog opens.

**Expected — iOS:** Only ONE StoreKit dialog appears. `IapService.pendingApproval` Map (iap.service.ts:65–68) prevents the second invocation.
**Expected — Android:** Only ONE Play Billing sheet appears.

**Backend verification:**
- Exactly ONE VR call observed for this attempt: [ ] yes  [ ] no (count: ____)
- Single `profiles` row update, no race condition: [ ] yes  [ ] no

**Actual — iOS:**       [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________
**Actual — Android:**   [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________

**Screenshots:** `[scenario07-ios.png]` `[scenario07-android.png]`

---

### Scenario 8 — EUR storefront tester sees `4,99 €`

**Steps:**
1. Sign the device into a sandbox / license tester account whose store region is set to a Eurozone country (e.g., Germany, France).
2. Force-quit and relaunch the app to clear any cached product metadata.
3. Open the upgrade modal.
4. Inspect the displayed price string in the CTA and any "was" anchor.

**Expected — iOS:** CTA reads `Claim Launch Offer — 4,99 €` (comma decimal, euro symbol after the digits, no whitespace per locale convention). Anchor is derived from priceMicros × 2 via Intl.NumberFormat (upgrade-modal.ts:64-69); EUR tester sees `9,99 €` localized from store metadata.
**Expected — Android:** Same — pulled from Play Billing's `formattedPrice`.

**Backend verification:** N/A (display-only test).

**Actual — iOS:**       [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________
**Actual — Android:**   [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________

**Screenshots:** `[scenario08-ios.png]` `[scenario08-android.png]`

---

### Scenario 9 — Different store account on same device → no entitlement leak

**Steps:**
1. On the device used in Scenario 1, log out of the in-app backend account.
2. Sign out of the sandbox / license tester store account from device settings.
3. Sign IN to a **different** store tester account with no purchase history.
4. Open the app and sign in to a **different** backend account (account B, fresh).
5. Open upgrade modal and tap **Restore Purchase**.

**Expected — iOS:** Restore returns no transactions for this Apple ID. No entitlement granted. Paywall remains active.
**Expected — Android:** `queryPurchasesAsync` returns nothing. No entitlement granted.

**Backend verification:**
- `profiles.is_pro` for account B: [ ] false (expected)  [ ] true (LEAK — file CRITICAL bug)
- No VR call fired for account B from this restore attempt: [ ] yes  [ ] no
- If VR was called, it correctly rejected (response: ______)

**Actual — iOS:**       [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________
**Actual — Android:**   [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________

**Screenshots:** `[scenario09-ios.png]` `[scenario09-android.png]`

---

### Scenario 10 — Already-purchased user reopens paywall

**Steps:**
1. Using an account that is already pro (Scenario 1 outcome), open any flow that historically launches the paywall.
2. If the paywall opens, inspect the CTA state.
3. If the paywall is suppressed entirely, document the suppression behavior.

**Expected — iOS:** Either (a) paywall is not shown because the upstream gate sees `is_pro = true`, OR (b) paywall opens but the purchase CTA is disabled / replaced with an "Owned" or "Active" state. No purchase attempt fires.
**Expected — Android:** Same.

**Backend verification:**
- No VR call fires on paywall open: [ ] yes  [ ] no
- `profiles.is_pro` remains `true`, untouched: [ ] yes  [ ] no

**Actual — iOS:**       [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________
**Actual — Android:**   [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________

**Screenshots:** `[scenario10-ios.png]` `[scenario10-android.png]`

---

### Scenario 11 — Refund issued via store (manual)

**Steps:**
1. With Scenario 1 state intact (pro account, transaction visible in store consoles), issue a refund:
   - **iOS:** App Store Connect → Sales and Trends → Sandbox refund tooling OR `xcrun simctl … refundTransaction` for sandbox StoreKit.
   - **Android:** Play Console → Order management → locate the order → Refund.
2. Wait 5 minutes for store server notifications to arrive at the backend.
3. Reopen the app and refresh pro status.

**Expected — iOS:** Apple `REFUND` ASSN v2 notification fires → `POST /api/subscription/apple-notification` handles it → `profiles.is_pro` set to `false`. This handler IS present (`subscription.service.ts:86–162`).
**Expected — Android:** Google RTDN one-time-product notification type 2 (CANCELED/refunded) fires → `/api/subscription/google-notification` handles it → entitlement revoked. Handler IS present but lacks OIDC bearer-token validation (known gap — phase 1 §7).

**Backend verification:**
- ASSN / RTDN notification arrived in backend logs: [ ] yes  [ ] no — timestamp: _________________
- Redis idempotency key created (`apple:notification:<UUID>` or `google:otp:<type>:<token>`): [ ] yes  [ ] no
- `profiles.is_pro` after refund: [ ] false (correct revocation)  [ ] true (gap — log finding)
- `profiles.pro_lifetime_owned` after refund: [ ] false  [ ] true
- Time from refund issuance to backend revocation: _____ minutes (target SLA 60s — likely missed)

**Actual — iOS:**       [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________
**Actual — Android:**   [ ] PASS  [ ] FAIL  [ ] BLOCKED — Notes: ___________________________________________

**Screenshots:** `[scenario11-ios.png]` `[scenario11-android.png]`

---

## 3. Receipt Validation Observation Log

Record every `/api/subscription/validate-receipt` call observed during the session. Source: backend logs (filter by user_id or correlation header) or in-app debug log if surfaced.

| # | Timestamp (HH:MM:SS) | Scenario # | Platform (ios/android) | Product ID | Response code | Latency (ms) | Notes |
|---|----------------------|-----------|------------------------|-----------|---------------|--------------|-------|
| 1 |                      |           |                        |           |               |              |       |
| 2 |                      |           |                        |           |               |              |       |
| 3 |                      |           |                        |           |               |              |       |
| 4 |                      |           |                        |           |               |              |       |
| 5 |                      |           |                        |           |               |              |       |
| 6 |                      |           |                        |           |               |              |       |
| 7 |                      |           |                        |           |               |              |       |
| 8 |                      |           |                        |           |               |              |       |
| 9 |                      |           |                        |           |               |              |       |
| 10 |                     |           |                        |           |               |              |       |
| 11 |                     |           |                        |           |               |              |       |
| 12 |                     |           |                        |           |               |              |       |

**Aggregate stats** (fill at session end):
- Total VR calls: ____
- 200 responses: ____   |   non-200: ____
- P50 latency: ____ ms   |   P95 latency: ____ ms
- Any duplicate VR calls for the same transactionId? [ ] yes (count ____)  [ ] no — _expected: yes is acceptable per Phase 1 §4 (no idempotency on the client-initiated path); flag if it causes duplicate DB writes or duplicate Apple/Google API hits at scale._

---

## 4. Bug Reporting Template

Copy and fill ONE block per failing scenario.

```
### BUG #____  —  Scenario #____  —  [ ] iOS  [ ] Android

Severity:    [ ] CRITICAL  [ ] HIGH  [ ] MEDIUM  [ ] LOW
Build:       v0.10.1.1  (commit ________)
Device:      ________________________________
OS version:  ________________________________
Backend env: [ ] sandbox  [ ] staging  [ ] production
User ID:     ________________________________
Storefront:  ____

Steps to reproduce:
  1.
  2.
  3.

Expected:
  

Actual:
  

Evidence:
  - Screenshot:   path/scenarioNN-ios.png
  - Screen recording (if behavior is non-static):   path/scenarioNN.mov
  - Backend log timestamp range (UTC):   YYYY-MM-DDTHH:MM:SSZ  →  YYYY-MM-DDTHH:MM:SSZ
  - Backend correlation key:   user_id=____  / transactionId=____
  - DB snapshot of profiles row before vs after:
      before: is_pro=__ pro_lifetime_owned=__ iap_platform=__ iap_original_transaction_id=__
      after:  is_pro=__ pro_lifetime_owned=__ iap_platform=__ iap_original_transaction_id=__

Suspected component (from Phase 1 audit):
  [ ] frontend/src/app/core/iap.service.ts
  [ ] frontend/src/app/shared/upgrade-modal/*
  [ ] backend/src/subscription/subscription.controller.ts
  [ ] backend/src/subscription/iap-validation.service.ts
  [ ] backend/src/subscription/apple-jws-verifier.service.ts
  [ ] backend/src/subscription/subscription.service.ts  (ASSN / RTDN handlers)
  [ ] backend/src/supabase/supabase.service.ts (setProStatus)
  [ ] cordova-plugin-purchase (v13)
  [ ] store-side issue (ASC config / Play Console config)
  [ ] other: ________________________________

Workaround (if any):
  

Followup ticket: ________________________________
```

---

## 5. Sign-Off Footer

### Final Tally

|                       | iOS | Android |
|-----------------------|-----|---------|
| PASS                  | ___ | ___     |
| FAIL                  | ___ | ___     |
| BLOCKED               | ___ | ___     |
| **Total (out of 11)** | 11  | 11      |

### Known Issues Carried into Release

(List by scenario # and a one-line summary. Reference any bug numbers from §4.)

1. ___________________________________________________________________________
2. ___________________________________________________________________________
3. ___________________________________________________________________________
4. ___________________________________________________________________________

### Release Decision

- [ ] **SHIP** — all 11 scenarios pass on both platforms; receipt-validation observation log shows no anomalies.
- [ ] **SHIP with known issues** — list above; each must have an accepted-risk note or a tracked follow-up ticket. Scenario 11 (refund) and the Google RTDN OIDC-auth gap from Phase 1 are pre-acknowledged and do not by themselves block release.
- [ ] **BLOCK** — one or more CRITICAL findings (entitlement leak, double-charge, fraud surface, server-side validation regression).

### Signatures

| Role | Name | Signature | Date |
|------|------|-----------|------|
| QA Tester | _______________________________ | _______________________________ | __________ |
| Engineering Reviewer | _______________________________ | _______________________________ | __________ |
| Release Approver | _______________________________ | _______________________________ | __________ |

---

**End of Phase 2 execution sheet.** Archive the filled copy alongside the build artifacts (`docs/testing/executions/iap-phase2-<date>-<tester>.md`). Link any bugs filed back into the master `IAP_TEST_PLAN.md` acceptance checklist.
