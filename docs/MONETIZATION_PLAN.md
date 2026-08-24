# Monetization Plan v2 — Hybrid: Pro + Points Economy + Rewarded Ads

> **Status (2026-07-29): CANONICAL.** This replaces the v1 plan (single $4.99
> lifetime unlock + interstitial/banner ads). Decided with the founder; the
> rationale notes below record *why* so future work doesn't re-litigate.
> Nothing here ships until its **server foundations** (§8) are in place.
> The RN rewrite is deferred; this plan targets the current Angular/Capacitor app
> and must survive the migration unchanged (all logic server-side).

## 0. Model at a glance

```
Free tier:    rewarded-only ads → Stepover Points faucet → sinks (powers, freezes, unlocks, cosmetics)
Pro sub:      $2.99/mo · $14.99/yr — no caps, full logo pool, analytics, +50% earned-Points bonus
Lifetime:     $29.99 anchor (existing $4.99 `stepovr_pro_lifetime_v2` buyers grandfathered forever)
Points packs: $1.99 → $19.99 consumable IAPs
Season pass:  LATER — only after two event quizzes shipped on calendar
```

**Removed from v1:** interstitial ads, end-screen banners, non-IAP tips, Stripe fallback.
Interstitials/banners are deleted, not gated — rewarded video is the only ad format.

## 1. Currency: Stepover Points

- **Anchor: 1 Point ≈ 1¢ face value.** Every price below derives from this; tune
  by moving the anchor, not individual prices.
- Balance is **server-authoritative only** (`profiles.stepovr_points` + ledger, §8).
  The client never computes or mutates a balance.
- Existing Points infra (streak claim, quiz unlocks) is retained and folded in.

### Faucets (all server-granted, all capped server-side)

| Faucet | Points | Cap | Notes |
|---|---|---|---|
| Daily streak claim | 20–50 (scales with streak) | 1/day | exists — `claim_daily_streak_reward` |
| Rewarded ad | 20 | 5/day | **replaces** the +10-logos and +1-duel grant flows; one economy, one SSV pipeline (§8.3) |
| Achievement / level-up | 25–100 | one-time each | from existing XP system |
| Tier promotion | 100–500 by tier | one-time each | 7-tier ladder (Sunday League→GOAT) = 6 promotion moments |
| Quiz completion drip | 5–10 | 3/day | habit formation |

Free ceiling ≈ 150–200 Points/day for a maximally-engaged player — deliberately
generous (Points cost nothing; habit is the product). Pro earns +50% on
**earned** Points only (never on purchased packs — keeps Pro out of pay-to-win).
Implemented 2026-08-25 as `pro_faucet_bonus` (ceil(base × 50%)) inside the
three faucet RPCs, credited as a separate `pro_bonus` row next to the base
grant so every by-reason cap and the audit stay untouched; cost telemetry is
`SUM(delta) FROM points_ledger WHERE reason = 'pro_bonus'`. Stacks with the 2x
power on the drip (base × 2 × 1.5).

## 2. Powers (charge-based consumables)

**Decision (founder, 2026-07-29): powers are usable in normal AND ranked modes;
hardcore modes have NO powers.** Rationale: competitive pressure is the purchase
driver — powers confined to casual modes create no urgency to buy. Hardcore is
the powers-free pure-competition tier for integrity-minded players.

### Mechanics

- Powers are **not unlimited**: each power type holds **charges** (inventory).
  Using a power consumes one charge. Recharges are bought with Points.
- New accounts get a **starter grant** (e.g., 2 charges of 50/50 + 2x) so the
  mechanic is tasted before it's bought.
- Out of Points + want charges → buy a Points pack (IAP). That is the funnel.

### Power catalog & recharge pricing

| Power | Effect | 1 charge | 5-pack (~15% off) | 15-pack (~30% off) |
|---|---|---|---|---|
| 50/50 | server removes 2 wrong options | 40 | 170 | 420 |
| +Time | extra answer time | 30 | 130 | 315 |
| Skip | replace question, no penalty | 60 | 255 | 630 |
| Second chance | answer again after a miss | 75 | 320 | 790 |
| 2x Points | doubles **Points earned** that game | 50 | 210 | 525 |
| Letter reveal (logo quiz) | reveals a letter of the name | 35 | 150 | 370 |

Mode-native powers (blitz +5s, BR shield/revive) follow the same pattern when
those modes de-quarantine.

### Integrity rules (non-negotiable invariants)

1. **ELO/rating is never directly purchasable or boostable.** 2x multiplies
   Points earnings only. Answer-powers may influence match outcomes (accepted,
   by decision above) but no power ever writes to a rating.
2. **Hardcore = zero powers**, enforced server-side (power-use call in a
   hardcore session is rejected, not just hidden in UI).
3. **Power usage is recorded per answer** (`power_used` on the answer record) so:
   - the anomaly-flag service can distinguish power-assisted accuracy from
     cheating (no false positives on paying users), and
   - hardcore leaderboards stay provably clean, and
   - match detail can show power usage (duels: both players see it post-game —
     transparency instead of suspicion).
4. **Duels:** both players may use powers (symmetric access). A future season
   may formalize a pre-game "loadout" (each player picks one power, visible to
   the opponent) — parked, not planned.
5. All power application is **server-side** (§8.2). A client-applied power is a
   cheat vector by construction.

## 3. Sinks (full list)

| Sink | Points | Notes |
|---|---|---|
| Power recharges | see §2 | primary sink |
| Streak freeze | 150 | protects daily streak once |
| Quiz unlock | current price | exists — `spend_points_unlock_quiz` |
| Cosmetics: crests, confetti styles, profile kits, tier flair | 500–2,000 | tiers are cosmetic-only (founder decision) |
| GOAT Challenge entry (weekly, powers-free, prize pool) | 100 | LATER — hardcore already covers "pure" play |

## 4. IAP catalog

| Product | ID (proposed) | Type | Price |
|---|---|---|---|
| Points 250 | `stepovr_points_250` | consumable | $1.99 |
| Points 700 | `stepovr_points_700` | consumable | $4.99 |
| Points 1,500 | `stepovr_points_1500` | consumable | $9.99 |
| Points 3,400 | `stepovr_points_3400` | consumable | $19.99 |
| Pro monthly | `stepovr_pro_monthly_v2` | auto-renew sub | $2.99/mo |
| Pro yearly | `stepovr_pro_yearly` | auto-renew sub | $14.99/yr |
| Pro lifetime | `stepovr_pro_lifetime_v2` (existing) | non-consumable | reprice to $29.99 anchor |

- Existing $4.99 lifetime purchasers keep full Pro forever (restore purchases
  must honor the original SKU at any price).
- **Tips are dropped** (App Store rejection history; the Points/pass SKUs
  replace the sentiment).
- Paywall design: annual-first presentation; lifetime shown as anchor.

### Pro value fence

| Feature | Free | Pro |
|---|---|---|
| Duels | 1/day (+rewarded top-ups) | Unlimited |
| Logo pool | 300 easiest (+grandfathered bonus) — Pro reminder every 20 logos/session | Full 3,000+ |
| Analytics | preview | full |
| Earned-Points bonus | — | +50% on every earned faucet (streak claim, rewarded ad, quiz drip) — its own `pro_bonus` ledger row; never on purchased packs. **Shipped 2026-08-25** (`20260825000000_pro_points_bonus.sql`) |
| Welcome grant (first activation, once per tier) | — | monthly 100 · yearly 500 · lifetime 1,000 Points (`pro_welcome` row, key `pro_welcome:{user}:{tier}`); store refunds claw back exactly the original delta via `revoke_pro_welcome`. Sized under each plan's pack-equivalent so Pro never dominates the pack ladder; the yearly grant is the annual-mix lever. **Shipped 2026-08-25** |
| Ads | rewarded-only, opt-in | same (none needed to hit Points ceiling) |
| Season pass (later) | full price | discount |

## 5. Ads: rewarded-only

- Interstitials and banners **removed entirely** — including the
  `stepovr-has-end-banner` layout machinery and end-screen banner lifecycle.
- Rewarded video = the Points faucet + duel top-up, always user-initiated.
- Every rewarded grant goes through **SSV** (§8.3). No client-trust grants
  remain once the Points faucet replaces `grant-bonus-logos`.

## 6. Season Ticket (parked, gated)

Football-calendar battle pass (~8–10 weeks per phase; $6.99/season one-time;
free + paid track; rewards = cosmetics, Points, exclusive event quizzes).
**Gate:** ship two free event quizzes on calendar first (cadence proof).
The event-quiz engine + registry is the content machine; no new runtime needed.

## 7. Analytics event schema (define before any of this ships)

App is pre-data; these events are the substitute for the validation experiments
we can't run yet. Minimum set:

```
paywall_view {source, variant}        points_earned {reason, amount}
paywall_purchase {sku, price_tier}    points_spent {sink, amount}
power_used {mode, power, ranked}      power_recharge {power, bundle}
ad_reward_granted {placement}         streak_freeze_used
pack_purchased {sku}                  quiz_unlocked {quiz_key}
```

Launch gates (from soft-launch data): sub start-rate ≥1.5%, ≥60% annual mix;
Points: ≥5% of WAU spends in week 1; rewarded engagement ≥15% of DAU.

## 8. Server foundations (build order — nothing above ships before these)

1. **`points_ledger` table + atomic RPCs** — append-only ledger (user, delta,
   reason code, idempotency key, created_at); `spend_points` / `grant_points`
   RPCs wrap balance mutation + ledger insert in one transaction.
   `SECURITY DEFINER` ⇒ `SET search_path = public, pg_temp` (repo gotcha).
2. **Server-side power application** — 50/50's removed options chosen
   server-side; 2x applied at server-side scoring; power-use recorded on the
   answer; hardcore sessions reject power calls.
3. **Generic Points SSV endpoint** — extend the `/api/ads/ssv/duel` pattern
   (ECDSA verify, `transaction_id` dedup, daily cap) to Points grants, and
   **set `ADMOB_DUEL_AD_UNITS`** (open security item C-1) before scaling.
4. **Consumable purchase handling** — `validate-receipt` already has two-layer
   idempotency for entitlements (`findUserByTransactionId` claim lookup + Redis
   concurrent-dupe lock). Consumable Points packs need what entitlements don't:
   **per-transaction consumption records** (Apple consumables disappear from
   receipts once finished), credited through the points ledger (§8.1) exactly
   once per store transaction. Mandatory before packs ship — these are money
   bugs with consumables.
5. **Apply `UserIdMatchGuard`** — the guard exists
   (`backend/src/auth/user-id-match.guard.ts`, spec'd, registered in
   `auth.module.ts`) but is applied to zero controllers. Apply it to every
   endpoint that accepts a body/query `user_id`.

## 9. Rollout order

1. §8.1–8.5 server foundations (+ event schema §7)
2. Powers in normal modes + Points sinks/faucets; remove interstitials/banners;
   unify rewarded grants into Points
3. Powers in ranked (with anomaly-flag integration); hardcore enforcement
4. IAP: Points packs + Pro sub + lifetime reprice (RevenueCat or hardened
   in-house — decide at implementation; audit holes must be closed either way)
5. Cosmetics shop
6. Season Ticket (after cadence gate)
