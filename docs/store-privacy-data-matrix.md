# Store Privacy — Data Collection Matrix (Stepover / football-quizball)

**What this is.** A transcription-ready reference for filling in **Apple App Store Connect → App Privacy** ("nutrition labels") and **Google Play Console → Data safety**. Each row maps one data type the app actually collects to its Apple and Google declarations. Source of truth for the inventory is `frontend/src/app/features/legal/privacy.html` §2, cross-checked against the Supabase `profiles` schema + `SupabaseService.getProfile` column list, the `device_tokens` table, and the SDKs in `frontend/package.json`.

> ## ⚠️ KEY RULING: Tracking = **YES**
> The app calls iOS **App Tracking Transparency** (`AdMob.requestTrackingAuthorization()` in `frontend/src/app/core/ad.service.ts`, ~line 195) and serves **AdMob personalized ads** using the advertising identifier (IDFA on iOS / GAID on Android). Under Apple's definition, **this app tracks**. The advertising identifier + ad-interaction usage data + coarse location **must** be declared under Apple's **"Data Used to Track You"** and Google's **"Data shared."**
>
> This **overrides** the stale claim "Tracking: **No**" in `docs/age-rating-submission.md:95`. That line is incorrect — ignore it.
>
> Tracking scope is **narrow**: tracking applies **only to the AdMob advertising flow**. Firebase Analytics, Crashlytics, Sentry, and Supabase are first-party / service-provider collection — **Collected, not Shared; not Used for Tracking.** (Analytics usage data is declared for the **Analytics** purpose, not tracking.)

---

## App context (affects every row)

- **Account-based app** (Google OAuth, Apple Sign-In, or email/password via Supabase Auth). Therefore data tied to the account is **Linked to the user's identity = Yes** on Apple, and **collected** (tied to a user) on Google — unless noted.
- **IAP catalog (Monetization v2/v3):** `stepovr_pro_lifetime_v2` (one-time unlock, $29.99 anchor), `stepovr_pro_monthly_v2` / `stepovr_pro_yearly` auto-renewing subscriptions, and 5 consumable Stepover Points packs (`stepovr_points_100`–`_2800`). **Ads are rewarded-video only and user-initiated — available to ALL users, including Pro** (Pro removes forced formats only, and none exist anymore). The AdMob rows still apply to every user who chooses to watch one, so they stay declared.
- **No financial information is collected.** Card number, billing address, and payment processing are handled **entirely by Apple / Google**. The app stores the entitlement/subscription state, store transaction identifiers, consumable credit records (`iap_consumptions`), and the Points ledger → declare **Purchase History only**, not Financial Info / Payment Info.

---

## Data collection matrix

Legend — Apple: **Linked** = Linked to the user's identity; **Track** = Used for Tracking. Purposes use the stores' real purpose names.

| # | Data (what's actually collected) | Apple — Category → Type | Apple Linked / Track | Apple purpose(s) | Google — Category → Type | Google Collected / Shared | Google purpose(s) |
|---|---|---|---|---|---|---|---|
| 1 | **Email address** (auth.users; from OAuth or signup) | Contact Info → Email Address | Linked: **Yes** / Track: No | App Functionality; Account management | Personal info → Email address | Collected: **Yes** / Shared: No | App functionality; Account management |
| 2 | **Username / display name** (`profiles.username`) | Contact Info → Name | Linked: **Yes** / Track: No | App Functionality | Personal info → Name | Collected: **Yes** / Shared: No | App functionality |
| 3 | **Profile avatar** (Google OAuth URL, or uploaded image in the `avatars` Storage bucket) | User Content → Photos or Videos | Linked: **Yes** / Track: No | App Functionality | Photos and videos → Photos | Collected: **Yes** / Shared: No | App functionality |
| 4 | **User account ID** (Supabase UUID = `profiles.id`) | Identifiers → User ID | Linked: **Yes** / Track: No | App Functionality | Personal info → User IDs | Collected: **Yes** / Shared: No | App functionality |
| 5 | **Country** (`profiles.country_code`, user-selected) | Location → Coarse Location | Linked: **Yes** / Track: No | App Functionality | Location → Approximate location | Collected: **Yes** / Shared: No | App functionality |
| 6 | **Game / stats data** (ELO + ELO history, games played, questions/correct answers, streaks, duel/BR wins, XP, level, match outcomes, daily challenge status, mode participation) | Usage Data → Product Interaction | Linked: **Yes** / Track: No | App Functionality | App activity → App interactions; In-app search history (if applicable) | Collected: **Yes** / Shared: No | App functionality |
| 7 | **Firebase Analytics** (screens visited, game modes, session duration, button clicks/feature interactions, referring URL) | Usage Data → Product Interaction | Linked: **Yes** / Track: No | **Analytics** | App activity → App interactions; Other actions | Collected: **Yes** / Shared: No | **Analytics** |
| 8 | **Approximate region** — country-level, derived from IP by Firebase Analytics | Location → Coarse Location | Linked: **Yes** / Track: No | **Analytics** | Location → Approximate location | Collected: **Yes** / Shared: No | **Analytics** |
| 9 | **Crash & diagnostics** (Crashlytics + **Sentry**: crash logs / stack traces, device model, OS version, orientation, available memory & disk, attached user ID) | Diagnostics → Crash Data **and** Performance Data | Linked: **Yes** / Track: No | App Functionality (diagnostics) | App info and performance → Crash logs **and** Diagnostics | Collected: **Yes** / Shared: No | App functionality |
| 10 | **Push token** (FCM device token; `device_tokens.token` + platform) | Identifiers → Device ID | Linked: **Yes** / Track: No | App Functionality | Device or other IDs → Device or other IDs | Collected: **Yes** / Shared: No | App functionality |
| 11 | **Purchase data** (Pro entitlement flag + store transaction identifiers; `is_pro`, `pro_lifetime_owned`, `purchase_type`, `iap_platform`, `iap_original_transaction_id`) | Purchases → Purchase History | Linked: **Yes** / Track: No | App Functionality | Financial info → Purchase history | Collected: **Yes** / Shared: No | App functionality |
| 12 | **Device / technical** (OS, browser type/version, screen resolution, time zone) | Identifiers → Device ID; Diagnostics → Performance Data | Linked: mixed / Track: No | App Functionality | Device or other IDs → Device or other IDs | Collected: **Yes** / Shared: No | App functionality |
| 13 | **IP address** (security / fraud prevention; not stored long-term) | — (see note) | — | Fraud prevention / security | — (see note) | — | Fraud prevention, security, and compliance |
| **14** | **AdMob — advertising identifier** (IDFA / GAID) | **Identifiers → Device ID** | Linked: **Yes** / **Track: YES** | **Third-Party Advertising** | **Device or other IDs → Device or other IDs** | Collected: Yes / **Shared: YES** | **Advertising or marketing** |
| **15** | **AdMob — ad interaction data** (impressions, clicks) | **Usage Data → Advertising Data** | Linked: **Yes** / **Track: YES** | **Third-Party Advertising** | **App activity → App interactions** | Collected: Yes / **Shared: YES** | **Advertising or marketing** |
| **16** | **AdMob — approximate location** (derived from IP for ad serving) | **Location → Coarse Location** | Linked: **Yes** / **Track: YES** | **Third-Party Advertising** | **Location → Approximate location** | Collected: Yes / **Shared: YES** | **Advertising or marketing** |

**Row 13 (IP address) — pick one treatment, don't double-handle it:** the policy states IP is used for security/fraud and **not stored long-term**. Both stores provide a security/fraud-prevention path. Recommended: on Apple, IP for fraud/security may be treated as **not collected** under the security exemption (it is transient, not linked, not used for tracking); on Google, declare it under **Device or other IDs** with purpose **Fraud prevention, security, and compliance**, or invoke Google's equivalent exemption. The IP-derived *coarse region* that Analytics/AdMob persist is already captured in rows 8 and 16.

---

## Apple "Data Used to Track You" / Google "Data shared" — the AdMob subsection

These are the **only** declarations that go under Apple's **Used to Track You** and Google's **Data shared** (all via Google AdMob, free users only):

| Data | Apple "Used to Track You" type | Google "Shared" type | Recipient / purpose |
|---|---|---|---|
| Advertising identifier (IDFA / GAID) | Identifiers → Device ID | Device or other IDs | Google AdMob — Third-party advertising |
| Ad interaction data (impressions, clicks) | Usage Data → Advertising Data | App activity → App interactions | Google AdMob — Third-party advertising |
| Approximate location (IP-derived) | Location → Coarse Location | Location → Approximate location | Google AdMob — Third-party advertising |

Everything else is **first-party / service-provider** collection → **not** in these subsections. Firebase Analytics, Crashlytics, Sentry, and Supabase are processors acting on the app's behalf, not "sharing" for the third party's own purposes.

---

## Purpose mapping (the store purpose buttons → this app)

| Store purpose | What it covers here |
|---|---|
| **App Functionality** | Account creation/login, gameplay, matchmaking, leaderboards, stats, ELO, push delivery, restoring the Pro purchase, fraud/security |
| **Analytics** | Firebase Analytics (screens, sessions, interactions, country-level region) — first-party product analytics only |
| **Developer's Advertising or Marketing / Third-Party Advertising** | AdMob personalized ads (rows 14–16). **This is the only purpose that triggers Tracking=Yes / Shared=Yes.** |
| **App Diagnostics / App functionality (crash)** | Firebase Crashlytics **and Sentry** crash + performance/stability reporting |

> Not used: this app does **no** Developer Marketing emails beyond transactional, **no** sale of personal data, **no** profiling/automated decisions with legal effect, and collects **no** Financial Info, Health, Contacts, Browsing History (beyond in-app screens), or Sensitive Info.

---

## ⚠️ Must match — keep these three in agreement

These declarations must stay consistent with the rest of the app, or a reviewer will flag a mismatch:

1. **iOS `PrivacyInfo.xcprivacy`** (`frontend/ios/App/App/PrivacyInfo.xcprivacy`): `NSPrivacyTracking` = **`true`**. This is the hard tie — a `true` manifest **requires** a populated "Used to Track You" section in App Store Connect (rows 14–16). ✅ Already `true`.
   - **Not a conflict:** that manifest deliberately leaves `NSPrivacyTrackingDomains` and `NSPrivacyCollectedDataTypes` **empty** (the file comments state ASC nutrition labels are the source of truth, and listing Google's ad domains would hard-block non-personalized serving when ATT is denied). Do **not** "fix" those to match this matrix — the App Store Connect labels are authoritative; the manifest is intentionally minimal.
2. **Privacy policy** (`frontend/src/app/features/legal/privacy.html`): the data types declared here must match policy §2. **Gap to close:** the policy's third-party list (§6) names Google, Apple, and Supabase but **omits Sentry**, which IS bundled (`@sentry/angular` in `package.json`; wired in `frontend/src/sentry.ts` + `global-error-handler.ts`). Add Sentry to §6 as a crash/error-diagnostics processor (or confirm it is configured to scrub PII). Sentry adds **no new store category** (Diagnostics is already covered by Crashlytics), so the matrix above does not expand for it — but the policy should name it.
3. **Apple App Privacy ↔ Google Play Data safety**: the two store forms must tell the same story — same data types, same "third-party advertising = the only shared/tracking data" scoping.

---

### Sources
- Inventory: `frontend/src/app/features/legal/privacy.html` §2
- Stored profile fields: `backend/src/supabase/supabase.service.ts` (`getProfile`, `getProStatus`, `setProStatus`, `deleteUser`'s `avatars` bucket), `supabase/migrations/20260309000000_create_profiles_table.sql`, `supabase/migrations/20260616000000_create_device_tokens.sql`
- SDKs: `frontend/package.json` (Firebase Analytics/Crashlytics/Messaging, `@capacitor-community/admob`, Google/Apple sign-in, Supabase, **`@sentry/angular`**, `cordova-plugin-purchase`)
- Tracking/ATT: `frontend/src/app/core/ad.service.ts`; `frontend/ios/App/App/PrivacyInfo.xcprivacy`
