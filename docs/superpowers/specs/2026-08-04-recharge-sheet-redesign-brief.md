# Recharge Sheet Redesign Brief — `<so-power-bar>` Bottom Sheet

**Date:** 2026-08-04
**Purpose:** Replace the visually generic recharge bottom sheet (the in-game "out of charges" surface) with a designed sheet that belongs to the StepOvr design system ("The Floodlit Arena", `DESIGN.md`) and composes the `so-*` modal primitives.
**Handoff target:** `claude-design` agent (or any design-focused redesign pass).
**Branch:** Work on top of `feat/shop-points-only-pricing` (PR #353) — or `main` after it merges. The pass depends on that PR's product decisions (the sheet is now the app's ONLY à-la-carte single-charge surface; Pro users see the watch-ad row). Create a feature branch before starting (e.g. `redesign/recharge-sheet`).

---

## Context — what the sheet is

`shared/power-bar/` renders the powers chip row inside the question chrome of every mode host (solo, logo quiz, duels — always in the `footerLeft` slot of `<so-question-chrome>`, between the timer strip and the question body). Tapping a chip with **0 charges** opens the recharge sheet: a bottom sheet offering, top to bottom:

| # | Block | What it does |
|---|-------|--------------|
| ① | **Title + balance** | "Recharge — balance N pts" (the wallet context for the decision) |
| ② | **×1 / ×5 / ×15 bundles** | Points-priced single-power recharges via `PowersStore.recharge()` |
| ③ | **Watch-ad row** | Free +1 charge via AdMob SSV (async grant) — idle / pending / timeout / capped states |
| ④ | **Points packs** | Real-money consumable IAPs (native only, hidden mid-duel) |
| ⑤ | **Close** | Dismiss |

**Why this surface matters more than it looks:** after PR #353 removed singles from the shop, this sheet is the **only place in the app that sells single charges** — and it is most players' first-ever Points spend (the moment a power runs dry mid-game). It is a conversion-critical surface currently styled like a debug panel.

### Why the redesign

The current implementation (`power-bar.html` lines 24–101, `power-bar.css`) predates the design-system consolidation and the modal primitives:

- **It re-implements backdrop + panel by hand** with raw `z-index: 60/61` literals — below the entire token ladder (`--z-overlay: 200`, `--z-modal: 1000`), so any token-layered surface covers it. `_modal.css` calls the `so-*` primitives "THE one way to float a surface"; this sheet ignores them.
- **Old token vocabulary**: `--color-foreground` + `color-mix()` washes, translucent 1px foreground-mix borders on the chips, bundle, and ad buttons — against the spirit of the No-Line Rule (tonal steps or the `--ghost-border` inset shadow are the only sanctioned boundaries) — and `background: var(--color-background)` instead of a tonal surface step.
- **No Points identity.** Every price on the sheet is a Points amount, and none of them uses the `--color-points*` indigo family that the shop and streak-rewards modal share. Numbers aren't `--font-numeric`.
- **No sheet affordances**: no grab handle, no entrance animation, no focus trap (`cdkTrapFocus` — the streak/upgrade modals both trap), title crams the balance into prose.
- **Keyboard bug** (typed-answer modes): the sheet is `position: fixed; bottom: 0` and ignores `--app-kb-height`; nothing blurs the focused input when the sheet opens, so the native keyboard can sit on top of it. See "Sanctioned behavior fixes".

**This is a visual/markup pass** plus the two sanctioned behavior fixes below. All purchase logic, ad-intent flow, analytics, and degradation states already work and must survive intact.

---

## Files

**In scope — agent may modify:**

- `frontend/src/app/shared/power-bar/power-bar.html` — the sheet AND the chip row markup (chips may get a light-touch polish; the sheet is the assignment)
- `frontend/src/app/shared/power-bar/power-bar.css`
- `frontend/src/app/shared/power-bar/power-bar.ts` — **imports + the two sanctioned fixes only** (see below). No other logic changes.
- `frontend/src/app/shared/power-bar/power-bar.spec.ts` — **only** if a pinned copy substring changes (see "Tests"); behavioral assertions stay.

**Out of scope — do not touch:**

- `PowersStoreService`, `AdService`, `IapService`, `ProfileStore` (all **ad** traffic is mediated by `PowersStoreService`; pack purchases go through `IapService`, which the component injects directly — host specs stub both, and they depend on that split staying put)
- `styles/components/_modal.css` (compose `.so-backdrop`/`.so-sheet`/`.so-sheet__handle`; if a primitive genuinely needs a knob, propose it in the PR description)
- `<so-question-chrome>`, the mode hosts (solo / logo-quiz / duel-play), tokens.css, backend

**Sanctioned behavior fixes (the only TS changes beyond imports):**

1. **Blur on open** — in `onChip()`, before setting `rechargeFor`, blur the active element (`(document.activeElement as HTMLElement)?.blur?.()`) so the soft keyboard drops before the sheet slides up.
2. **Token layering** — move the sheet onto the primitives' layer contract (`--so-layer` on the host or the primitive default `--z-overlay`), deleting the raw 60/61 literals.

---

## Guardrails (strict)

### 1. Preserve the component's public API

The spec never queries the DOM — markup is fully yours. The contract is the component API (renaming/retyping any of these breaks 16 tests, and the hosts bind them all):

```
Inputs:  mode (required) · questionId · hardcoreBadge · disabled · inDuel · usedCounts
Outputs: removed · used · choices · revealed · armed
Sheet:   rechargeFor() (WritableSignal<PowerKey|null>) · rechargeError()
         bundleOptions (1|5|15) · bundlePrice(power, b) · onRecharge(b)
         closeRecharge() · store.pointsBalance() · store.busy()
Ad row:  adAvailable() · adPhase() ('idle'|'pending'|'timeout') · adRemaining()
         onWatchAd()
Packs:   packProducts() · buyingPack() · buyPack(id)
Chips:   chips() · onChip(key) · store.chargesFor(key) · capReached(key)
         duelCapFor(key) · visible()
```

### 2. Lazy-load discipline (host specs depend on it)

Four spec files (solo, logo-quiz, duel-play, shop — seven stub literals in total, four of them in `solo.spec.ts` alone) stub `PowersStoreService` with a **minimal literal that lacks the ad-recharge methods** (`adRechargeReady`, `fetchPowerAdRemaining`, `requestPowerAdIntent`, `showPowerRechargeAd`, `awaitChargeIncrease`). The component may touch those **only after the sheet opens** (as today: availability check in `onChip`, remaining-count fetch on open, intent POST on tap). Any new store/service member read eagerly at construction or first render breaks every host spec — don't add one.

### 3. Compliance invariants — cannot be "designed away"

- **Points-only pricing** (PR #353 rule): bundle prices render in **pts only** — never a `≈ $` equivalent, never a crossed-out reference price, no `-X%`/`SAVE` claims on this surface at all (bundles here ARE the à-la-carte baseline the shop's SAVE-% is measured against).
- **The ad reward is async (SSV).** The +1 charge is granted exclusively by AdMob's server-verified callback. Copy promises "**arrives for your next question**" — never "instantly". The pending state polls; the timeout state must remain **honest and dismissible** ("Your charge will appear automatically…"), and the sheet stays open in it.
- **No cash mid-duel.** `packProducts()` is already empty when `inDuel` — the sheet shows the explanatory note ("Points packs are available after the duel.") instead of silently omitting the section. Keep the explanation; soliciting real money under a running question clock is the dark pattern regulators cite.
- **No urgency mechanics.** The game timer may be running behind the sheet — that pressure is the game's, not a sales tool. No countdowns, pulsing CTAs, "only X left", or timer-adjacent styling on purchase buttons.
- **No dead buttons, honest disabled states.** Web → no packs (section absent, as today). Ad row absent when no ad is preloaded / hardcore / duels; the **daily-cap state renders as a disabled button with the "Daily ad limit reached" hint** (an honest cap, kept deliberately).
- **Pro users see the ad row** (post-#353: Pro removes forced formats only; rewarded ads are user-initiated). Don't add a Pro gate back in the template.
- **Hardcore never sees the sheet** (chips don't render; the `⛔ No powers` badge does). Don't change that.

### 4. Tokens only + anti-slop commitments

All colors/spacing/radii/z/motion from `frontend/src/styles/tokens.css`. Kill the `color-mix()`-on-`--color-foreground` washes and every 1px opaque border (No-Line Rule — tonal steps or `--ghost-border` only). Type via `.type-*` utilities or `--font-label`/`--font-numeric`/`--font-body` (NOT `--font-headline` — the Space Grotesk flip is pending; NOT `--font-display` — Alfa Slab One is brand-only). All Points amounts: `--font-numeric` + `font-variant-numeric: tabular-nums`.

Color identities on this sheet, each with a strict job:

- **Points indigo `--color-points` / `-light` / `-soft` / `-bg` / `-border`** — every Points amount (balance, bundle costs). This is the family the shop wallet and streak-rewards modal use; the sheet must finally join them. The Points glyph is the global `.so-points-icon`.
- **iOS blue `--color-accent`** — the primary action emphasis (e.g. the recommended bundle), as everywhere. Gradients only on CTAs.
- **No purple/violet/teal**, no Pro gold here (nothing on this sheet is a Pro surface).
- The real-money pack prices (`pack.price` store-formatted string) stay visually quiet and clearly separated from the Points economy — real money is the guest on this surface, not the host.

### 5. Compose the modal primitives

Backdrop = `.so-backdrop`, panel = `.so-sheet` + `.so-sheet__handle`, entrance via the primitives' `sheet-slide-up` at `--ease-sheet` (both already honor `prefers-reduced-motion`). Component-scoped classes (`pb-sheet__*`) style the content *inside* the primitives, as streak-rewards does with `.srm__*` inside `.so-dialog`. Add `cdkTrapFocus` (A11yModule — an "imports" change) to match the other overlays. Keep `role="dialog"` + `aria-label`, `role="alert"` on the error line. Tap targets ≥ 44px.

Layering note: at the primitive default (`--z-overlay: 200`) the sheet clears the bottom nav (40) and question chrome, and is correctly covered by `--z-modal` dialogs and the force-update banner. That is the intended ladder.

---

## Design direction — the creative ask

A pit-stop, not a shop visit: the player is mid-game, the clock may be running, and they need one decision — **recharge, watch an ad, or bail**. The Floodlit Arena applied to a moment of urgency the design must *calm*, not exploit. Dark tonal sheet floating over the dimmed pitch, one glance to parse, thumb-reachable actions. Specific intents per block — direction, not pixel specs; you own the composition:

### Header — the power + the wallet

Lead with **which power** is being recharged (the tapped chip's identity: glyph + name — the component knows `rechargeFor()`; today the sheet never says it). The balance becomes a proper wallet chip — indigo, `--font-numeric`, `.so-points-icon` — visually the same "wallet" the shop hero and streak modal show, not prose in a title.

### ② Bundles — the decision

Three price steps that read as one control (segmented row, not three sibling cards). ×1 is the impulse buy; ×5/×15 are the value steps — a quiet per-charge hint (e.g. "28 pts/charge") is truthful merchandising that needs no SAVE-% claim. Costs in indigo. Affordability at a glance: bundles the balance can't cover render visibly out of reach *before* the tap (the refusal error stays as backstop — its copy must keep the `Not enough Points` substring).

### ③ Watch-ad row — the free alternative

Visually distinct from the paid steps (it costs time, not Points) but not a poor cousin — for a player with 0 balance it's the hero action. Design all four states: idle ("(N left today)"), **pending** (spinner + "Verifying your reward…" — SSV is genuinely async, give it a calm designed moment), **timeout** (reassuring note, sheet stays open), **capped** (disabled + hint). The "arrives for your next question" promise stays verbatim in spirit.

### ④ Packs — the quiet exit ramp

Small, secondary, clearly real-money ("Need more Points?"). Store-formatted prices verbatim. Mid-duel this block is the explanatory note instead — style it as information, not disappointment.

### Close / dismiss

Backdrop tap + an explicit affordance (the grab handle + a close action). The sheet should feel instantly dismissible — respect for the running game is the premium feel.

### Reference surfaces (visual siblings to reconcile with)

- `shared/streak-rewards-modal/` — `.so-dialog` composition + the Points-indigo identity + `.so-points-icon`
- `features/shop/` (post-#353) — Points-only pricing language, wallet hero, bundle pricing typography
- `shared/upgrade-modal/` — bottom-card anatomy (hero/eyebrow/grabber) — but note it predates the primitives; compose `.so-sheet`, don't copy its bespoke backdrop
- `shared/question-chrome/` — the host context the sheet floats over (timer strip, difficulty pill)

---

## States the design must cover

| State | Behavior (already implemented — design each one) |
|---|---|
| Bundles only (web) | No packs (no store metadata), usually no ad row → title + bundles + close |
| Ad row idle | "Watch ad · +1 charge (N left today)" + next-question hint |
| Ad pending | Spinner + "Verifying your reward…" (`role="status"`) |
| Ad timeout | Note: charge arrives automatically; sheet stays open; error cleared |
| Ad capped | Disabled button + "Daily ad limit reached" |
| Insufficient Points | Inline `role="alert"` error containing `Not enough Points` |
| Recharge/ad failure | Inline `role="alert"` error (`No ad available` substring on ad no-fill) |
| Busy | `store.busy()` / `buyingPack()` disable the relevant buttons |
| In duel | Packs replaced by the post-duel note; ad row absent; bundles + close remain |
| Pro user | Identical to free (ad row included) — no Pro-specific state |
| Keyboard was up | Input blurred on open (sanctioned fix) — sheet never hides behind the keyboard |
| Reduced motion | Primitives' entrance animation disabled (comes free with `.so-sheet`) |
| Light theme | Token-driven surfaces flip; no hand-rolled dark rgba |

---

## Tests

`power-bar.spec.ts` (16 tests) is component-API only — restructure markup freely. Two copy substrings are pinned via `rechargeError()` and must survive: `Not enough Points` and `No ad available`. The lazy-load discipline (Guardrail 2) is what actually protects the seven host spec files. After the pass: `npx vitest run src/app/shared/power-bar` and the host specs (`src/app/features/solo`, `logo-quiz`, `duel/duel-play.spec.ts`, `shop`) green from `frontend/`.

---

## Definition of Done

- [ ] Sheet composes `.so-backdrop` / `.so-sheet` / `.so-sheet__handle`; raw `z-index: 60/61` deleted
- [ ] `cdkTrapFocus` on the sheet; `role="dialog"`/`aria-label`/`role="alert"` preserved
- [ ] Zero `border: 1px solid …` declarations in `power-bar.css` (tonal steps or `--ghost-border` only), zero `color-mix()` foreground washes, zero hex literals
- [ ] Every Points amount in `--color-points*` + `--font-numeric` tabular; `.so-points-icon` for the glyph; no `≈ $`, no SAVE-%, no reference prices
- [ ] Header names the power being recharged; balance reads as a wallet chip
- [ ] All 13 states in the matrix visually designed (not just "still renders")
- [ ] Blur-on-open fix in `onChip()`; keyboard can no longer cover the sheet
- [ ] Tap targets ≥ 44px; reduced-motion honored
- [ ] `npx vitest run src/app/shared/power-bar` + host specs green; `npm run build` passes from `frontend/`
- [ ] Manual smoke on device/simulator: open from solo (0-charge chip), logo quiz with keyboard up, duel (no packs, note shown), ad pending→timeout path, light theme
- [ ] Screenshots (sheet in solo + duel contexts) attached to the PR

## Rollback

`git checkout <base> -- frontend/src/app/shared/power-bar/` — the pass touches only that folder.

---

## Agent handoff prompt (copy-paste)

> Redesign the recharge bottom sheet of `<so-power-bar>` in this Angular 20 app following `docs/superpowers/specs/2026-08-04-recharge-sheet-redesign-brief.md` exactly. It is a visual/markup pass plus the two sanctioned fixes (blur-on-open, token layering): touch only `frontend/src/app/shared/power-bar/`; preserve the component's public API, the lazy-load discipline, and every compliance invariant the brief lists. Compose the `.so-backdrop`/`.so-sheet` primitives from `styles/components/_modal.css`, use design tokens only, and apply the "Floodlit Arena" direction with Points indigo on every Points amount. Run `npx vitest run src/app/shared/power-bar` and the host specs, then `npm run build`, from `frontend/`. Create a feature branch first.
