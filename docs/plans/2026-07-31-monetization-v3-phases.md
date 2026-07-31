# Monetization v3 — build phases

> Spec: `docs/plans/2026-07-31-monetization-v3-advisory.md` (decisions locked 2026-07-31).
> Format mirrors `2026-07-30-monetization-v2-phases.md`. Each phase is releasable on its own.

## Phase 1 — Solo split: normal (±Score) / hardcore (ELO) ✅ (this branch)

- Migration `20260707000000_solo_split.sql`: `solo_weekly_scores`, `solo_normal_sessions`
  (idempotency + per-answer audit incl. `power_used`), `commit_solo_normal_session`
  (SECURITY DEFINER, `search_path` pinned, service_role-only EXECUTE).
- Backend: `mode` on `POST /api/solo/session` (`normal` | `hardcore`; omitted = hardcore
  for pre-split clients). Normal = MC-4 from MC-friendly categories (HISTORY, GEOGRAPHY;
  `drawOneForSoloMc`), random uniform difficulty, exact-match grading, ±Score engine
  (EASY +2 / MEDIUM +5 / HARD +10 — HARD is the top tier, the pool has no
  EXPERT rows; flat −2, floor 0, streak +3@5/+5@10; a dry tier walks DOWN the
  ladder rather than failing the fetch), weekly-ladder commit at session
  end, `GET /api/solo/score/leaderboard` + `/score/me`. Hardcore = the pre-split ELO path,
  now with `power_used` always NULL on commits.
- Hardcore power guard (the invariant that did NOT previously exist for solo): power mode
  `solo_hardcore` → 403; serve-time sidecar `solo:served:hardcore:{user}:{qid}` checked in
  BOTH `useFiftyFifty` and `useLetterReveal` (forged-mode laundering).
- 2x founder semantics: charge reserved at arm (long TTL — the arm carries across
  sessions), consumed only when it fires on a correct answer; doubles that answer's Score
  gain + the session drip; never doubles losses.
- Drip: normal +5 (≥5 answered; doubled only if 2x FIRED); hardcore +8 (≥5 CORRECT —
  answered-count is farmable in free text). Shared 3/day cap unchanged.
- Flag re-key: solo (normal) → `powers.normal`; `solo_hardcore` unconditionally off;
  logo_quiz stays on `powers.ranked`.
- Points-pack SKU ladder v3 (stores were never set up, so replaced in place):
  100/$0.99 · 210/$1.99 (+5%) · 550/$4.99 (+10%) · 1200/$9.99 (+20%) · 2800/$19.99 (+40%).
- Policy fix: deleted the fabricated "-50% LAUNCH" strikethrough anchor
  (`LAUNCH_ANCHOR_MULTIPLIER`); lifetime now uses forward-looking "Founders price" copy.
- Frontend: lobby hardcore toggle (mirrors logo quiz), weekly-score lobby card, MC via the
  existing `body-mc` + `hiddenOptions` 50/50 path, `SCORE` HUD cell + reveal `deltaLabel`
  (never "ELO", never "Points" — that word is the wallet currency's).

**Ship notes**: apply the migration before/with the backend. Flip `powers.normal` ON at
launch for the score mode; `powers.ranked` stays OFF.

## Phase 2 — Duel powers (advisory §3) ✅

**Shipped (backend)**: migration `20260709000000_duel_powers.sql`
(`duel_games.power_state`, `duel_power_events`, `refund_power_charge`, widened
`cheating_flags.mode`, plus a repair for the `question_started_at` schema drift);
`POST /api/duel/:id/power`; skip + 2x + logo letter-reveal; `FeatureFlagsService`
so `powers.duel` is enforced server-side; anomaly flagger reads duel modes.

⚠️ **Also fixed a pre-existing production bug**: `advanceTimedOutQuestion` issued
its CAS without `.select()`, so a lost race looked identical to a won one and
BOTH clients' `/timeout` calls finalized the duel — duplicating match_history,
duel_wins, DUEL_WIN XP and notifications. Unrelated to powers; it just lives in
the path skip shares.

**Shipped (frontend)**: `<so-power-bar>` inside the duel chrome with a new
`inDuel` mode (the duel owns the spend, so the bar emits `(used)` instead of
calling PowersStore) and `usedCounts` so a capped chip is struck through rather
than offering a doomed tap; "⏭ Opponent skipped" toast; opponent-visible 2x
banner; endscreen power recap; `powers.duel` added to the client flag gate
(defaults false). **No real-money surface inside a live duel** — packs are
suppressed from the recharge sheet with copy saying they're available after the
duel, rather than silently vanishing.

### Original spec

- Hard invariant: duels never write ELO (forfeit −5 exempt). New flag `powers.duel` (default OFF).
- `POST /api/duel/:id/power` (idempotent requestId; caps: skip ×1, 2x ×1, letter_reveal ×2
  logo-duels only). Skip rides the CAS advance: valid only while unclaimed; failed CAS
  refunds the charge but consumes the attempt; skipped question draws a replacement (deck
  slot not consumed); landing a skip refunds opponent charges spent on that question.
  Wrong attempts never block skip (free-text unlimited attempts — founder ruling).
- 2x: reserved at arm, fires on your next claimed question (+2, win check `>=`), armed
  state visible to opponent; auto-release if the duel ends unfired.
- `duel_power_events` audit table (duels lack elo_history rows) → anomaly flagger.
- Wire **skip into solo normal** here too (shared implementation; completes the 50/50 +
  2x + skip trio — letter_reveal is meaningless in MC).
- UX: skip toast, 2x badge, endscreen power recap. No IAP surface inside a live duel;
  Points-recharge only; ad-recharge hidden with "available after the duel" copy.

## Phase 3 — Ad-for-charge SSV (advisory §4) ✅ (backend+frontend; ops: create the AdMob power unit → SSV URL /api/ads/ssv/power, set ADMOB_POWER_AD_UNITS)

- New reward type `GET /api/ads/ssv/power` + `grant_power_charge_from_ad` (tx-deduped,
  service_role-only). **Intent token**: client requests a short-lived server-side ad-intent
  (user, power, expiry); AdMob `customData` carries only the intent id — never a
  client-named power. New AdMob unit(s) + `ADMOB_POWER_AD_UNITS` allowlist.
- Caps: shared pool 5 rewarded ads/day of which max 2 charge-grants; cheap powers only
  (≤50: fifty_fifty, double_points, letter_reveal); 1 charge, never bundles.
- 0-charge sheet: ad row only between questions/session start/end screen ("charge arrives
  for your next question" — never "instantly"); SSV-pending spinner + charge-count poll;
  cap-reached + no-fill states; hidden in live duels and all hardcore.
- De-pressurized cash step: packs behind one deliberate "Go to Shop" tap, not inline.
- Health metric: ad-rescue share of charge acquisition; >30–40% → drop cap to 1/day.

## Phase 4 — Shop (advisory §5) ✅ (center navbar → /shop; deferred: shared Get-Points sheet on every failed sink, age-gated cash suppression, live x/5 ads counter)

- Center navbar slot becomes a `/shop` route (Pro button's modal-trigger retires; five
  touch targets stay five). Sections: Pro hero (Founders price framing) · Points packs ·
  power bundles (1/5/15, Points-priced) · content (event quizzes/bundles, owned-state) ·
  "Earn free Points" row (streak, ads left x/5).
- EU virtual-currency transparency: real-money equivalent on Points-priced items
  ("150 pts ≈ $1.50", disclosed 1¢ basis; never print "1pt = 1¢" beside a non-1¢ pack);
  exact-shortfall top-up path in the shared "Get Points" sheet; every failed sink opens
  that sheet (never a dead-end toast).
- Age-gate → suppress inline cash offers for known minors; neutral copy at fail moments.

## Phase 5 — Hardcore monetization ring (advisory §2) — backend ✅ (cosmetics + Streak Freeze + refund-and-keep guard; deferred: Shop/profile cosmetics surfaces, weekly-ladder cosmetic prizes, Pro competitive perks, repeat-refund account flagging, server-side unlock gate on GET /api/event-quiz/:key — the client gates via the suspension-filtered profile payload, but the serve endpoint itself is a pre-existing open read)

- Codified invariant: *no Points interaction inside a hardcore run — no powers, retries,
  entry fees, or mid-run purchases; session-end faucets apply equally.*
- Prestige cosmetics catalog (titles 150–250, frames 300–500, flair 650–790; hardcore-
  exclusive line gated on hardcore-ELO tier — never raw answer counts). Weekly-ladder
  prizes come from this catalog (cosmetics, NOT wallet Points).
- Content bundles on the event-quiz engine (50–150; quarterly bundle 300).
- Streak Freeze 150 (cap 2 banked).
- **Refund-and-keep guard** (required BEFORE any permanent Points-priced entitlement
  ships): `refund_iap_consumption` suspends entitlements bought in the refund window while
  balance < 0 (unequip cosmetics, re-lock bundles); flag repeat-refund accounts.
- Pro competitive perks: advanced stats dashboard, hardcore leaderboard seasons +
  permanent badges, extra daily duels.

## Store-console checklist (updated for v3)

Create the FIVE v3 packs (`stepovr_points_100/210/550/1200/2800` at $0.99/$1.99/$4.99/
$9.99/$19.99) — the v2 250/700/1500/3400 SKUs must never be created. Subs + lifetime
unchanged ($2.99/$14.99/$29.99). No crossed-out reference prices anywhere in store
listings or app UI. Weekly ladder ships with an in-app rules note once prizes exist
(cosmetic prizes avoid the Apple 5.3.2 contest-rules requirement — keep it that way).
