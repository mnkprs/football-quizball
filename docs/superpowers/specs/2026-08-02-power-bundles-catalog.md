# Power Bundles — catalog spec (input for the shop redesign)

> Handoff document for the shop UI redesign. It is self-contained: everything a
> design session needs is in this file. Companion to
> `2026-08-02-shop-redesign-brief.md`. Prices are FINAL unless the founder
> revises them here — do not invent bundle contents, counts, or prices.

## Context a fresh session needs

- **Stepover Points** is the app's soft currency (1 pt ≈ 1¢, disclosed in the
  shop as "approximate value at the 100 pts = $1 base rate"). Players buy
  Points with real money (packs: 100/$0.99 · 210/$1.99 · 550/$4.99 ·
  1200/$9.99 · 2800/$19.99) and spend Points on power charges.
- **Powers** are charge-based consumables, applied server-side. The four
  sellable powers, their glyphs (already used by `<so-power-bar>`), current
  single-charge prices, and where each works:

  | Power | Glyph | 1× price | Usable in |
  |---|---|---|---|
  | 50/50 (`fifty_fifty`) | `50:50` | 40 | Solo normal (MC) only |
  | Double (`double_points`) | `2×` | 50 | Solo normal, logo quiz, duels |
  | Skip (`skip`) | `⏭` | 60 | Duels only (per-duel cap ×1) |
  | Letter reveal (`letter_reveal`) | `A_` | 35 | Logo quiz + logo duels (duel cap ×2) |

- Single-power multi-packs already exist: ×5 at ~15% off, ×15 at ~30% off
  (e.g. 50/50: 170/420 · 2×: 210/525 · skip: 255/630 · reveal: 150/370).
- Hardcore modes are powers-free by design. Never merchandise powers as
  affecting ELO — the ranked rating is untouchable by any power.

## The bundle catalog (five combined bundles)

| # | Bundle | Theme tag | Contents | À la carte | **Price** | Saving | ≈ USD |
|---|---|---|---|---|---|---|---|
| 1 | **First Touch** | Starter | 1× 50/50 · 1× 2× · 1× skip | 150 | **120** | 20% | $1.20 |
| 2 | **Derby Day** | Duels | 3× skip · 3× 2× | 330 | **250** | 24% | $2.50 |
| 3 | **Crest Collector** | Logo Quiz | 5× A_ · 5× 2× | 425 | **330** | 22% | $3.30 |
| 4 | **Match Winner** | Solo | 5× 50/50 · 5× 2× | 450 | **350** | 22% | $3.50 |
| 5 | **Full Kit** | Everything | 10× 50/50 · 10× 2× · 5× skip · 5× A_ | 1,375 | **950** | 31% | $9.50 |

Design intent behind the numbers (so layout decisions can lean on it):

- **Mode-coherent**: each themed bundle contains only charges its buyer's mode
  can use (Derby Day = exactly three full duel loadouts, since duels cap
  skip ×1 + 2× ×1 per match). Only First Touch and Full Kit cross modes.
- **Discount ladder**: bundles sit at 20–24% off à la carte — deeper than the
  ×5 single-packs, ~8% cheaper than assembling the same contents from them —
  so a bundle is always strictly the better buy at its size. Full Kit alone
  (31%) beats the blended ×15 rate: it is the legitimate "best per-charge
  value in the shop" and the only bundle that may carry **BEST VALUE**.
- **Pack composability**: prices sit just under pack totals ($4.99/550 clears
  #3 or #4 with change; $9.99/1200 clears Full Kit with exactly 250 left —
  which is a Derby Day). The "leftover buys the next thing" chain is
  deliberate; the design may surface it ("1200 pack = Full Kit + Derby Day").

## Hard constraints the design MUST respect

1. **Real reference prices only.** Every "SAVE 22%" claim is computed against
   the 1× à-la-carte prices, which are genuinely charged in-app. NEVER render
   a crossed-out price that was not actually charged, and never print the
   "1 pt = 1¢" rate beside an individual item — the ≈$ equivalents share ONE
   footnote: "Approximate value at the 100 pts = $1 base rate."
2. **Singles survive.** Bundles are the shop's primary power merchandising,
   but the 1× single-charge purchase must remain available (the in-game
   0-charge rescue sheet depends on it, and it anchors the % claims). The
   design may demote/collapse the single-power 1/5/15 grid — not delete it.
3. **Flag-gated visibility.** Skip is duel-only and the `powers.duel` feature
   flag is OFF in production. Bundles #1, #2 and #5 contain skips and must be
   hideable per-bundle by flag — launch state shows only #3 and #4. Design
   the grid so 2, 3 or 5 visible bundles all look intentional.
4. **Card contract**: name · theme tag · content chips (existing power glyphs
   with ×N counts) · Points price · "≈ $X.XX" · save-% badge · optional
   BEST VALUE (Full Kit only). Balance chip stays pinned at screen top.
5. **No cash pressure**: bundle cards spend Points only. If the balance can't
   cover a bundle, show the shortfall ("need 130 more") and route to the
   packs section — never a direct-to-payment prompt from the failure state.

## Open decision (founder)

First Touch as designed is repeatable at 120. Alternative: one-time-per-account
starter at ~95 (converts harder, needs server state to enforce). The design
should work for either; label copy differs ("Starter bundle" vs "One-time
offer").

## Implementation notes (NOT design scope — for the build that follows)

- Server-authoritative bundle catalog constant (like `POINTS_PACKS` /
  `COSMETICS_CATALOG`); the client never sends prices or contents.
- One new idempotent SECURITY DEFINER RPC: single `spend_points` ledger row
  (reason `power_bundle`, key `bundle:{user}:{requestId}`) + ALL charge grants
  in the same transaction. Never N sequential recharge calls — a mid-sequence
  failure would half-deliver a bundle.
- Per-bundle feature-flag wiring for constraint #3; analytics
  `shop_bundle_purchased {bundle_id}`.
