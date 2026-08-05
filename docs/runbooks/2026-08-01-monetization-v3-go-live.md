# Monetization v3 — go-live runbook (manual console steps)

> State when written (2026-08-01): DB migrations `20260707`–`20260711` applied;
> backend live on Railway (fix #343); frontend live on Vercel; flags
> `powers.normal` ON / `powers.ranked` ON (your override) / `powers.duel` OFF.
> Verified against origin/main — PRs #340/#341 (Mundial 2026) added NO IAP
> products (event quizzes are Points-priced in-app, not store products).

## 1. App Store Connect — 8 products total

**Create the 5 consumables** (Monetize → In-App Purchases → Create, type
*Consumable*). Product IDs must match EXACTLY — the backend credits from
`POINTS_PACKS` by id:

| Product ID | Price | Suggested display name |
|---|---|---|
| `stepovr_points_100`  | $0.99  | 100 StepOvr Points |
| `stepovr_points_210`  | $1.99  | 210 StepOvr Points (200 + 10 bonus) |
| `stepovr_points_550`  | $4.99  | 550 StepOvr Points (500 + 50 bonus) |
| `stepovr_points_1200` | $9.99  | 1,200 StepOvr Points (1,000 + 200 bonus) |
| `stepovr_points_2800` | $19.99 | 2,800 StepOvr Points (2,000 + 800 bonus) |

⚠️ Do NOT create the v2 ids (`stepovr_points_250/700/1500/3400`) — replaced in
code before any console setup ever happened.

**Subscriptions** (one group, e.g. "StepOvr Pro"): `stepovr_pro_monthly_v2`
$2.99/month and `stepovr_pro_yearly` $14.99/year — create both. (The plain
`stepovr_pro_monthly` ID was created-and-deleted in ASC in the past and is
burned at the team level forever, same story as the lifetime SKU. Yearly
carries an old deprecation TODO in code but the shipped client still sells
it.)

**Non-consumable** `stepovr_pro_lifetime_v2`: already exists from the $4.99
launch window — **reprice to $29.99**. Existing $4.99 owners keep Pro via
restore. Store listing copy: "Founders price" forward-looking framing ONLY —
never a crossed-out reference price that was not actually charged.

Each new IAP needs localized name/description + a review screenshot, and IAPs
go to review **attached to your next app version submission**.

⚠️ **A subscription needs TWO localizations, not one — this is the trap.** It
only leaves *Missing Metadata* (and StoreKit only returns it to the app) when
BOTH the product AND its **subscription group** carry an App Store
localization. The group's localized display name lives on a different screen
from the product's, and the product looks finished without it. Symptom: the
plan never appears in the upgrade sheet on device while everything reads fine
in ASC. Confirmed 2026-08-06 — a missing group localization was the only thing
blocking `stepovr_pro_yearly`.

Debugging any "product doesn't appear" report: the sheet renders a plan row
only when the native store returns that product (`upgrade-modal.ts` `plans()`
skips a null product; the shop drops packs with no `price`), so a missing row
always means the store returned nothing. Run from Xcode and read the
invalid-product-identifiers list StoreKit logs — that separates "ASC metadata
incomplete" from "stale build that never asked for the id".

## 2. Google Play Console — the same 8

Products → In-app products: the same 5 consumable ids/prices + the
`stepovr_pro_lifetime_v2` reprice. Subscriptions: `stepovr_pro_monthly_v2` /
`stepovr_pro_yearly` with matching base plans.

Known gap (documented in CLAUDE.md): Google consumable refunds arrive via the
**Voided Purchases API**, which the backend does not poll yet — an Android pack
refund will NOT claw Points back or trigger the refund-and-keep guard until
that lands.

## 3. AdMob — one NEW unit pair + three Railway env vars

The points rewarded units already exist (they're live in
`environment.prod.ts`: iOS `…/8084587342`, Android `…/7729899558`).

1. **Create the POWER rewarded units** (one iOS, one Android), type *Rewarded*.
   In each unit's advanced settings enable **Server-side verification (SSV)**
   with callback URL:
   `https://football-quizball-production.up.railway.app/api/ads/ssv/power`
2. While there, **verify the points units' SSV URL** is
   `…/api/ads/ssv/points` (v2 manual step — worth confirming it was done).
3. **Railway env** (service `football-quizball`) — NONE of these are set today,
   which leaves the C-1 cross-advertiser mint risk open on all three flows:
   - `ADMOB_POWER_AD_UNITS`  = the two new power unit ids, comma-separated
   - `ADMOB_POINTS_AD_UNITS` = the two points unit ids
   - `ADMOB_DUEL_AD_UNITS`   = the legacy duel unit id(s)
   Order of operations per CLAUDE.md: unset → grants work but warn. Watch one
   live callback in the Railway logs first and copy the EXACT `ad_unit` string
   from it — a mistyped allowlist silently rejects legitimate grants.
4. **Frontend unit ids**: paste the two new power unit ids into
   `frontend/src/environments/environment.prod.ts`
   (`admobPowerRewardedIos` / `admobPowerRewardedAndroid`) → commit → deploy.
   Until BOTH the env var and these ids exist, the watch-ad-for-a-charge row is
   hidden by design — nothing breaks, it just doesn't appear.

## 4. Native builds (Capacitor)

The web app is live, but iOS/Android users need a new store build to get v3:
`npx cap sync` → build/archive in Xcode + Android Studio → submit, with the
new IAPs attached to the iOS submission. This is also the build App Review
sees the Founders-price screen on.

## 5. Feature flags — when you're ready for duel powers

`app_settings.feature_flags` currently merges to
`{normal: true, ranked: true, duel: false}`. To light duels up, set the stored
JSON's powers object to include `"duel": true`. Propagates within 5 minutes
(Redis TTL) or immediately after `redis-cli del config:feature_flags`. Client
and server both gate on it independently.

## 6. Sandbox test checklist (before store review)

- Pack purchase → credited exactly once (ledger row `iap:{txn}`), balance +N.
- Kill the app mid-purchase → relaunch → store retries → still exactly one credit.
- Refund a pack (Apple sandbox) → negative ledger row, and if the balance goes
  negative: cosmetics/quiz unlocks bought after that pack's credit are
  suspended (v3 refund-and-keep guard) and return when the balance recovers.
- Old $4.99 lifetime account → Restore Purchases → Pro restored.
- Watch-ad-for-charge end-to-end on TestFlight once the AdMob unit is live:
  0-charge power tap → sheet ad row → watch → "+1 charge" lands within ~15s.
- Cosmetics: purchase, equip, ELO-gate refusal on the hardcore line;
  Streak Freeze purchase → bank cap 2 → missed day preserves the streak.

## 7. Repo/DB housekeeping

- The working tree holds a SEPARATE in-flight session (App Review consent work:
  `20260712000000_leaderboard_consent.sql` + profile/onboarding changes). That
  migration is NOT on main and NOT applied — its CLAUDE.md note says apply it
  **before/with** its own backend deploy (the leaderboard reads will 400
  otherwise). Keep that ship's ordering; it is independent of v3.
- Delete stale local branches (`feat/monetization-v3-phase1`,
  `fix/ads-module-auth-import`, `fix/ads-authmodule`) — main squash-merged
  them, they will never fast-forward.
- Optional insurance from the boot-crash incident: a CI step that runs
  `node dist/main` with dummy env and waits for Nest's listen line would catch
  DI-wiring crashes (like the AdsModule/AuthModule miss) before deploy.
