# Shop Redesign Brief — `/shop` De-Slop Pass

**Date:** 2026-08-02
**Purpose:** Replace the visually generic first-pass Shop UI with a designed screen that belongs to the Stepover design system ("The Floodlit Arena", `DESIGN.md`).
**Handoff target:** `claude-design` agent (or any design-focused redesign pass).
**Branch:** Work on top of `feat/design-system-consolidation` (or after PR #345 merges). The pass depends on tokens introduced there — notably the `--color-points*` family. Create a feature branch before starting (e.g. `redesign/shop`).

---

## Context — what the Shop is

`/shop` is the **center slot of the bottom navbar**: the commerce hub of Monetization v3. It is one scrollable screen with five sections plus a pinned wallet:

| # | Section | What it does |
|---|---------|--------------|
| — | **Wallet / balance chip** | Live Stepover Points balance — the currency the whole screen spends |
| ① | **Pro hero** | Lifetime + subscription summary; tap → the existing upgrade modal |
| ② | **Points packs** | 5 consumable IAPs from the native store catalog (real money → Points) |
| ③ | **Power bundles** | 1/5/15 charges per power, Points-priced (Points → powers) |
| ④ | **Quizzes & content** | Themed/event quizzes with Points price + owned state (Points → content) |
| ⑤ | **Earn row** | Read-only faucet summary (streak, rewarded ads, quiz drip) — grants nothing |

The screen's one teaching job: **"Packs buy Points. Points buy powers & quizzes."** Real money enters at ② (and ①), Points flow out at ③/④, and ⑤ shows the free faucets so the economy reads as fair.

### Why the redesign

The current implementation (`frontend/src/app/features/shop/`) is **functionally complete and compliance-hardened but visually generic** — the classic AI-slop first pass:

- Every section is the same flat glass card (`--glass-bg` + 1px `--glass-border`) at the same radius with the same gap. No tonal layering, no hierarchy, no depth — this violates the No-Line Rule and the Layering Principle from `DESIGN.md`.
- The **money screen has no atmosphere**. No Floodlit Arena treatment, no display typography moment, nothing that makes the wallet feel like a wallet or the featured pack feel featured.
- The Points identity color (`--color-points` indigo — tokenized for exactly this screen) is **used nowhere**. Points amounts render in default foreground gray.
- Font families are partially hardcoded (`'Space Grotesk', 'Inter', sans-serif` literals in `shop.css`) instead of tokens/`.type-*` utilities.
- Section ④ hand-rolls a plain list row while the sibling `/quizzes` page renders the **same catalog** with `so-mode-card` (hero image, badge, lock + cost chip). The shop looks unrelated to the rest of the app.
- The featured pack is "featured" by a 1px accent border. The Pro hero is a gold-tinted rectangle.

**This is a visual/markup pass only.** All purchase logic, analytics, degradation states, and legal copy constraints already work and must survive intact.

---

## Files

**In scope — agent may modify:**

- `frontend/src/app/features/shop/shop.html`
- `frontend/src/app/features/shop/shop.css`
- `frontend/src/app/features/shop/shop.ts` — **imports only** (add `so-*` primitives to `imports: []` + import statements). Nothing else.
- `frontend/src/app/shared/ui/so-*/` — may create new primitives (see "Primitives")
- `frontend/src/app/shared/ui/index.ts` — export new primitives
- `frontend/src/app/features/shop/shop.spec.ts` — **only** if a pinned cosmetic string changes (see "Tests"); structural/behavioral assertions stay.

**Out of scope — do not touch:**

- Any service/store (`IapService`, `PowersStoreService`, `ProfileStore`, `ProService`, `QuizUnlockService`, `AuthService`, `AuthModalService`, `AnalyticsService`, `ShellUiService`)
- The upgrade modal, quiz-unlock modal, auth modal (the shop opens them; it does not restyle them)
- `themed-quizzes.ts`, routes, shell/nav, backend, tokens.css (consume tokens; don't add ad-hoc ones — if a genuinely reusable token is missing, propose it in the PR description instead of inventing a local literal)

---

## Guardrails (strict)

### 1. Preserve every template binding

The redesigned `shop.html` may restructure freely, but these exact signals/methods must still be bound (they are the component's whole public surface):

```
balance()                          — wallet chip
auth.isLoggedIn()                  — gates packs section + quiz taps
pro.isPro()                        — Pro hero owned state
packCards()                        — PackCard[]: { product: {id, price, …}, meta: {base, bonus, badge?}, totalPoints }
buyingPack(), packError()          — pack busy/error state
buyPack(card.product.id)           — pack purchase
openPro()                          — Pro hero tap
powerRows()                        — PowerRow[]: { key, name, desc, bundles: [{size: 1|5|15, cost}] }
powersStore.chargesFor(row.key)    — owned charges per power
powersStore.busy(), powerError()   — bundle busy/error state
buyBundle(row.key, b.size, b.cost) — bundle purchase
quizzes                            — readonly ThemedQuiz[] (config.title/.subtitle/.heroImage/.badge, unlockCost, quizKey, route)
isOwned(quiz), goQuiz(quiz)        — content section
approxUsd(points)                  — "≈ $X.XX" string for any Points price
streakLine()                       — earn-row streak copy
```

### 2. Keep the test-hook selectors

`shop.spec.ts` (297 lines) pins the structural contract via class hooks. Keep these class names on the equivalent elements (they're semantic BEM — restyle them, don't rename them):

`.shop-section--pro` `--packs` `--powers` `--content` `--earn` · `.shop-balance` · `.shop-pro` / `.shop-pro--owned` · `.shop-pack` / `.shop-pack--featured` · `.shop-bundle` / `.shop-bundle__usd` · `.shop-power` · `.shop-quiz__owned` / `.shop-quiz__usd` · `.shop-footnote` · `.shop-hint` · `.shop-error` · `[data-quiz]` on each content card.

Also keep: `role="status"` + aria-label on the balance chip, `role="alert"` on error lines, `aria-label` on each `<section>`.

### 3. Compliance invariants — cannot be "designed away"

These are legal/store-review constraints, not styling choices. The spec enforces most of them.

- **No fictitious reference prices.** Never a crossed-out "was" price, `-X%`, or `<s>/<del>/<strike>` anywhere (EU Omnibus Art. 6a / FTC 16 CFR 233.1). The spec greps for these. Pro pricing is **"Founders price" framing only** — forward-looking copy ("the price rises after launch"), never a comparison to a price nobody paid.
- **Bonus ≠ discount.** Pack framing is "`500 + 50 BONUS`" (a real bonus) — never "10% off" or "save $X".
- **≈$ transparency (EU virtual-currency):** every Points-**priced** item (power bundles, quiz unlocks) shows `approxUsd(cost)`; the basis is disclosed in **exactly one** `.shop-footnote`; the ≈$ line is **never printed inside a pack card** (bonus Points give packs a different effective rate — the spec asserts packs contain no `≈` string).
- **Signed-out users never see enabled buy buttons** (packs section renders a sign-in hint). A store purchase without a session charges money whose credit can't land.
- **Web / missing store metadata → hint, never dead purchase cards** ("Points packs are available in the Stepover app on iOS and Android").
- **No new purchase surfaces.** The shop opens the existing upgrade modal / quiz-unlock modal / recharge RPC. It never grants, never inlines a new checkout, never adds urgency mechanics (fake timers, countdowns, "only X left").
- Merchandising badges stay limited to the truthful pair: `MOST POPULAR` (550 pack) and `BEST VALUE` (1200 pack).

### 4. Tokens only + anti-slop commitments

All colors/spacing/radii/shadows/fonts from `frontend/src/styles/tokens.css` (`--color-*`, `--space-*`, `--radius-*`, `--glass-*`, `--glow-*`, `--shadow-*`, `--font-*` / `.type-*` utilities). No hex literals, no hardcoded font-family strings (fix the two existing ones). Numbers (balance, Points amounts, prices) use `--font-numeric` (Space Grotesk) with `font-variant-numeric: tabular-nums`.

The `DESIGN.md` Anti-Slop table applies in full — the ones this screen currently violates:

| Never | Always |
|-------|--------|
| 1px solid opaque borders | Tonal surface steps (`--color-surface-lowest` → `-highest`); ghost border only if containment is strictly necessary |
| Uniform card grids where nothing leads | High-contrast hierarchy; one hero moment per screen |
| Gradient backgrounds on plain surfaces | Gradients for CTAs + atmospheric overlays only |
| Border-radius > 12px on primary cards | `--radius-lg` (12px) max on cards |
| Decorative blobs/particles/orbs | Atmospheric depth via layering + glass + glow |

**Color-identity amendment for this screen** (supersedes the blanket "no purple/violet" rule): the shop uses **three sanctioned identity colors**, each with a strict job —

- **iOS blue `--color-accent`** — interactive accent (CTAs, featured emphasis), as everywhere.
- **Points indigo `--color-points` / `-light` / `-soft` / `-bg` / `-border`** — marks Points *value* wherever it appears: the wallet balance, pack point-amounts, bundle costs, quiz costs, earn-row highlights. This family was tokenized precisely so the shop and the streak-rewards modal share one Points identity. Indigo is **only** for Points-value elements — never a general surface tint.
- **Pro gold `--color-pro` / `--color-pro-bg` / `--glow-gold`** — exclusively the Pro hero (matches the existing upgrade modal's identity).

### 5. Layout chrome (already correct — keep)

- The page opts into the fixed top-nav (`showTopNavBar(true)` in `ngOnInit`): root padding-top clears `var(--top-nav-reserve)`. Do **not** add bottom padding for the nav pill — `<app-shell>` reserves it; re-adding doubles the dead zone.
- Root column: `max-width: var(--app-max-width); margin: 0 auto` — widens to 1100px at ≥768px automatically. The pack grid and power rows should use the width gracefully (grid columns, not a stretched 480px strip).
- Light theme is reachable (ThemeService toggle in local 2-player): rely on the glass tokens (they flip automatically); don't hand-roll rgba surfaces that stay dark.

---

## Design direction — the creative ask

The Floodlit Arena, applied to commerce: **a club shop under stadium lights at night**, not a SaaS pricing page. Dark tonal surfaces, glass that floats, one big display-type moment, and the three identity colors doing their jobs. Specific intents per section — treat these as direction, not pixel specs; you own the composition:

### Wallet (the emotional anchor)

The balance is the protagonist — everything below either fills it or spends it. Give it a real moment: large `--font-numeric` tabular digits in Points indigo, likely fused with the page header rather than today's detached pill floating at top-right over a `margin-top: -2rem` hack. It stays visible while scrolling (sticky treatment is fine — consider the full header condensing into the current compact chip once the user scrolls, rather than two unrelated elements). This is the one place a floodlit glow (`--glow-accent-*` reworked to the indigo family via a local variable) earns its keep.

### ① Pro hero — the broadcast-premium moment

Gold identity, and the only section allowed a gradient treatment (it's a CTA surface). It should read like a stadium-hoarding ad for the club's premium tier: display typography (`.type-headline-*` / `--font-display` if it fits), `--glow-gold` restraint, FOUNDERS PRICE badge kept. The owned state ("PRO ACTIVE / You're Pro") flips from sell to thanks — calmer, no CTA affordance, still gold.

### ② Points packs — the merchandising shelf

Five SKUs, displayed most-popular-first (`550` leads — this ordering is deliberate, keep it). The featured card must be *architecturally* featured — larger scale / elevation / glow — not just a colored border. Point amounts big in `--font-numeric` + indigo; the real-money price is the quiet part (store-formatted string from `card.product.price` — render verbatim, it's localized). Bonus line ("500 + 50 BONUS") as a chip-like accent, not fine print. Consider a horizontal snap-scroll shelf on phone vs. grid on ≥768px — your call; whatever makes 5 cards breathe in 480px.

### ③ Power bundles — the utility aisle

Denser, calmer than packs — this is where Points get spent routinely. Each power row: name, one-line description, owned-charges count, and the 1/5/15 price steps. The 1/5/15 triplet should read as one control (segmented steps) rather than three sibling buttons. Costs in indigo (they're Points), `≈ $` in muted small type (compliance — must stay per bundle). This section carries the "Points buy powers" half of the teaching model — a subtle visual link back to the wallet (shared indigo) does that; explanatory copy does not.

### ④ Quizzes & content — parity with /quizzes

Use `so-mode-card` (or a compact variant of it) exactly like the `/quizzes` page does — hero image, badge, lock state, cost chip. The shop showing the same artwork as the rest of the app is what makes it feel native rather than bolted-on. Owned state → "OWNED · Play" affordance; locked → cost in indigo + `≈ $`. If a compact variant is needed, extend `so-mode-card` with a `variant`/`height` input rather than forking a new component.

### ⑤ Earn row — the trust footer

Deliberately modest: read-only, three lines with icons (streak / rewarded ads / quiz drip). It exists to make the economy feel fair, not to convert. Muted foreground, small type, no card-per-row — one quiet surface. The streak line is dynamic (`streakLine()`) and may announce a claimable reward; a small indigo highlight for that state is appropriate.

### Reading order & rhythm

Today all five sections have identical visual weight. The redesign's hierarchy: **Wallet > Pro hero > Packs > Powers > Content > Earn**, with the section label system (`so-section-header`) providing the rhythm instead of uniform card frames. `page-stagger` entrance is already applied at the root — keep it, honor `prefers-reduced-motion`.

### Reference screens (visual siblings to reconcile with)

- `/quizzes` (`features/quizzes/`) — `so-section-header` + `so-mode-card` usage for the same catalog
- Home (`features/home/`) — section rhythm + `so-mode-card`/`so-mode-row` language
- `shared/upgrade-modal/` — the Pro gold identity the hero must match
- `shared/streak-rewards-modal/` — the Points indigo identity the wallet must match
- `shared/power-bar/` (recharge sheet) — existing power iconography/naming and web-degradation pattern

---

## Primitives

**Reuse (frozen APIs — do not redesign):**

| Primitive | API (inputs → outputs) |
|---|---|
| `so-section-header` | `label`, `action?`, `tight` → `actionClicked` |
| `so-mode-card` | `title`, `subtitle`, `badge`, `image`, `accent`, `height`, `locked`, `cost` → `pressed` |
| `so-button` | `variant: primary\|secondary\|ghost\|tertiary\|danger\|error\|gold`, `size`, `disabled`, `fullWidth`, `accent` → `pressed` |
| `so-chip` | `variant`, `size` |
| `.pressable` utility | tap feedback — keep on every tappable card |

**May create** (only if genuinely reusable; standalone component under `shared/ui/so-*/`, exported from `index.ts`, API documented in the component): e.g. a `so-points-price` (Points amount + optional ≈$ sub-line, indigo identity in one place) or a `so-wallet-chip`. Don't create single-use primitives for layouts that are just shop CSS.

---

## States the design must cover

| State | Behavior (already implemented — design each one) |
|---|---|
| Signed out | Packs → "Sign in to buy Points packs." hint; powers → "Sign in to see your powers."; Pro hero + quiz taps open the auth modal |
| Web / no store metadata | Packs → "…available in the Stepover app on iOS and Android." hint; **never** dead purchase cards |
| Pro active | Hero owned state; rest of shop unchanged |
| Purchase in flight | `buyingPack()` disables all pack cards (`cursor: progress` today — a designed busy state is welcome); `powersStore.busy()` disables bundles |
| Insufficient Points | Inline `.shop-error` under powers: "Not enough Points — grab a pack above or earn more below." (role="alert") |
| Purchase failed | Inline `.shop-error` under packs (role="alert") |
| No quizzes | `@empty` hint "No themed quizzes right now — check back soon." |
| No available powers | Section renders the sign-in hint (server catalog empty) |
| Wide (≥768px) | Column widens to 1100px — grids reflow, nothing stretches |
| Light theme | Glass tokens flip automatically — verify nothing hand-rolled stays dark |

---

## Tests

`shop.spec.ts` must pass. It pins behavior (purchase calls, auth gating, unlock flow), compliance (≈$ per priced item, single footnote, no ≈$ in packs, no reference-price strings/elements), and structure (section hooks, featured pack, 3 bundles per power). If you change a **pinned cosmetic string** (e.g. hint copy), update the matching assertion in the same commit — but the compliance and behavioral assertions are non-negotiable and must not be weakened. Strings currently asserted verbatim: `FOUNDERS PRICE`, `PRO ACTIVE`, `OWNED`, `iOS and Android`, `≈ $0.50`, the balance value, `MOST POPULAR` placement on the $4.99 pack.

---

## Definition of Done

- [ ] `shop.html` restructured; `shop.css` rewritten; `shop.ts` changed in `imports`/import statements only
- [ ] Section ④ renders through `so-mode-card` (or a variant added to it)
- [ ] Zero hex literals / hardcoded font-family strings in `shop.css` (`grep -nE '#[0-9a-fA-F]{3,8}|font-family:.*(Grotesk|Inter|Lexend)' shop.css` → only token refs)
- [ ] Points indigo, Pro gold, iOS blue each used per the identity rules; no other expressive color
- [ ] All test-hook selectors + aria roles preserved; `npx vitest run src/app/features/shop` green from `frontend/`
- [ ] `npm run build` passes from `frontend/`
- [ ] All states in the matrix above visually designed (not just "still renders")
- [ ] `prefers-reduced-motion` honored for any new motion; tap targets ≥ 44px
- [ ] Manual smoke on device/simulator: scroll behavior with sticky wallet, top-nav clearance, bottom-nav clearance, wide layout, light theme
- [ ] Screenshots (phone + ≥768px) attached to the PR

## Rollback

`git checkout feat/design-system-consolidation -- frontend/src/app/features/shop/` — new `so-*` primitives are additive and may stay.

---

## Agent handoff prompt (copy-paste)

> Redesign the `/shop` route of this Angular 20 app following `docs/superpowers/specs/2026-08-02-shop-redesign-brief.md` exactly. It is a visual/markup pass: touch only the files marked in scope; preserve every template binding, test-hook class, aria role, and compliance invariant the brief lists. Use design tokens only (`frontend/src/styles/tokens.css`) and the existing `so-*` primitives where specified. Apply the "Floodlit Arena" direction from `DESIGN.md` with the three identity colors (accent blue / Points indigo / Pro gold) used per the brief's rules. Run `npx vitest run src/app/features/shop` and `npm run build` from `frontend/` before declaring done. Create a feature branch first.
