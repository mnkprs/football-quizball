# Monetization v2 — Implementation Phases

> Companion to **`docs/MONETIZATION_PLAN.md`** (the canonical v2 spec — model,
> prices, integrity invariants, rationale). This doc is the build order: each
> phase is independently shippable, in dependency order, with file-level
> touchpoints verified against the codebase on 2026-07-30. Branch:
> `feat/monetization-v2`.
>
> Phases 1–3 are server/infra work with near-zero user-visible change. Nothing
> user-visible ships before its server foundation exists (spec §8).

## Ground rules (all phases)

- **Repo gotchas apply**: new `SECURITY DEFINER` functions declare
  `SET search_path = public, pg_temp`; new `profiles` columns must be added to
  `SupabaseService.getProfile`'s explicit column list + `Profile` interface +
  dummy-user fallback (`backend/src/common/interfaces/profile.interface.ts:28`,
  `backend/src/supabase/supabase.service.ts:70`); migration filenames sort
  after the current max (`20260702000000_…`; next free stamp `20260703000000_*`).
- **Server-authoritative money**: the client never computes a Points balance,
  never applies a power effect, never grants itself anything. Every mutation is
  an RPC with an idempotency key.
- **Feature flags**: staged rollout via the existing `app_settings` table +
  `GET /api/config/feature-flags` (`backend/src/config/config.controller.ts`).
  New flags: `points_economy`, `powers_normal`, `powers_ranked`, `ads_v2`,
  `iap_v2`.
- **Analytics**: each phase adds its events from spec §7 via
  `frontend/src/app/core/analytics.service.ts`; funnel events land in the same
  phase as the feature, never later.
- **Tests**: backend follows the existing ratchet (`npx jest` from `backend/`,
  mock-at-service-boundary; CAS/guard assertion recipes in
  `backend/test/helpers/README.md`). Frontend Vitest specs stubbing
  `AdService` must keep stubs in sync as its surface shrinks (Phase 6).

---

## Phase 1 — Points ledger + atomic RPCs

**Goal:** server-authoritative Points with an audit trail. Everything else
stands on this.

**Scope**
- Migration `20260703000000_points_ledger.sql`:
  - `points_ledger` (append-only): `id`, `user_id`, `delta` (±int),
    `balance_after`, `reason` (enum-like text: `streak_claim`, `ad_reward`,
    `achievement`, `tier_promotion`, `quiz_drip`, `power_recharge`,
    `streak_freeze`, `quiz_unlock`, `pack_purchase`, `admin_adjust`, …),
    `idempotency_key` (unique, nullable for legacy backfill), `ref_id`
    (e.g. store transaction id, ad transaction id), `created_at`.
  - `grant_points(p_user_id, p_amount, p_reason, p_idempotency_key, p_ref_id)`
    and `spend_points(…)` RPCs: single transaction = balance mutation on
    `profiles.stepovr_points` + ledger insert; spend fails loud on
    insufficient balance (JSONB result, no silent clamp); duplicate
    idempotency key → idempotent success returning the original row.
    `SECURITY DEFINER`, `search_path` pinned, service_role-only (same GRANT
    pattern as `20260630000000_stepovr_points.sql`).
- New `backend/src/points/` module: `PointsService` (`grant`, `spend`,
  `getBalance`, `getLedger`) wrapping the RPCs via `SupabaseService`; no
  controller yet except `GET /api/points/ledger` (own history, `AuthGuard`).
- Reroute existing flows through the ledger:
  - `claim_daily_streak_reward` (`supabase/migrations/20260701000000_…`,
    called from `backend/src/streak/streak.service.ts`) → rewrite RPC to
    insert a ledger row (reason `streak_claim`, key = `streak:{user}:{date}`).
  - `spend_points_unlock_quiz` (`backend/src/event-quiz/event-quiz.service.ts:127`)
    → same treatment (reason `quiz_unlock`, key = `unlock:{user}:{quiz_key}`).
  - Drop the orphan `award_stepovr_points` RPC (no TS caller exists) in favor
    of `grant_points`.

**Acceptance**
- Concurrent double-claim / double-spend tests prove exactly-once semantics
  (idempotency key + `FOR UPDATE`).
- Ledger `balance_after` always equals replayed sum — add an integrity check
  script under `backend/scripts/`.
- Existing streak-claim and quiz-unlock endpoints behave identically from the
  client's perspective (no frontend change in this phase).

---

## Phase 2 — Security hardening (money-path prerequisites)

**Goal:** close the identity/ownership holes before currency can be bought.

**Scope**
- Apply the existing `UserIdMatchGuard`
  (`backend/src/auth/user-id-match.guard.ts` — built, spec'd, registered in
  `auth.module.ts`, currently used by zero controllers) to every endpoint
  accepting a body/query `user_id`; inventory those endpoints as the first
  task of the phase.
- Consumable-consumption design (implemented in Phase 7, decided here):
  `iap_consumptions` table keyed by store `transaction_id` (unique), status
  (`credited`/`refunded`), linked 1:1 to a `points_ledger` row via
  `idempotency_key = 'iap:{transaction_id}'`. Reuses the claim/409 semantics
  already present in `subscription.controller.ts` (`findUserByTransactionId` +
  Redis lock) — entitlement idempotency exists; consumption records are the
  new piece.
- Ops (not code): set `ADMOB_DUEL_AD_UNITS` on Railway
  (read in `backend/src/ads/ads-ssv.service.ts:52`; open security item C-1) —
  confirm exact `ad_unit` string from a real callback log first.

**Acceptance**
- Guard applied: request with `body.user_id ≠ req.user.id` → 403, covered per
  endpoint by spec tests (guard spec exists as the template).
- SSV logs show allowlist active (no more "unset" warning).

---

## Phase 3 — Rewarded → Points unification

**Goal:** one ad economy. Rewarded video grants Points; the two bespoke grant
flows retire.

**Scope**
- Migration `2026070400…_points_ad_ssv.sql`: `grant_points_from_ad` RPC —
  clone the dedup pattern of `grant_duel_bonus_from_ad`
  (`20260624000001_duel_ad_bonus_ssv.sql`: unique `transaction_id`, duplicate
  → no-op success), writing through `grant_points` (reason `ad_reward`,
  key = `ad:{transaction_id}`), daily cap **5/day** enforced in the RPC.
- Backend: `GET /api/ads/ssv/points` on `backend/src/ads/ads.controller.ts`,
  reusing `AdsSsvService`'s `parse`/`verify`/key-cache machinery unchanged;
  same env allowlist.
- Frontend (`frontend/src/app/core/ad.service.ts`,
  `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts`):
  - Rewarded CTA becomes "Watch an ad → +20 Points" (all contexts).
  - **+10 logos becomes a Points sink**: new `POST /api/logo-quiz/unlock-bonus-logos`
    spends via `spend_points` and bumps `logo_bonus_count` (keeps the
    showcase behavior from `20260702000000_logo_bonus_showcase.sql`); the
    client-trust `grant-bonus-logos` grant endpoint is removed.
  - **+1 duel becomes a Points sink** (spend → `daily_duel_bonus`, same
    today-only +1 cap folded into `check_duel_quota`); `/api/ads/ssv/duel`
    stays temporarily for old clients, removed after a version gate via the
    existing force-update mechanism.

**Acceptance**
- SSV round-trip test: signed callback → Points ledger row, duplicate
  callback → no double credit; 6th ad of the day → no credit, HTTP 200.
- Old app versions keep working until the version gate flips.

---

## Phase 4 — Powers backend

**Goal:** charge-based powers, applied server-side, recorded per answer.
Spec §2 invariants are hard requirements.

**Scope**
- Migration `2026070500…_powers.sql`:
  - `user_power_charges` (`user_id`, `power` text enum: `fifty_fifty`,
    `time_plus`, `skip`, `second_chance`, `double_points`, `letter_reveal`,
    `charges` int ≥ 0); starter grant (2× `fifty_fifty`, 2× `double_points`)
    on profile creation.
  - `recharge_power(p_user_id, p_power, p_bundle)` RPC → spends via
    `spend_points` (prices/bundles from spec §2) + increments charges, one tx.
  - `consume_power_charge(…)` RPC → decrement-if-positive, fails loud at 0.
  - `elo_history.power_used` (text[], nullable) — the per-answer record the
    anomaly service reads.
- New `backend/src/powers/` module: `PowersService` + endpoints
  (`GET /api/powers` inventory, `POST /api/powers/recharge`,
  `POST /api/powers/use` scoped to an active session/question).
- Server-side application, wired into the four scoring paths:
  - `fifty_fifty`: server selects the two removed wrong options and returns
    them; question payloads never contain the answer client-side already —
    keep it that way.
  - `double_points`: applied at scoring inside `submitAnswer`
    (`backend/src/solo/solo.service.ts:305`,
    `backend/src/logo-quiz/logo-quiz.service.ts:287`,
    `backend/src/game/game.service.ts:249`,
    `backend/src/duel/duel.service.ts:974`) — multiplies **Points earnings
    only**, never ELO (`elo.service.ts` untouched by design).
  - `skip` / `time_plus` / `second_chance` / `letter_reveal`: per-mode
    session-state changes in the same services.
- **Hardcore enforcement**: `POST /api/powers/use` rejects when the session is
  hardcore (`logo-quiz.service.ts` hardcore flag / `commit_logo_quiz_hardcore_answer`
  path, anti-cheat mode `logo_quiz_hardcore`) — server-side, not UI-hidden.
- **Anti-cheat integration**: `AnomalyFlagService.checkSustainedAccuracy`
  (`backend/src/common/anti-cheat/anomaly-flag.service.ts`) reads
  `elo_history` — exclude or discount power-assisted answers so paying users
  aren't false-positived and hardcore stays provably clean.

**Acceptance**
- Power use with 0 charges → 4xx, no state change. Hardcore power use → 4xx.
- 2x affects Points ledger delta, ELO delta identical with/without power
  (regression-tested on solo + logo).
- Anomaly spec: synthetic 95%-accuracy run flagged without powers, not flagged
  when accuracy is 50/50-assisted.

---

## Phase 5 — Powers frontend

**Goal:** the buy-use loop, in one canonical place.

**Scope**
- Power bar rendered by the **canonical question chrome**
  (`frontend/src/app/shared/` `so-question-chrome` + `app-game-question
  hostsChrome`) so solo/logo/duel/news/event inherit one implementation —
  modes still on hand-rolled reveals (daily, mayhem, legacy blitz/BR) get
  powers only when they migrate to the chrome (tracked as part of the
  de-quarantine work, not this plan).
- Charge inventory + recharge bottom sheet (Points balance, bundle prices,
  "get more Points" → rewarded ad or pack when Phase 7 lands).
- Rollout: `powers_normal` flag first (daily/news/themed/event), then
  `powers_ranked` (solo/logo/duel) after anomaly integration is verified in
  prod data. Hardcore UI shows a "no powers" badge (the differentiator, not a
  limitation).
- Analytics: `power_used {mode, power, ranked}`, `power_recharge {power, bundle}`,
  `points_spent {sink}`.

**Acceptance**
- Vitest specs for the power bar (chrome-level, one suite); duel shows
  opponent power usage in match detail post-game (transparency rule, spec §2).

---

## Phase 6 — Ads restructure (rewarded-only)

**Goal:** delete interstitials + banners entirely; rewarded is the only format.

**Scope**
- `frontend/src/app/core/ad.service.ts`: remove `onAnswerSubmitted`,
  `onGameEnd`, `tryShowInterstitial`, `preloadInterstitial`,
  `showTestInterstitialNow`, `showEndScreenBanner`, `showLobbyBanner`,
  `hideBanner` and the session/throttle bookkeeping; keep init, consent, and
  `showRewardedAd`.
- Call sites (verified): `features/solo/solo.ts`,
  `features/logo-quiz/logo-quiz.ts`, `features/event-quiz/event-quiz.ts`,
  `features/duel/duel-play.ts`, `features/game/game.ts`,
  `_legacy/blitz/blitz.ts` — strip calls; remove the
  `stepovr-has-end-banner` body-class machinery and the
  `endscreen-scoreboard` bottom-space reservation.
- Update every component spec that stubs the removed `AdService` methods
  (repo gotcha: specs must stub ad methods — the stub list shrinks).
- Consent: with no banners/interstitials, review UMP flow for
  rewarded-only + ATT copy; debug panel (`settings-sheet` 7-tap) loses its
  interstitial test actions.
- Gate with `ads_v2` flag so it can flip per-platform if revenue surprises.

**Acceptance**
- No interstitial/banner code paths remain (grep-clean); frontend `npm test`
  green; a full game session on device shows zero unrequested ads.

---

## Phase 7 — IAP catalog v2

**Goal:** Points packs (consumables), Pro subscription, lifetime reprice.

**Scope**
- Store setup (ops): products from spec §4 (`stepovr_points_250/700/1500/3400`
  consumables; `stepovr_pro_monthly_v2`, `stepovr_pro_yearly` subs; reprice
  `stepovr_pro_lifetime_v2` to $29.99). Existing $4.99 purchasers restore to
  full Pro — restore path already keys on the SKU, verify with a sandbox
  restore test.
- Backend (`backend/src/subscription/`):
  - Consumables: `iap_consumptions` (Phase 2 design) + credit via
    `grant_points` (reason `pack_purchase`, key `iap:{transaction_id}`) inside
    the existing validate-receipt flow (`subscription.controller.ts`,
    `iap-validation.service.ts` — `validateGoogleProduct` for Android
    consumables, Apple transaction validation for iOS). Refund notifications
    (`apple-notification`/`google-notification` handlers) write a negative
    ledger row (`admin_adjust`/`refund`) — balances may go negative; that's
    correct and visible.
  - Subscriptions: reuse the dormant subscription handling (expiry via
    `subscription_expires_at`, RTDN/ASN notifications already parsed);
    `GET /subscription/status` extended with points balance + power charges
    so the client hydrates in one call.
- Frontend: `iap.service.ts` registers the 7 products (consumable handling in
  `cordova-plugin-purchase`: `finish()` only after server credit confirm);
  `upgrade-modal` becomes the paywall per spec §4 (annual-first, lifetime as
  anchor, Points packs in the recharge sheet from Phase 5).
- Analytics: `paywall_view/purchase`, `pack_purchased`.

**Acceptance**
- Sandbox matrix: buy each pack (credit exactly once, kill-app-mid-purchase →
  credited on next validate), refund → negative ledger row, sub
  purchase/renew/expire → `is_pro` transitions, old $4.99 lifetime restore →
  Pro. `iap-stats.service.ts` counters extended to consumables.

---

## Phase 8 — Cosmetics shop (LATER)

Points sinks with zero gameplay surface: crests, confetti styles, profile
kits, tier flair (7-tier ladder, Sunday League→GOAT — cosmetic-only per
founder decision). New `user_cosmetics` table + equip state on profile;
storefront in profile. Detail deferred until Phases 1–7 are in prod.

## Phase 9 — Season Ticket (LATER, gated)

Football-calendar pass per spec §6. **Hard gate:** two event quizzes shipped
on calendar first (the event-quiz engine + registry is the content machine).
Free + paid track; rewards = cosmetics (Phase 8), Points, exclusive event
quizzes. Do not start before the gate is met.

---

## Sequencing summary

```
1 ledger ──► 3 rewarded→points ──► 4 powers BE ──► 5 powers FE
2 hardening ─┘                                      6 ads v2 (parallel w/ 5)
                                                    7 IAP v2 (needs 1,2)
                                                    8 cosmetics ► 9 season
```

Phases 1+2 can land in one release train (invisible). 3 ships with the flag
off, flips after SSV verified in prod logs. 4–6 are one user-facing release
("Powers update"). 7 is its own release with store review lead time.
