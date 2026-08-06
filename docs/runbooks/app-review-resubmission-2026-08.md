# App Review resubmission runbook — submission 399bf616 (rejected 2026-07-30)

Covers all five findings from the 2026-07-30 App Store rejection of **1.0 (319)**,
plus the equivalent Google Play changes.

Legend: **[code]** = already done in the repo · **[you]** = console/manual action only.

---

## 0. Version strategy — read this first

This repo has three version surfaces, and only some are automatic:

| Surface | File | Current | Auto-synced? |
|---|---|---|---|
| Internal build number | `/VERSION` | `0.10.1.2` | → `build-info.ts` (settings-sheet footer) |
| Shared marketing version | `/MARKETING_VERSION` | `2.3.4` | → iOS `MARKETING_VERSION` **and** Android `versionName` |
| iOS build number | `ios/App/App.xcodeproj/project.pbxproj` → `CURRENT_PROJECT_VERSION` | `30` | ❌ **manual** |
| Android build number | `android/app/build.gradle` → `versionCode` | `41` | ❌ **manual** |

`frontend/scripts/sync-build-info.js` runs on `prebuild`/`cap:sync` and rewrites
the marketing version everywhere from `/MARKETING_VERSION`. It deliberately does
**not** touch either build counter.

### The trap

Apple reviewed **1.0 (319)**, but this repo says `2.3.4` / build `30`. Those
numbers were set outside git, so the archive you uploaded did not come from a
clean `cap:sync` of this tree. If you now run `cap:sync` as-is, the binary will
say `2.3.4` and **will not fit your existing ASC "1.0" version record** — ASC
will make you create a new version.

### Decision

For a rejected submission you do **not** need a new marketing version. You upload
a new build with a **higher build number** to the *same* version record. So:

1. Set `/MARKETING_VERSION` to `1.0` (matches the ASC record you already have).
2. Bump `CURRENT_PROJECT_VERSION` to **320** (must be > 319).
3. Bump Android `versionCode` to **42** (must be > 41; strictly increasing forever).
4. Bump `/VERSION` to `0.10.1.3` so you can tell this build apart in-app.

Side effect: Android's displayed `versionName` becomes `1.0` (down from `2.3.5`).
That is cosmetic only — Play orders builds by `versionCode`, which still rises.
Given this is your first public release on both stores, `1.0` is arguably the
honest number. If you'd rather keep Android on 2.x, set `/MARKETING_VERSION` per
build instead of sharing it, but then you own the drift.

---

## 1. Guideline 3.1.1 — non-IAP tips **[code — done]**

**What was wrong.** The app shipped a Ko-fi "Buy me a coffee" tip modal plus a
settings-sheet link. The July 3 fix only blanked `environment.buyMeACoffeeUrl`,
which hid the UI but left the component, service and all copy compiled into the
bundle ("Buy me a coffee" was still a literal string in the shipped JS).

**What changed.** Deleted outright: `shared/donate-modal/` (component, template,
CSS), `core/donate-modal.service.ts`, the settings-sheet row and its CSS, the
`donateModal*` / `navBuyMeACoffee` language strings, the `buyMeACoffeeUrl` key in
all three environment files, and the back-button dismissal branch.

**Verify before you build:**

```bash
cd frontend
grep -rni "donate\|kofi\|ko-fi\|coffee\|buymeacoffee" src/   # must print nothing
```

**Android:** no console action. Play's Payments policy has the same rule, and the
fix is in the shared Angular bundle, so rebuilding the AAB carries it over.

---

## 2. Guideline 1.5 — Support URL **[code + you]**

**Root cause.** `https://stepovr.xyz` **does not resolve** — NXDOMAIN, no DNS
record at all. Your real domain is `https://stepover.xyz` (with the "e"), which
is live and is the domain in `environment.reportEmail`. On top of that there was
no support page to point at.

**What changed [code].** New `/support` page (`features/legal/support.ts|html`)
covering: contact + response time, restoring purchases, missing Points,
cancelling a subscription, refunds, leaderboard removal, account deletion, data
export, reporting a bad question, sign-in trouble, and a trademark disclaimer.
Routed in **both** route tables in `app.routes.ts` — `fullRoutes` (the app) and
`landingRoutes` (the marketing origin) — and linked from the settings sheet and
the landing footer.

**Steps [you]:**

1. Deploy the frontend (§7) so the page exists.
2. Confirm it renders: open `https://stepover.xyz/support` — you should see the
   FAQ, not the landing page. (Before deploying, that URL 200s but silently
   renders the landing page via the `**` redirect, which is exactly the kind of
   thing a reviewer flags.)
3. **ASC** → your app → the **version page** (e.g. "1.0 Prepare for Submission").
   Support URL is a **per-version** field — scroll past Description/Keywords to
   *Support URL* → set `https://stepover.xyz/support` → Save. (Privacy Policy URL
   is the app-level one, under App Information — see §3.)
4. **Play Console** → your app → **Grow → Store presence → Store listing** →
   *Store listing contact details* → set **Website** to `https://stepover.xyz`
   and **Email** to `admin@stepover.xyz`. Play requires a working support email;
   a dead website URL will get flagged there too.

**Also worth doing:** decide whether to buy `stepovr.xyz`. Your app is "Stepover",
your bundle is `com.stepovr.app`, but your domain is `stepover.xyz`. That
mismatch is what caused this rejection and it will keep causing confusion.

---

## 3. Guideline 5.1.2 — leaderboard consent **[code + you]**

**What was wrong — this was a real bug, not a stale finding.** The consent
checkbox added on July 3 was **client-side only**. The Android back button
dismisses the username modal (`core/back-button.service.ts`), and after that the
user could play normally — and **none of the six leaderboard queries filtered on
consent at all**. So an unconsented profile was published. Reproducible in about
30 seconds, which is presumably how the reviewer hit it.

**What changed [code].**

- New migration `supabase/migrations/20260712000000_leaderboard_consent.sql`:
  adds `profiles.leaderboard_consent_at`, a partial index, a backfill for
  existing `username_set = true` rows, and recreates `get_blitz_leaderboard`,
  `get_duel_leaderboard`, `get_logo_duel_leaderboard` with the consent filter
  (and with `SET search_path = public, pg_temp`, which recreation would
  otherwise drop — see `20260618000001`).
- Backend: `getLeaderboard`, `getLogoQuizLeaderboard`,
  `getLogoQuizHardcoreLeaderboard` now filter
  `.not('leaderboard_consent_at', 'is', null)`. `updateProfileSetup` stamps the
  consent (set-only — a later profile edit can't silently revoke it).
  `leaderboard_consent` added to the onboarding DTO + validation (optional in the
  payload for old clients; anything but explicit `true` = not consented).
- Frontend: the username modal sends `leaderboard_consent`; the auth modal's
  legal line now states that account details and results are stored on our
  servers and that nothing is published without opt-in.
- Tests pin the filter on all three direct-select leaderboards.

**About the backfill.** It grandfathers every profile with `username_set = true`
as consented. Rationale: the app has never been publicly released, so those are
all internal/TestFlight accounts, and there is **no re-consent flow** for a user
whose username is already set — without the backfill they'd be permanently
unlisted. If you'd rather not grandfather them, tell me and I'll drop the
backfill and add a re-consent prompt instead.

**Steps [you]:**

1. Apply the migration **before or with** the backend deploy (§7). The backend
   queries reference the new column and will error without it.
2. **ASC** → **App Information** → **Privacy Policy URL** →
   `https://stepover.xyz/privacy`. Apple offered this as an alternative remedy;
   do it *as well as* the code fix, not instead.
3. **Play Console** → **Policy → App content → Privacy policy** → same URL.
4. **Play Console** → **Policy → App content → Data safety**. This is the Android
   analogue of 5.1.2 and Play enforces it independently. Declare at minimum:
   personal info (name/username, email), app activity (in-app actions, scores),
   device identifiers, and purchase history; mark what is **shared** vs merely
   **collected**, that data is encrypted in transit, and that users can request
   deletion (point at `/delete-account`). `docs/store-privacy-data-matrix.md` in
   this repo has the source matrix — reuse it rather than re-deriving.

**Sanity check after deploying:** create a fresh account, dismiss the username
modal with the back button, play a solo game, then load the leaderboard. Your
profile must **not** appear. Then set a username with the box ticked and confirm
it does.

---

## 4. Guideline 4.1(a) — third-party logos in metadata **[you]**

**What was wrong.** `screenshot-1.png` has the **Arsenal FC crest** as its
centrepiece. Your app icon is clean (stylised "S" + generic football), and
screenshots 2–5 are clean.

**What changed [code].** Moved the offending file out of the public web root to
`docs/store-assets/needs-rework/screenshot-1-ARSENAL-CREST-DO-NOT-SHIP.png` so it
stops being served from `stepover.xyz/assets/landing/`.

**Steps [you]:**

1. Re-shoot that screenshot with a **generic/placeholder crest** — use one of
   your own emblem assets (`public/emblem*.png`) rather than any real club.
2. **ASC** → the version → **Previews and Screenshots** → replace the
   corresponding image **for every device size you uploaded** (Apple reviewed on
   an iPad Air 11-inch, so make sure the iPad set is clean too, not just iPhone).
3. **Play Console** → **Grow → Store presence → Store listing** → **Graphics** →
   replace the same asset in phone/tablet screenshot sets. Play's Impersonation
   and Intellectual Property policies mirror Apple's here.
4. Do **not** reply claiming rights — you don't have them. Revise and resubmit,
   which is the path Apple's letter offers.

> **Standing risk, flagged not fixed:** the logo quiz renders **real club crests
> in-game** — that's the core mechanic, sourced from `public/all-logos.json`.
> Apple cited *metadata* only this round, so metadata is the scope of this fix.
> But a future reviewer may look at gameplay. The `/support` page now carries a
> trademark disclaimer, which helps but is not a licence. Worth a real decision
> before you scale.

---

## 5. Guideline 2.1(b) — IAP products not submitted **[you]**

Nothing to fix in code. The catalog is complete and server-authoritative; the
products simply were never attached to the build for review.

**The complete catalog — exactly 8 products.** Verified against
`backend/src/subscription/iap-validation.service.ts`,
`backend/src/stepovr/stepovr.constants.ts` (`POINTS_PACKS`) and
`frontend/src/app/core/iap.service.ts`:

| Product ID | Type | Price | Grants |
|---|---|---|---|
| `stepovr_pro_lifetime_v2` | Non-consumable | $29.99 | Pro forever |
| `stepovr_pro_monthly` | Auto-renewable sub | $2.99/mo | Pro |
| `stepovr_pro_yearly` | Auto-renewable sub | $14.99/yr | Pro |
| `stepovr_points_100` | Consumable | $0.99 | 100 Points |
| `stepovr_points_210` | Consumable | $1.99 | 210 Points |
| `stepovr_points_550` | Consumable | $4.99 | 550 Points |
| `stepovr_points_1200` | Consumable | $9.99 | 1200 Points |
| `stepovr_points_2800` | Consumable | $19.99 | 2800 Points |

> ⚠️ Do **not** create the v2 Points SKUs (`250` / `700` / `1500` / `3400`).
> They were replaced by the v3 ladder in code before any console setup. Apple and
> Google product IDs are **permanent per account even after deletion** — creating
> a wrong one burns that ID forever (this is exactly why lifetime is on a `_v2`
> suffix already).
>
> Note `stepovr_pro_anchor_v3` if you grep for it — that string exists only in
> backend test fixtures. It is **not** a product. Don't create it.

### App Store Connect

1. **Monetization → Subscriptions**: create a Subscription Group (e.g. "Stepover
   Pro"), then add `stepovr_pro_monthly` ($2.99) and `stepovr_pro_yearly`
   ($14.99) inside it. Both must be in the **same** group so users can upgrade
   between them.
2. **Monetization → In-App Purchases**: create `stepovr_pro_lifetime_v2` as
   **Non-Consumable**, and the five `stepovr_points_*` as **Consumable**.
3. Reprice `stepovr_pro_lifetime_v2` to the **$29.99** anchor. Existing $4.99
   owners keep Pro via restore.
4. For **every one of the 8**, fill in:
   - Display name + description
   - **App Review screenshot** ← *this is the specific blocker Apple named.*
     Screenshot the actual in-app purchase sheet showing that product. Any legible
     1284×2778 (or similar) image of the real UI is accepted; a placeholder is not.
   - Review notes (e.g. "Points are a soft in-app currency; open the Shop from the
     centre navbar slot to reach this purchase.")
5. Each product's status must reach **"Ready to Submit"**. A product stuck in
   "Missing Metadata" is what produced this rejection.
6. **Attach them to the build**: on the version page, scroll to *In-App Purchases
   and Subscriptions* and add all 8. First submissions must include them here or
   they are reviewed separately — and Apple explicitly asked for a new binary.
7. Sandbox-test before submitting (per `CLAUDE.md`): pack credits exactly once;
   kill the app mid-purchase and confirm the credit still lands; refund produces a
   negative ledger row; old lifetime restores.

### Google Play Console

Same 8 IDs — they must match exactly, the backend validates against one list.

1. **Monetize → Products → In-app products**: create `stepovr_pro_lifetime_v2`
   and the five `stepovr_points_*`. Play does not distinguish consumable from
   non-consumable at creation — consumption is a client/server behaviour, which
   your `record_iap_consumption` path already handles.
2. **Monetize → Products → Subscriptions**: create `stepovr_pro_monthly` and
   `stepovr_pro_yearly`, each with a base plan (auto-renewing, monthly/yearly)
   and the prices above. **Activate** the base plans — a subscription with an
   inactive base plan is invisible to the app.
3. Set each product to **Active**. Inactive products silently fail to load.
4. Play requires an **uploaded release on a track** (internal testing is enough)
   before IAPs resolve. Licence-test accounts: **Setup → License testing**.
5. Verify `Monetize → Monetization setup` has a linked merchant account, or
   nothing purchasable will appear.

---

## 6. Ad units — unrelated to this rejection, but blocking value delivery

`environment.prod.ts` has `admobPowerRewardedIos` and `admobPowerRewardedAndroid`
**empty**. The watch-ad-for-a-power-charge row stays hidden until those exist.
Per `CLAUDE.md` §2, create the units in AdMob, point their SSV callbacks at the
right endpoints, and set `ADMOB_POINTS_AD_UNITS` / `ADMOB_DUEL_AD_UNITS` in the
backend env — without that allowlist another AdMob account can mint rewards for
arbitrary users. Not required to pass review; do it before scaling.

---

## 7. Deploy and build — the actual command sequence

### 7.1 Database (do this first)

Apply `supabase/migrations/20260712000000_leaderboard_consent.sql` via the
Supabase SQL editor (this repo has no `supabase/config.toml`, so there is no CLI
`db push` path). Verify:

```sql
select count(*) filter (where leaderboard_consent_at is not null) as consented,
       count(*) as total
from profiles;
```

### 7.2 Backend (Railway)

Deploy after the migration lands. Pre-flight:

```bash
cd backend
npx tsc -p tsconfig.build.json --noEmit   # clean production typecheck
npx jest                                   # 1939 passing
```

### 7.3 Web (Vercel) — required for the Support URL fix

```bash
cd frontend
npm test                                   # 1069 passing
npx ng build --configuration production
```

Deploy, then confirm `https://stepover.xyz/support` and
`https://stepover.xyz/privacy` both render real pages.

### 7.4 Version bumps (manual — see §0)

```bash
# repo root
echo "0.10.1.3" > VERSION
echo "1.0"      > MARKETING_VERSION
```

Then by hand:
- `frontend/android/app/build.gradle` → `versionCode 41` → **42**
- `frontend/ios/App/App.xcodeproj/project.pbxproj` → `CURRENT_PROJECT_VERSION = 30` → **320**
  (two occurrences, Debug + Release — change both)

Leave `versionName` and `MARKETING_VERSION` in those files alone; `cap:sync`
rewrites them from `/MARKETING_VERSION`.

### 7.5 Native sync

```bash
cd frontend
npm run cap:sync
```

This regenerates `build-info.ts`, runs the production build, copies the bundle
into `ios/App/App/public` and `android/app/src/main/assets/public`, patches the
Podfile and runs `pod install`.

**Confirm the tip removal actually made it into the shipped bundle** — this is
the check that would have caught the repeat rejection:

```bash
grep -rl "Buy me a coffee" ios/App/App/public/ android/app/src/main/assets/public/
# must print nothing
```

### 7.6 iOS build

```bash
npm run cap:ios
```

In Xcode: select **Any iOS Device (arm64)** → **Product → Archive** → Distribute
App → App Store Connect → Upload. Confirm the Identity pane reads **Version 1.0,
Build 320** before archiving.

### 7.7 Android build

```bash
npm run cap:android
```

In Android Studio: **Build → Generate Signed Bundle / APK → Android App Bundle**,
sign with your existing upload key (a new key will be rejected by Play), then
upload the `.aab` to **Play Console → Testing → Internal testing** (or Production
when ready).

---

## 8. Resubmit

1. ASC → the **1.0** version record → confirm build **320** is attached.
2. Confirm all **8 IAPs** are attached to the version and "Ready to Submit".
3. Confirm the clean screenshots are uploaded for **every** device size.
4. Confirm **App Information** has both the Support URL and the Privacy Policy URL.
5. In **App Review Information → Notes**, reply to each finding. Draft:

> **3.1.1** — The external Ko-fi tip link and its modal have been removed from
> the app entirely. There is no longer any tipping or donation mechanism in the
> binary; all payments go through In-App Purchase.
>
> **2.1(b)** — All 8 In-App Purchase products (1 non-consumable, 2
> auto-renewable subscriptions, 5 consumable Points packs) are now submitted with
> App Review screenshots and attached to this build.
>
> **4.1(a)** — The screenshot containing a third-party club crest has been
> replaced. We do not claim rights to that mark. The app icon contains no
> third-party content.
>
> **1.5** — The Support URL was a typo (`stepovr.xyz`, which does not resolve).
> It now points to `https://stepover.xyz/support`, a live support page with
> contact details and FAQs.
>
> **5.1.2** — Scores are no longer published without consent. Users must
> explicitly opt in before their username, country and scores appear on the
> public leaderboard, and this is now enforced **server-side**: every leaderboard
> query filters on a stored consent timestamp, so a user who declines or
> dismisses the prompt is never published. A Privacy Policy URL is also set in
> App Information.

6. Provide a **demo account** in App Review Information — the reviewer needs one
   that can reach the Shop and the leaderboard.

---

## 9. Post-approval follow-ups

- Flip `powers.ranked` in `app_settings.feature_flags` once the anomaly
  integration is verified in prod (ships dark today).
- Google consumable refunds arrive via the **Voided Purchases API**, not RTDN,
  and are **not yet polled** — refunded Android Points are currently not clawed
  back.
- Decide the in-game club-crest licensing question (§4).
