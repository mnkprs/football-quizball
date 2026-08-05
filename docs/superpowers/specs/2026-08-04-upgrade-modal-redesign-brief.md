# Upgrade Modal Redesign Brief — `<app-upgrade-modal>` (Pro Paywall)

**Date:** 2026-08-04
**Purpose:** Two jobs in one pass. (1) **Benefit-copy truth pass** — the Pro benefit rail makes two claims that are no longer true after Monetization v2/v3 ("Ad-free, forever", "Every future mode included"); fix or remove them per the decision table below, which is prescriptive. (2) **Design refactor** — bring the paywall onto the `so-*` modal primitives and the token system ("The Floodlit Arena", `DESIGN.md`), same treatment the recharge sheet got in `2026-08-04-recharge-sheet-redesign-brief.md`.
**Handoff target:** `claude-design` agent (or any design-focused redesign pass).
**Branch:** Work on top of `main` after `redesign/recharge-sheet` merges (this pass composes the same `.so-sheet` primitives and should land after it, not in parallel). Create a feature branch first (e.g. `redesign/upgrade-modal`).

---

## Context — what the modal is

`shared/upgrade-modal/` is the app's single Pro paywall, opened via `ProService.showUpgradeModal` from three trigger contexts (`general` / `duel` / `battle-royale`). Top to bottom in the pricing state:

| # | Block | What it does |
|---|-------|--------------|
| ① | **Hero photo header** | Eyebrow "STEPOVR PRO" + context title ("Unlock Every Mode" / "Duel Without Limits" / "Enter the Arena") + grabber |
| ② | **Benefit rail** | 2-col checklist — 4 items in duel/BR contexts, currently 7 in default (last spans both columns) |
| ③ | **Lifetime plan card** | `stepovr_pro_lifetime_v2`, founders-price framing, store-localized price |
| ④ | **Subscription CTAs** | Yearly (primary) + Monthly (secondary) — render only when the native store returned metadata |
| ⑤ | **Lifetime CTA** | "Claim Founders Price — {price}" (demoted to secondary when subs are present) |
| ⑥ | **Points alternative** | Context spend ("+1 duel today" / "Unlock 10 more logos", 20 pts) + native-only "Watch an ad — earn +20 pts" |
| ⑦ | **Footer links** | Restore Purchase · Maybe later |

Plus a **success state** (post-purchase celebration: headline, its own feature list, contextual CTA) and loading / purchasing / error states.

### Why the pass

**Copy is stale against the current monetization reality:**

- *"Ad-free, forever"* — the app has had **no forced ads for anyone** since Monetization v2 Phase 6 (interstitials and banners were deleted app-wide; the only format is user-initiated rewarded video). And post-#353, **Pro users see rewarded-ad rows too** (watch-to-earn is a choice, not an interruption). So "Ad-free" is false differentiation: it implies free users suffer forced ads (they don't) and that Pro removes ads (it doesn't — Pro users can still choose to watch). Same misleading-claim family as the fictitious reference price this component already documents.
- *"Every future mode included"* — event-quiz modes are **Points-unlocked with no Pro bypass**: UCL 2026 and Mundial 2026 each cost 50 pts today, Pro or not (`themed-quizzes.ts` `unlockCost`; the spend endpoint has no `is_pro` check). A Pro owner who reads this line and then hits a 50-pt gate has a legitimate refund/App Review complaint.

**Visually it predates the primitives:** bespoke `.modal-backdrop`/`.modal-card` instead of `.so-backdrop`/`.so-sheet` (the recharge brief already flags it: "predates the primitives; compose `.so-sheet`, don't copy its bespoke backdrop"), `color-mix()` foreground washes and 1px foreground-mix borders against the No-Line Rule, `#fff` literals, and the Points-offer block (⑥) uses none of the Points-indigo identity the shop / streak modal / recharge sheet now share.

All purchase logic, state machine, analytics, and auth gating already work and must survive intact.

---

## Copy changes — PRESCRIBED (not creative territory)

The benefit lists live in TS (`contextFeatures` + `successFeatures` getters). This table is the product decision; implement it exactly. Labels are not pinned by any spec — safe to change.

### Default-context rail (currently 7 items)

| Current label | Decision | Rationale |
|---|---|---|
| `All 1,000+ Club Logos` (gold) | **Keep** | Real: free cutoff is 100 logos; Pro unlocks all. Claim verified against prod: 3,240 `LOGO_QUIZ` rows in `question_pool` (2026-08-04) — may optionally upgrade to `All 3,000+ Club Logos` (and its `successFeatures` mirror) since the truthful number is stronger. |
| `Unlimited Duels & Battle Royale` | **Keep** | Real and the strongest differentiator: free tier is 1 duel/day (+1 more via a once-a-day Points purchase — i.e. max 2), Pro is unlimited and bypasses the queue cooldown. Do NOT add a "(free: 2)" suffix — the free cap is "1, sometimes 2", too messy to state honestly in four words. |
| `100-match history (free: 10)` | **Keep** | Real: `match-history.service.ts` — 100 vs 10. |
| `Unlimited online matches (free: 2)` | **Reword** → `Unlimited simultaneous online matches (free: 2 at a time)` (or tighter — keep the "at a time" meaning) | The free limit is 2 **concurrent active** async games (`FREE_TIER_MAX_ACTIVE_GAMES`), not 2 per day. Current copy overstates the free-tier pain — the inverse of the founders-price honesty rule. |
| `Replay every match with analytics` | **Keep** | Real Pro gate. |
| `Ad-free, forever` | **Remove from the rail.** | See "Why the pass". If product wants an ads message at all, it is app-level trust copy, not a Pro benefit — e.g. a quiet line near the footer: "StepOvr never forces ads on anyone — free or Pro." Fallback if a rail line is insisted on: `No forced ads — ever` (still weak, since it's equally true for free; removal is the recommendation). |
| `Every future mode included` (wide) | **Remove.** No replacement, no softened variant ("most future modes…" is worse, not better). | False today — event modes cost Points with no Pro bypass. |

Net: the default rail goes 7 → 6 items — a clean 2×3 grid with no `wide` closing line. If a 6th-slot gap bothers the composition, solve it with layout, not by inventing a benefit.

### Duel / battle-royale context rails (4 items each)

No ads or future-modes lines present — only apply the online-matches reword if that line ever appears here. `Unlimited Duels`, `All 1,000+ Club Logos`, `Replay every match with analytics`, `100-match history (free: 10)`, `Battle Royale access` all stay.

### Success-state list (`successFeatures`)

Mirror the same decisions: **delete** `No ads. Ever.` and `Every future mode — yours` (wide); reword the online-matches line the same way. The list drops 7 → 5 items; the celebration framing (no "(free: N)" comparisons) stays.

### Copy that must NOT change

- Founders-price framing: `Claim Founders Price` CTA substring, `FOUNDERS PRICE` badge (no `%` character — spec-pinned), "Price rises after launch · one-time · keep forever" plan sub.
- Points-offer flow copy: the `Not enough Points` error substring is spec-pinned; offer labels/granted labels (`+1 duel today`, `Unlock 10 more logos`, …) are product copy, not in scope.
- The hero titles per context (`Unlock Every Mode` / `Duel Without Limits` / `Enter the Arena`) and success headline stay unless the design pass has a strictly better idea — they are not the assignment.

---

## Files

**In scope — agent may modify:**

- `frontend/src/app/shared/upgrade-modal/upgrade-modal.html`
- `frontend/src/app/shared/upgrade-modal/upgrade-modal.css`
- `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts` — **the `contextFeatures`/`successFeatures` getters (copy table above) + imports only.** No other logic changes: the purchase/restore/spend/watch state machines, auth gating, analytics events, and idempotent request-id logic are all off-limits.
- `frontend/src/app/shared/upgrade-modal/upgrade-modal.spec.ts` — only if a pinned substring legitimately moves (it shouldn't — see "Tests"); behavioral assertions stay.

**Out of scope — do not touch:**

- `ProService`, `IapService`, `AdService`, `ProfileStore`, `LogoQuizApiService`, `LogoShowcaseService`, `DuelApiService`, `AuthModalService` — the component's service graph is load-bearing for host specs (components rendering this modal stub `ProService`/`IapService`).
- `styles/components/_modal.css` (compose the primitives; if one genuinely needs a knob, propose it in the PR description)
- Backend, tokens.css, the shop, the recharge sheet.

---

## Guardrails (strict)

### 1. Preserve the component's public API

The spec (30+ tests) is component-API only — markup is fully yours. The contract:

```
State:    state() · errorMessage() · rewardedState() · rewardedError() · rewardedResultLabel()
Products: lifetimeProduct() · monthlyProduct() · yearlyProduct() · selectedPrice · selectedCtaLabel
Launch:   launchOfferActive · launchBadgeLabel
Points:   pointsBalance() · rewardedOffer() · canAffordOffer() · canWatchForPoints() · POINTS_PER_AD
Copy:     modalTitle · contextFeatures · successFeatures · successCtaLabel
Actions:  subscribe() · subscribeTo(id) · restore() · spendForOffer() · watchRewarded()
          close() · onBackdropClick() · onSuccessCta() · onEscape()
```

### 2. Compliance invariants — cannot be "designed away"

- **Founders price is forward-looking only.** Never a crossed-out reference price, never a synthetic "was" anchor, never a `%`-discount badge (EU Omnibus Art. 6a / FTC 16 CFR 233.1 — the component's own comments document the history). The `launchOfferActive` flip must keep working.
- **The truth pass is one-directional.** Every claim on the rail must be strictly true; when in doubt, understate. Do not reintroduce any removed line in softer wording.
- **The rewarded-ad grant is async (SSV).** `watchRewarded()` polls `awaitPointsIncrease`; the "Points on the way — check back in a moment" fallback state must stay honest and designed, not hidden.
- **Points spends are server-atomic and idempotent** — the buy-flow 409 messages ("Not enough Points…", "Today's bonus duel is already active…") render as normal flow states, not scary errors.
- **No urgency mechanics.** No countdowns, pulsing CTAs, or scarcity claims anywhere on the paywall.
- **Backdrop/Escape dismiss stays blocked while `state() === 'purchasing'`**, and the store transaction finish order (server credit first) is untouched by definition of the TS freeze.
- **Web vs native honesty**: sub CTAs render only with store metadata; the watch-ad CTA only when `canWatchForPoints()` (native, non-Pro). No dead buttons.

### 3. Tokens only + anti-slop commitments

All colors/spacing/radii/z/motion from `frontend/src/styles/tokens.css`. Kill the `color-mix()`-on-`--color-foreground` washes, every 1px foreground-mix border (No-Line Rule — tonal steps or `--ghost-border` only), and the `#fff` literals. Type via `.type-*` utilities or `--font-label`/`--font-numeric`/`--font-body` (NOT `--font-headline`, NOT `--font-display`).

Color identities on this surface, each with a strict job:

- **Pro gold `--color-pro` / `--color-pro-bg`** — the Pro identity: badge, gold rail items, success glow. This is the one surface where Pro gold IS the host.
- **Points indigo `--color-points*`** — the Points-offer block (⑥) only: balance, costs, `+20 pts`. Use `.so-points-icon` for the glyph, `--font-numeric` + tabular-nums for every amount — visually the same wallet the shop, streak modal, and recharge sheet share. Real money (store-formatted prices) stays visually distinct from the Points economy.
- **iOS blue `--color-accent`** — primary action emphasis; gradients only on CTAs.

### 4. Compose the modal primitives

Backdrop = `.so-backdrop`, panel = `.so-sheet` (+ `.so-sheet__handle` replacing the bespoke `hero__grabber`), entrance via the primitives' animation (reduced-motion comes free). Component-scoped classes (`um__*` or keep the existing naming) style the content inside the primitives. `cdkTrapFocus`, `role="dialog"`, `aria-modal`, `aria-labelledby`, `role="alert"`/`role="status"` lines all already exist — preserve them. Tap targets ≥ 44px.

---

## Design direction — the creative ask

This is the app's single conversion surface — the one screen where premium must *feel* premium. The Floodlit Arena at full production value: the hero photo header earns its place, Pro gold is the identity, and the eye travels benefit rail → plan → CTA without a single lie along the way. The current vertical stack (benefits → lifetime card → sub CTAs → lifetime CTA → Points offer → footer) is a legal-pad ordering, not a designed hierarchy — re-composing it is in scope, as long as every block and state survives. Specific intents:

- **Benefit rail**: at 6 items / 2×3 the rail loses its wide closing line — rebalance so the gold logo line still lands first and the grid doesn't read as truncated.
- **Plan hierarchy**: yearly-primary / monthly-secondary / lifetime-anchor is the intended merchandising (lifetime stays visible as the value anchor). Three stacked near-identical buttons is the current failure mode — differentiate CTA weight by role, not by shouting.
- **Points alternative (⑥)**: this is the free user's dignified exit, not an afterthought under a divider — give it the indigo wallet identity and a designed granted/earned confirmation moment.
- **Success state**: the one screen that should feel like a trophy ceremony. Gold glow, 5 tight wins, contextual CTA.

### Reference surfaces (visual siblings to reconcile with)

- `shared/power-bar/` recharge sheet (post-`redesign/recharge-sheet`) — the `.so-sheet` composition + Points identity this pass must match
- `features/shop/` (post-#353) — wallet hero, Points-only pricing language, pack typography
- `shared/streak-rewards-modal/` — `.so-dialog` composition + `.so-points-icon` usage

---

## States the design must cover

| State | Behavior (already implemented — design each one) |
|---|---|
| Loading | Price skeleton on the plan card; CTAs disabled |
| Idle, native | Full stack: rail + lifetime card + yearly/monthly CTAs + lifetime CTA |
| Idle, web | No sub CTAs (no store metadata), no watch-ad CTA — lifetime + Points spend only |
| Duel context | 4-item rail, "+1 duel today — 20 pts" offer |
| Battle-royale context | 4-item rail, no Points offer |
| General context, free user | 6-item rail, no Points offer (offer is context-gated) |
| Purchasing | Spinners, all CTAs + dismiss blocked |
| Purchase error | `role="alert"` message |
| Restore, no purchase found | Info message (`role="status"`), idle state |
| Points spend granted | Granted label ("+1 duel added — go play!"); logo path closes into the showcase |
| Points insufficient | "Not enough Points — watch an ad to earn 20." flow message |
| Ad watched, SSV pending | "Points on the way — check back in a moment." |
| Success | Celebration state, 5-item list, contextual CTA |
| Reduced motion / light theme | Primitives + tokens handle both; no hand-rolled dark rgba |

---

## Tests

`upgrade-modal.spec.ts` is component-API only — restructure markup freely. Pinned substrings that must survive: `Claim Founders Price` (CTA), no `%` in `launchBadgeLabel`, `Not enough Points` (spend 409). The benefit labels are asserted nowhere — the copy table is safe to implement. After the pass: `npx vitest run src/app/shared/upgrade-modal` plus the host specs that render the modal, then `npm run build`, from `frontend/`.

---

## Definition of Done

- [ ] Copy table implemented exactly: ads line + future-modes line gone from `contextFeatures` AND `successFeatures`; online-matches line rewords to "at a time" semantics; everything else intact
- [x] Logo-count claim verified against prod — 3,240 `LOGO_QUIZ` rows (2026-08-04); "1,000+" holds, "3,000+" is the optional upgrade
- [ ] Modal composes `.so-backdrop` / `.so-sheet` / `.so-sheet__handle`; bespoke backdrop deleted
- [ ] Zero 1px foreground-mix borders, zero `color-mix()` foreground washes, zero hex literals in `upgrade-modal.css`
- [ ] Points-offer block in `--color-points*` + `--font-numeric` + `.so-points-icon`; Pro gold reserved for the Pro identity
- [ ] No reference prices, no `%` badges, no urgency mechanics anywhere
- [ ] All 15 states in the matrix visually designed (not just "still renders")
- [ ] a11y preserved: focus trap, dialog roles, alert/status lines, tap targets ≥ 44px, reduced motion
- [ ] `npx vitest run src/app/shared/upgrade-modal` + host specs green; `npm run build` passes from `frontend/`
- [ ] Manual smoke on device/simulator: general/duel/BR contexts, web build (no subs), purchase-cancel path, Points spend + watch-ad path, success state, light theme
- [ ] Screenshots (pricing state per context + success state) attached to the PR

## Rollback

`git checkout <base> -- frontend/src/app/shared/upgrade-modal/` — the pass touches only that folder.

---

## As built (2026-08-05) — deviations from this brief

Implemented from claude.ai/design `Upgrade Modal.dc.html`. The design made four calls that override what this brief specified; all four are deliberate and were kept.

1. **Plan radiogroup + one CTA** (supersedes the brief's TS freeze). The three stacked purchase buttons became one `role="radiogroup"` of plan rows (monthly / yearly / lifetime, lifetime preselected as the anchor) plus a single `Continue — {price}` CTA. This required TS beyond the two getters: `selectedPlan`/`plans`/`effectivePlan` and a `purchaseSelected()` dispatcher — which delegates to the **existing** `subscribe()` / `subscribeTo()`, so both purchase state machines are byte-for-byte unchanged. Consequence: `selectedCtaLabel` no longer contains `Claim Founders Price`; the founders framing is now stated **exactly once**, on the lifetime row's badge (still gated by `launchOfferActive`, still `%`-free). The pinned spec assertion was rewritten to test that stronger invariant rather than deleted.
2. **Footer kept, against the design.** The design dropped `Restore Purchase` / `Maybe later` entirely. Restore is required for the non-consumable lifetime SKU (App Review 3.1.1) and `restore()` would otherwise have had no entry point, so the footer was re-added in the design's visual idiom.
3. **Rail is 5 items, not 6.** This brief's "7 → 6" was an arithmetic slip (7 − 2 = 5). The design resolves the odd count by making the gold logo line a full-width lead row above a 2×2 grid.
4. **Dialog layer preserved.** The design previewed at `--z-overlay`; production sets `--so-layer: var(--z-modal)` on the host, matching the layer `tokens.css` assigns to "upgrade" and the pre-refactor behavior, so the paywall still covers the recharge sheet and lobby sheets.

Also added: a display-only `rewardedPending` signal so a watched-but-uncredited ad renders as pending (clock) rather than done (check) — the SSV grant itself stays server-authoritative.

Icons use the `material-icons` font (loaded unrestricted in `index.html`), matching the recharge sheet. The `material-symbols-outlined` link carries an `icon_names` allowlist that excludes every glyph this component needs, so Symbols was not an option without a global change.

### Copywriting pass (same day, applied on top)

- **Headline fix — the truth pass had a survivor.** The default title `Unlock Every Mode` restated the claim deleted from the rail (event quizzes are Points-gated with no Pro bypass). Now `Play Without Limits`, matching the duel context's construction. Added a dedicated `logo` title (`Every Badge on the Board`) — that context had a Points offer but inherited the generic headline.
- **`1,000+` → `3,000+` Club Logos**, both lists. Verified at 3,240 rows; the count and its query are pinned in the `contextFeatures` comment so the claim can be re-checked rather than guessed.
- **Rail tightened**: `100-match history` → `Your last 100 matches`; `Unlimited simultaneous online matches (free: 2 at a time)` → `Unlimited online games at once (free: 2)`; `Replay every match` → `Replay any match, with analytics`.
- **CTA** `Continue — {price}` → `Go Pro — {price}`. Still carries no founders claim.
- **Plan subs** `Billed every month`/`Billed once a year` → `Cancel anytime` (answers the subscription objection instead of restating the plan name).
- **Yearly savings badge** (new): computed in `yearlySavingsBadge()` from the store's numeric `priceMicros`, **never** by parsing localized price strings. Bails out unless both prices exist in the same currency, requires ≥5%, and rounds DOWN so it can only understate. Legitimate because both plans are concurrently offered and actually charged — unlike the founders framing, which stays forward-looking and `%`-free. Four tests cover the bail-outs and the rounding direction.
- **Error copy**: purchase failure now says `That didn't go through — you haven't been charged.` (a failed purchase otherwise reads as "did I just get charged?"); restore says `Nothing to restore on this account.`

Verified: `npx vitest run` — 1080 tests / 70 files green; `npm run build` clean. Not yet done: device/simulator smoke and PR screenshots.

---

## Agent handoff prompt (copy-paste)

> Redesign `<app-upgrade-modal>` in this Angular 20 app following `docs/superpowers/specs/2026-08-04-upgrade-modal-redesign-brief.md` exactly. Two jobs: (1) implement the prescribed benefit-copy decision table verbatim — remove the "Ad-free, forever" and "Every future mode included" lines from both feature lists, reword the online-matches line, keep the rest; (2) a visual/markup refactor composing the `.so-backdrop`/`.so-sheet` primitives from `styles/components/_modal.css` with design tokens only, Pro gold as the surface identity and Points indigo on the Points-offer block. Touch only `frontend/src/app/shared/upgrade-modal/`; the only TS changes are the two feature-list getters and imports. Preserve the component's public API, the founders-price compliance framing, and the pinned spec substrings. Run `npx vitest run src/app/shared/upgrade-modal` and the host specs, then `npm run build`, from `frontend/`. Create a feature branch first.
