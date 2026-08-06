# Monetization v3 Advisory — solo normal/hardcore split, duel powers, ad-recharge, Points shop

> Status: **decisions locked 2026-07-31 (founder-approved). Nothing implemented yet.**
> Produced from a 10-agent analysis (codebase scout → 6 design specialists → 3-lens red team:
> exploits / store policy / invariants), then amended with founder rulings on the ±points score,
> duel skip, and 2x consumption. Targets the React Native rewrite; backend + economy design is
> the stable contract.

## TL;DR — the decisions

1. **"Points instead of ELO" must be a non-spendable Score, never wallet Stepover Points.** Correct answers must never touch `points_ledger`. Normal mode = weekly Score ladder; hardcore keeps ELO.
2. **Hardcore's money question is answered by selling AT hardcore players, never IN hardcore**: mode-agnostic sinks (gated cosmetics, content bundles, streak freeze), Pro perks purists value (stats, seasons, extra duels), and their rewarded-ad watches (~$0.65–1.60/user/mo). The hardcore-only-never-pays segment is ~2–4% of MAU — a rounding error, and hardcore's purity is what makes powers sellable everywhere else.
3. **Duel powers: yes** — symmetric access, capped per duel (skip ×1, 2x ×1, letter-reveal ×2 logo-duels only), with "duels never move ELO" promoted to a hard invariant. Expected to become the top recharge driver.
4. **Ad-for-charge: yes, via a new dedicated SSV reward type** (`/api/ads/ssv/power`) with an intent-token binding, a shared daily ad cap, cheap powers only, and honest "next question" copy — never "instantly."
5. **Reject 1000/5000/10000 packs.** Recommended ladder: **100/$0.99 · 210/$1.99 · 550/$4.99 · 1200/$9.99 · 2800/$19.99**. $19.99 is the correct pre-launch ceiling; today's sink depth can't justify a $40–70 SKU.
6. **Shop = the center navbar slot** (upgrade the Pro button into a `/shop` route), one scrollable screen: Pro hero, Points packs, power bundles, content, "earn free Points" row.
7. **Three critical red-team findings** must be fixed regardless of the rest: (a) solo hardcore power-rejection **does not actually exist in the code today**; (b) the ad-for-charge flow is spoofable/arbitrageable without an intent token; (c) the "-50% LAUNCH" fake-anchor pricing in `upgrade-modal.ts` is a fictitious-reference-price violation (EU Omnibus / FTC / App Review) — remove it.

---

## 1. Solo split: Score mode + ELO mode (the critical design catch)

### Why correct answers can never mint Stepover Points

A solo answer takes 12–20s. Even at 1 pt/correct, a decent player mints 150–200 pts/hour — one hour of play exceeds the entire engineered daily faucet ceiling (~125–140/day ≈ $1.25). Every sink becomes self-funded, pack conversion dies, 2x becomes a money printer (buy charges with Points → mint more Points), and MCQ with random picking is trivially LLM-bottable — the anomaly flagger protects ELO, not the wallet. **Hard rule: gameplay's only wallet faucet stays the capped quiz drip.** The founder's "points per question" is a *score*, not the currency — and must never share the word "Points" in the UI. Call it **Score**, distinct icon/color.

### Recommended structure

| | **Normal** | **Hardcore** |
|---|---|---|
| Input | MC, 4 options | Free text |
| Question picking | Random | ELO-adaptive (as today) |
| Powers | 50/50, 2x, **skip** (see below) | None — server-enforced |
| Progression | **±points score** (difficulty-scaled gains, small flat loss) → weekly seasons | **ELO** + tier ladder (unchanged) |
| Leaderboard | Weekly Score tab | ELO/tiers tab (as today) |
| Wallet payout | Quiz drip +5 ×3/day (2x doubles) | Richer drip **+8** (Pro +12, inclusive of the +50% earned multiplier — not stacked) |

- **±points design (founder's direction, 2026-07-31)**: gains and losses per answer, difficulty-scaled. The governing math: with deltas that don't depend on the player's current score, the score **drifts linearly, it never converges to skill** — anyone above a break-even accuracy grows forever, anyone below sinks to the floor. So a static ± system is an *accumulation ladder with stakes*, not a rating — which is exactly right for the powers-enabled casual mode, provided it **resets in seasons** (weekly) so it never ossifies into a lifetime-volume ranking. Skill measurement remains hardcore ELO's job.
- **Recommended deltas**: correct EASY **+2** / MEDIUM **+5** / HARD **+10**; wrong or timeout **flat −2**; **floor at 0** (a visible negative score is an uninstall). Streak bonus: +3 at 5-in-a-row, +5 at 10 (resets on a miss). **2x doubles the gain on that answer only — never the loss.** *(HARD is the top tier: the question pool has no EXPERT rows — `CATEGORY_DIFFICULTY_SLOTS` stops at HARD and nothing seeds above it — so the ladder tops out where the content does. A rolled tier that is momentarily dry walks DOWN the ladder and scores at the tier actually served; normal mode is pool-only with no LLM fallback.)* 2x consumption (founder ruling): the charge is **reserved at arm and consumed only when it fires** on a correct answer; it also doubles the session drip when fired. If the session ends with it unfired, the reservation auto-releases — the player keeps the charge (and the drip is not doubled). Reserve-at-arm rather than check-at-fire, so a single charge can't be armed in two concurrent contexts (e.g. a solo session and a duel) and fire twice. Skip (if wired to solo): no delta, replacement question, consumes a charge. Why flat −2 instead of −1..−10: losses scaled *with* difficulty punish the RNG of random picking; losses scaled *inversely* (easy-wrong = big) are rating-flavored but bleed casual players below ~65% easy-accuracy. Flat −2 keeps loss-aversion tension (which sells 50/50 as insurance) while EV stays positive for casuals (~+1.0/question at 60/45/30% tier accuracy) and strong players climb ~4× faster (~+4.0/question at 95/85/70%) — everyone trends up, skill visibly separates. A 10-question session reads ~10 for a casual, ~40 for a strong player.
- **Weekly seasons**: ladder = raw weekly sum at launch; if grind-topping shows up in data, cap counted sessions (e.g. best 10/day). Season rewards = cosmetics/badges (see prizes note below). Optional later: Duolingo-style weekly divisions.
- **Rejected alternative — reusing the ELO engine displayed as points** (clamp `K·(actual−expected)` to ±1..10): free infrastructure (provisional multipliers, anomaly flagger, tiers), and random picking still works against `question_elo` — but a converging rating stops rewarding volume (weaker retention loop), makes each power purchase nudge rather than progress (weaker monetization), and puts a buyable number back on a skill-shaped metric. Accumulation + seasons beats it on every axis that matters for normal mode.
- **Weekly prizes: cosmetics/badges/frames, NOT wallet Points.** This resolves three red-team findings at once: it preserves the "drip is the only gameplay faucet" audit invariant, removes the cash→2x→Score→prize loop (a disclosure headache under Apple 5.3.2 / EU guidance), and makes bot-farming the ladder pointless. If Points prizes are ever added: service_role-only batch payout, idempotent per (week, user), eligibility gates (account age 7d+, 3+ active days, not anomaly-flagged), fixed top-N not top-%.
- **Hardcore keeps ELO** and inherits the existing leaderboard/tiers unchanged. The mode with random questions and purchasable assists simply *isn't ranked* — label it that way and ELO never carries an integrity asterisk.
- **Hardcore drip gate: ≥5 CORRECT answers** (not ≥5 answered) for the raised amounts — free-text accepts any string, so today's answered-count gate lets a script farm the drip with garbage submissions.

### Which powers fit MC normal

"All 3 powers" needs one substitution: **letter_reveal is meaningless in multiple-choice** (the options are visible). The natural trio is **50/50 + 2x + skip** — skip (60/255/630, currently `available:false`) gets wired for duels anyway, and its implementation is shared. letter_reveal stays a logo-quiz power. Alternative third: time_plus.

### ⚠ Critical: solo hardcore power-rejection does not exist yet

`PowersService.usePower` rejects only `mode === 'logo_quiz_hardcore'`; the mode param is client-supplied, and `useFiftyFifty` fetches any `question_pool` row with no serve-check — returning a `choices` array that contains the correct answer. A solo-hardcore player could call `usePower(mode='solo', fifty_fifty, questionId)` on the free-text question they were just served and collapse it to pick-one-of-two. Required plumbing (do not assume it's inherited):

- New `PowerMode` `solo_hardcore` → 403 in `usePower`.
- Serve-time sidecar `solo:served:hardcore:{user}:{qid}` (mirror of the logo guard) checked in `useFiftyFifty` *and* `useLetterReveal`.
- Hardcore commit path always passes `p_power_used = null`.
- Key the 2x Redis arm on the full mode including hardcore-ness (today an arm on `(user,'solo')` would leak into a hardcore session's drip doubling).

### Flag re-keying (currently a launch-blocker bug in the plan)

`PowersStoreService.powersEnabledFor` gates solo + logo_quiz on `powers.ranked` (default OFF). Under the redesign, solo-normal is the non-ELO Score mode where powers are the whole revenue thesis — shipped as-is, the flagship surface stays dark. Re-key: solo-normal → `powers.normal` (default ON at launch), logo_quiz stays on `powers.ranked` until its own ELO question is settled, `solo_hardcore` unconditionally false. New flag `powers.duel` (default OFF) for duels.

---

## 2. How hardcore makes money (the founder's question, answered)

**Reframe: the feared segment — plays hardcore, plays ONLY hardcore, never pays — is ~2–4% of MAU** (hard-mode opt-in benchmarks: 10–20% ever try, 2–5% exclusive), and ~95% of F2P players never pay anyway. Hardcore's real value is: (1) the **legitimacy anchor** — a visibly power-free tier is what makes powers in normal read as convenience, not pay-to-win; (2) disproportionate D30+ retention; (3) the aspiration tier that keeps normal-mode grinders (the actual buyers) grinding. One "recharge in hardcore" popup destroys that for pennies.

**Codified invariant (reworded to be consistent with the drip):**
> *No Points interaction inside a hardcore run — no powers, no retries, no entry fees, no mid-run purchases. Session-end faucets (drip, streak) apply equally to hardcore.*

### What hardcore players DO buy (rank-ordered, revenue×fit÷build-cost)

1. **Prestige cosmetics** — titles 150–250, leaderboard/profile frames 300–500, animated flair 650–790. The killer move: a **hardcore-exclusive line purchasable only after a hardcore-ELO tier threshold** (NOT a raw answer count — free-text garbage submissions can farm counts; ELO is anomaly-protected). The gate makes the cosmetic proof-of-skill, so buying it *reinforces* hardcore identity. Build: `cosmetics` catalog + owned/equipped, existing `spend_points` reasons, render in leaderboard-row + duel intro.
2. **Content bundles on the event-quiz engine** (cheapest recurring sink — registry entry + seed migration per pack): standard pack 50–80, premium 120–150, quarterly "season bundle" 300 (deliberately above the 2-day faucet ceiling → pack-purchase pressure). Completion badges feed sink #1. Perfectly hardcore-neutral: knowledge, not advantage.
3. **Streak Freeze 150** (already in MONETIZATION_PLAN) — fair-neutral: protects a habit metric, never touches ELO/answers. Cap at 2 banked; mark frozen days if streaks ever rank.
4. **Pro perks for purists** (the current "+50% earned Points" is nearly worthless to them): ① advanced stats dashboard (accuracy by category/difficulty, ELO curves, percentile, hardcore splits — cheap, builds on `elo_history`), ② hardcore leaderboard seasons with permanent badges, ③ extra daily duels (the 1/day fence bites competitors hardest).

**Ad revenue path**: a sink-motivated hardcore player watching 4/5 daily rewarded caps ≈ 80 views/mo ≈ **$0.65–1.60/user/mo** at $8–20 blended eCPM — a third to half of the monthly sub, zero friction. The lever is sink demand: a 500-pt frame they want = capped-out daily watching, and any sink priced 400+ (3+ days of max faucet) is exactly where Points-pack conversion happens. A hardcore want-list of title + frame + 2 packs + freezes totals 1,000–2,000+ pts against a ~125/day faucet.

**Duel powers will not capture purists — and may repel them.** If duel-power adoption is high, consider a no-powers duel queue later; don't build it at launch (pre-release population can't support two queues).

---

## 3. Duel powers — recommended ruleset

Context from code: duels are a **race** (both see the same question; first correct claims it via CAS; first to 5 of max 10), **do not move ELO** (only the −5 no-show forfeit), matchmaking is FIFO, and rewards are XP-only. MONETIZATION_PLAN §2 already blesses symmetric power access in duels.

**Resolution of pay-to-win: symmetric-access, ELO-quarantined.** Both players may use their own charges in every duel; in exchange, promote **"duels never write ELO"** (forfeit −5 exempt) to a hard invariant next to "ELO is never touched by any power." Any future competitive duel ladder = a separate, explicitly power-tolerant rating. Rejected: friendly/ranked split (two duel modes to gate one feature), power-aware matchmaking (fantasy on a FIFO queue), forced parity loadouts (kills the recharge sale — parity comes free from symmetric access + the ad-rescue path).

**Spec** (deviations from founder's wording flagged):

1. **Skip (×1/duel, 60 pts/charge)** — valid only while the question is **unclaimed**. (In normal flow this is automatic — a correct answer advances the duel instantly, so there is no claimed-question UI state to skip from. The rule exists for the in-flight race window: the opponent's correct answer and your skip can cross on the wire, and the server CAS decides which landed first.) If the opponent's correct answer wins the CAS, the skip fails, the charge refunds, **the point stands** (never undo a claimed answer). **Founder ruling: wrong attempts never block skip.** Duel answers are free-text with unlimited attempts, so a wrong guess doesn't end your chance at the question — skipping always sacrifices your own remaining shot too, which means "guess a few times, then skip" is the power working as intended (denial/tempo), not an exploit. The only unskippable state is a claimed question, which is enforced by physics: a correct answer advances the duel instantly. A skipped question **does not consume a deck slot** (draw a replacement — else the leader skips to shrink the trailer's chances). **A failed CAS attempt refunds the charge but consumes the per-duel skip attempt** + rate-limit the endpoint (else automatable free retries make it "one guaranteed perfectly-timed skip"). **When a skip lands, refund any opponent charge consumed on that question** (letter_reveal in logo duels) — else "skip the moment they reveal" is rational griefing that deletes ~70 pts of opponent value.
2. **2x (×1/duel)** — armed until *you* claim a question correctly; survives wrong answers, opponent claims, and skips (founder's carry-past-skip semantics, generalized). Claim pays +2; win check becomes `score >= WIN_TARGET` (a 2x claim can jump 4→6). **Consumption (founder ruling): the charge is reserved at arm and consumed only when it fires on the doubled claim.** If the duel ends first (loss, opponent reaches 5, abandon), the reservation auto-releases and the player keeps the charge. Reserve-at-arm, not check-at-fire, so one charge can't be armed simultaneously in two contexts and fire twice. Both players armed = independent. **Opponent sees a "2×" badge when armed** — hidden-info losses feel like cheating; visible arming invites counter-arming, which sells charges. ⚠ *One power = 20% of the win target in a first-to-5; if playtests feel bad, the fallback is 2x doubles end-of-duel rewards instead of race score. Decide from playtest.*
3. **letter_reveal ×2, logo duels only** (needs a canonical answer string; standard-trivia answers are LLM-validated free text). **fifty_fifty: no** (typed answers, nothing to remove). **time_plus: no** (shared server deadline; per-player time breaks race sync). **second_chance: defer** (conflicts with the skip lockout rule; design together when it ships).
4. Transparency: skip toast ("⏭ Opponent skipped"), endscreen power recap.
5. Plumbing: `POST /api/duel/:id/power` (idempotent requestId, validates charge + `powers.duel` flag + caps); skip rides the existing `advanceTimedOutQuestion`-style CAS advance; 2x = server-side armed flag on the duel row; **`duel_power_events` audit table** (duels lack `elo_history` rows) feeding the anomaly flagger; all value on existing charge/ledger RPCs; new SECURITY DEFINER functions service_role-only + `SET search_path`.
6. **Ad-recharge hidden during live duels** (a 15–30s ad inside a 30s clock forfeits the race) — with visible copy "Ad recharge available after the duel" so the free path reads deferred, not removed. **No real-money IAP surface inside a live duel at all** — Points-recharge only; the cash funnel lives on the post-duel screen. (Purchase-under-countdown is the dark-pattern fact-pattern regulators cite.)

Caps are the point: per-duel scarcity is the recharge engine. Expect duels to out-earn solo on recharges.

---

## 4. The 0-charge popup + watch-ad-for-a-charge

**Architecture: a new dedicated SSV reward type** — `GET /api/ads/ssv/power`, its own AdMob ad unit(s) + `ADMOB_POWER_AD_UNITS` allowlist, tx-deduped `grant_power_charge_from_ad` (service_role-only, `SET search_path`), exactly the legacy duel-bonus SSV pattern. Rejected: reusing the points-SSV (+20) and auto-spending — +20 is below every single-charge price (35–50), so a 0-balance user watches an ad and *still can't afford the charge*: a broken promise at peak frustration, plus an auto-spend consent/race problem.

**Economy + abuse guards (red-team critical):**

- **Intent token, not client-named power.** AdMob's `customData` is client-supplied; validating it "against the catalog" only proves it's a real power name — a modded client claims the most expensive charge on every ad. Before showing the ad, the client requests a short-lived **ad-intent** (server records user, power key, expiry); `customData` carries only the intent id; the grant RPC grants the power recorded in the intent.
- **Shared cap pool**: 5 rewarded ads/day total, of which **max 2 may be charge-grants** — charge-ads cannibalize the user's own points-ad budget instead of stacking on top (a granted charge is worth 35–50 pts vs the 20-pt points-ad; uncapped, this arbitrage guts the recharge funnel, which is the current pack funnel).
- **Cheap powers only** (≤50: fifty_fifty 40, double_points 50, letter_reveal 35). Skip/second_chance (60/75, per-duel-scarce) stay Points-only — never ad-fundable.
- **1 charge only, never bundles** — the ad is a rescue, not a supply line.
- **Health metric**: ad-rescue share of total charge acquisition; if >30–40%, drop the cap to 1/day.

**Honest UX (SSV is async — "instantly" is impossible):** offer the ad row **between questions / at session start / on the end screen**, never mid-question (solo clocks are 12–20s server-enforced; the user returns from a 15–30s ad already timed out). Copy: "charge arrives for your next question."

**Sheet spec** (extend the existing recharge sheet in `power-bar.ts`): default = title "Out of 50/50" · balance chip · 1/5/15 bundle rows · divider · "▶ Watch ad · +1 charge (2 left today)". Ad-pending = spinner "Verifying your reward…", poll charges (charge-count variant of `ProfileStore.awaitPointsIncrease`), ~15s timeout → "your charge will appear automatically," dismissible. Cap-reached = ad row disabled, "resets at midnight." No fill/offline = hide the ad row (never a dead button). Live duel = ad row hidden. Hardcore = sheet never shown. **De-pressurized cash step**: Points-recharge and watch-ad are the primary options; real-money packs sit behind one deliberate "Go to Shop" tap, not inline at the fail moment (UCPD direct-exhortation risk with minors in the audience; also the strongest App Review defense story).

---

## 5. Shop + pricing

### Placement

**Take the center navbar slot.** Today: Home · Daily · [Pro button→modal] · Leaderboard · Profile. The center button already *is* commerce — upgrade it from modal-trigger to a **`/shop` route**. Five touch targets stay five. One scrollable screen, four sections: ① Pro hero card (top — highest LTV, lands the old muscle memory), ② Points packs, ③ power bundles 1/5/15 Points-priced (visually teaches "packs buy Points, Points buy powers"), ④ content (event quizzes/bundles, owned-state). Bottom: an "Earn free Points" row (streak, ads remaining x/5) — showing the faucet next to the sinks builds trust. Every failed sink anywhere opens one shared "Get Points" sheet (shortfall "need 15 more", recharge/watch-ad primary, Shop link) — never dead-end a spend attempt on a toast.

### Pack ladder — recommendation (replaces the code-side 4 SKUs; none exist in store consoles yet)

Comparable research: Trivia Crack (the genre benchmark) runs $0.99–$79.99 bonus-depth ladders with a $2.99 starter; Wordscapes $0.99–$49.99; QuizDuel monetizes via a $5.99/mo VIP sub with almost no consumable economy (proof subs + consumables coexist when the sub sells convenience, not currency). Industry anchor: most-popular pack at $4.99–$9.99, first purchase $0.99–$4.99.

**Sink-depth math kills 1000/5000/10000**: maxing *every* live+coming-soon power at ×15 ≈ 3,050 pts; "buy literally everything" ≈ 4,000–4,500 pts. A 10,000-pt pack ($40–70 at sane rates) is 2+ full loadouts with nothing left to want — dead SKU weight that makes a pre-launch shop read predatory. Rule of thumb: each pack clears 1–3 concrete purchase intents. Ceiling today: ~2,800 pts / $19.99. Add $39.99 only after soft-launch data shows repeat-purchase whales.

| SKU | Points | Price | ¢/pt | Bonus | Positioning |
|---|---|---|---|---|---|
| `stepovr_points_100` | 100 | $0.99 | 1.00 | Base rate | Starter — first-purchase icebreaker |
| `stepovr_points_210` | 210 | $1.99 | 0.95 | +5% | Handful — one ×5 bundle |
| `stepovr_points_550` | 550 | $4.99 | 0.91 | +10% | **MOST POPULAR** — a ×15 bundle + change |
| `stepovr_points_1200` | 1200 | $9.99 | 0.83 | +20% | **BEST VALUE** — max one power + unlocks |
| `stepovr_points_2800` | 2800 | $19.99 | 0.71 | +40% | Full loadout |

¢/pt strictly improves up the ladder (0.99 → 0.71; the specialists' draft had the $1.99 tier rate-dominated by the starter — fixed at 210). Display bonuses as "200 + 10 BONUS" client-side; `POINTS_PACKS` amounts stay server-authoritative. Round-ish amounts + the 1¢-anchored starter make "550 for $4.99" instantly legible as "+10% free" — cleaner than both 250/700/1500/3400 and 1000/5000/10000. Sort the shop $4.99-first. Badges ("MOST POPULAR"/"BEST VALUE") are client labels — no server work.

**First-purchase 2×: skip at launch.** The $0.99 starter *is* the icebreaker with zero offer machinery. If added later: smallest two packs only (2× on the $19.99 pack yields 5,600 pts — more than the entire sink catalog — at 0.36¢/pt, demolishing the ladder), computed **inside the `record_iap_consumption` transaction** (an "iap_consumptions empty-check" in the Nest layer double-credits on two concurrent first purchases), storing the TOTAL credited amount so the existing refund clawback stays correct.

**Pro line**: keep Pro strictly convenience/multiplier — never put a Points grant inside Pro or the sub cannibalizes packs. Ladder logic: $2.99 mo < $4.99 popular pack < $14.99 yr < $19.99 top pack < **$29.99 lifetime stays the single biggest ticket**. Add the purist perks (§2) so Pro has a competitive leg, not just an economy leg.

### Van Westendorp sanity check

No-brainer $0.99–$1.99 (casuals convert here or never) · hesitation ~$5 · $9.99 acceptable for engaged players only · >$20 consumable = too expensive for an unbranded trivia app; Trivia Crack's $79.99+ ceiling is earned by years of content depth.

---

## 6. Policy / legal must-fixes (red team, independent of the rest)

1. **CRITICAL — remove the fabricated "-50% LAUNCH" anchor** (`upgrade-modal.ts` `LAUNCH_ANCHOR_MULTIPLIER = 2`). The app is pre-release: the crossed-out price has never been charged, which is a per-se fictitious-reference-price violation (EU Omnibus Art. 6a — must state the lowest prior-30-day price; FTC 16 CFR 233.1) and rejectable under Apple 2.3 / Play Misleading Claims. Worse, lifetime's only *real* prior price is $4.99 — lower than the "discounted" $29.99. Lawful framing: **"Founders price — price rises after launch"** (forward-looking, no fabricated history). Purge before the RN rewrite copies the pattern.
2. **Virtual-currency transparency (EU CPC 2025 principles, Star Stable action)**: show a real-money equivalent on Points-priced items ("150 pts ≈ $1.50") using one disclosed basis — the 1¢ anchor works if committed to; never print "1pt = 1¢" next to a 0.71¢ pack. Provide an exact-shortfall top-up path (the "need 15 more" sheet) so stranded remainders are a choice, not a design outcome.
3. **Minors**: no imperative/urgency copy at fail moments, cash packs one deliberate tap away (§4), age-gate → suppress inline cash offers for known minors. Declare target audience now (**recommend 13+/not-child-directed**), keep store creatives free of child-targeting signals, wire `tagForChildDirectedTreatment`/`maxAdContentRating`/UMP under-age flows in the RN app, IARC declares purchases + ads. Note: child-directed/NPA traffic collapses the $8–20 eCPM assumption — rerun the ad model with that sensitivity.
4. **If the weekly ladder ever pays Points**: in-app rules sheet (eligibility, reset, prize table, "Apple is not a sponsor"), per Apple 5.3.2. Cosmetic prizes (the recommendation) avoid this entirely.

## 7. Exploit guards & engineering traps (spec-level, easy to miss)

- **Refund-and-keep**: consumable refunds claw Points (negative balance OK) but the new *permanent* entitlements (cosmetics, content bundles) would survive — buy $19.99 pack → buy full catalog → platform refund → keep everything. Fix in the `refund_iap_consumption` transaction: while balance < 0, suspend entitlements purchased in the refund window (unequip cosmetics, re-lock bundles) until the balance is restored; flag repeat-refund accounts.
- **`commit_solo_answer` rework** = a third DROP/recreate of a SECURITY DEFINER commit RPC — same migration↔deploy ordering hazard as `20260705000000` (CLAUDE.md warning).
- **`getProfile` explicit column list**: every new profile column (weekly score, hardcore ELO/games, cosmetic equipped, …) must be added there + `Profile` interface + dummy-user fallback, or profile reads silently lose it.
- Score-mode answers should still write `power_used` audit rows (even with no ELO delta) so the anomaly flagger sees assisted answers.
- All new value-moving functions: `SET search_path = public, pg_temp` + service_role-only EXECUTE. No new client-callable grant paths anywhere (ad-intent grant, weekly prizes, cosmetic purchases all included).

## 8. Assumptions to validate at soft launch

1. Heavy-player recharge burn (justifies a $39.99 SKU or not). 2. Take-rate by pack — expect $4.99 modal; if $0.99 dominates, it's cannibalizing. 3. Transparent 1¢ anchor: helps or depresses conversion vs abstracted currency. 4. Ad-vs-spend ratio at the 0-charge sheet — ads dominating ⇒ recharge prices too high relative to +20/ad. 5. Elasticity of 50-pt event unlocks and 200–1,000-pt content bundles (the sinks that would justify bigger packs). 6. Pro attach vs pack mix (confirm no cannibalization before repricing either). 7. Duel 2x race-score feel (fallback: doubles end-of-duel rewards). 8. Hardcore opt-in share vs the 10–20% benchmark.
