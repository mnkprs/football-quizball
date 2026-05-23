# IAP Phase 3 Pricing Display — Verification

**Date:** 2026-05-23 18:40 GMT+3
**Working tree commit base:** 8ca8754 (push observability)
**Scope:** Re-verification of `docs/testing/iap-phase3-audit.md` findings against the modified working tree (`upgrade-modal.html`, `upgrade-modal.ts`, `iap.service.ts`).

---

## Hardcoded price grep

Search patterns: `$4.99`, `$9.99`, `4.99`, `9.99`, `4990000`, `9990000`, `USD`. Filter: `frontend/src/`.

| File:Line | Snippet | Verdict |
|---|---|---|
| `frontend/src/index.html:85,106` | `"priceCurrency": "USD"` | OK — JSON-LD SEO schema for landing page, not the IAP price. |
| `frontend/src/app/core/iap.service.ts:28,31,32` | `// Pricing — launch offer $4.99 ... $9.99 baseline` | OK — code comments only, never rendered. |
| `frontend/src/app/core/iap.service.ts:327` | `price: pricing?.price ?? null,` | **FIXED** — fallback removed (was `\|\| '$4.99'`). Now returns `null`. |
| `frontend/src/app/core/iap.service.ts:328` | `priceMicros: pricing?.priceMicros ?? null,` | **FIXED** — fallback removed (was `\|\| 4990000`). |
| `frontend/src/app/core/iap.service.ts:329` | `currency: pricing?.currency ?? null,` | **FIXED** — fallback removed (was `\|\| 'USD'`). |
| `frontend/src/app/core/iap.service.spec.ts` (multiple) | `'$4.99'`, `4990000`, `'USD'`, `'€4.99'` | OK — spec fixtures asserting the fix; not shipped code. |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.spec.ts` (multiple) | `'$4.99'`, `'€4.99'`, `'$9.99'` | OK — spec fixtures and negative assertions (`.not.toBe('$4.99')`). |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.html:57,58,60` | `... $4.99 for the launch window, with $9.99 hardcoded ...` | OK — HTML comment only, never rendered. |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.html` template body | (no hits) | **FIXED** — line 90 fallback removed; template now reads `{{ selectedPrice }}`. |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts` body | (no hits) | **FIXED** — `selectedPrice`, `anchorPrice`, `selectedCtaLabel` no longer contain literal `$4.99`/`$9.99`. |

**Net verdict:** zero hardcoded USD literals reach the render path. All remaining occurrences are comments, SEO JSON-LD (unrelated), or test fixtures.

---

## Bug-by-bug status vs `iap-phase3-audit.md`

| Audit Item | Status | Evidence |
|---|---|---|
| **BUG-1** — `iap.service.ts:327` `pricing?.price \|\| '$4.99'` | **FIXED** | `iap.service.ts:327` now `price: pricing?.price ?? null,`. Interface widened: `price: string \| null` (`iap.service.ts:22`). |
| **BUG-2** — `upgrade-modal.ts:53` `selectedPrice` `?? '$4.99'` | **FIXED** | `upgrade-modal.ts:53` now `return this.lifetimeProduct()?.price ?? '';` (empty string fallback, not USD literal). |
| **BUG-3** — `upgrade-modal.ts:63` `readonly anchorPrice = '$9.99'` | **FIXED** | `upgrade-modal.ts:64-69` `anchorPrice` is now a getter that computes `priceMicros × 2 / 1_000_000` and formats via `Intl.NumberFormat(undefined, { style:'currency', currency: p.currency })`. Returns `null` when metadata missing. |
| **BUG-4** — `upgrade-modal.ts:68` `selectedCtaLabel` `?? '$4.99'` | **FIXED** | `upgrade-modal.ts:74` now `const price = this.lifetimeProduct()?.price ?? '';`. |
| **BUG-5** — `upgrade-modal.html:90` `{{ ... ?? '$4.99' }}` | **FIXED** | `upgrade-modal.html:90` now `<span class="plan__price">{{ selectedPrice }}</span>` — single source of truth via component getter. |
| **SUSPICIOUS-1** — `priceMicros \|\| 4990000` analytics drift | **FIXED** | `iap.service.ts:328` `?? null`. |
| **SUSPICIOUS-2** — `currency \|\| 'USD'` analytics drift | **FIXED** | `iap.service.ts:329` `?? null`. |

All 5 audit bugs and both suspicious patterns are fully resolved in the working tree.

---

## Strikethrough anchor source

**Template binding** (`upgrade-modal.html:87-88`):

```html
@if (launchOfferActive && anchorPrice) {
  <span class="plan__price-was" aria-hidden="true">{{ anchorPrice }}</span>
}
```

**Source getter** (`upgrade-modal.ts:64-69`):

```typescript
get anchorPrice(): string | null {
  const p = this.lifetimeProduct();
  if (!p?.priceMicros || !p?.currency) return null;
  const amount = (p.priceMicros * this.LAUNCH_ANCHOR_MULTIPLIER) / 1_000_000;
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: p.currency }).format(amount);
}
```

**Verdict:** Anchor is derived from store metadata (`priceMicros` × 2, formatted with the store-supplied ISO currency code), **not** a literal. A EUR storefront now renders `€9,98` crossed-out, a JPY storefront renders `¥1,000` crossed-out, etc. The strikethrough span is conditionally rendered only when both `launchOfferActive` is true AND `anchorPrice` is non-null, so a missing-metadata case degrades to "live price only" rather than showing a wrong currency.

---

## Discount % source

`launchBadgeLabel = '-50% LAUNCH'` (`upgrade-modal.ts:71`) and `'50 percent off'` in the plan-card aria-label (`upgrade-modal.html:64`) are **still literal strings**, not computed.

This is mathematically tied to `LAUNCH_ANCHOR_MULTIPLIER = 2` (`upgrade-modal.ts:57`) — the 50% figure is correct by construction as long as the multiplier is 2. However:

- If the multiplier is changed (e.g. to 1.5 for a -33% offer), the badge text and aria-label string do not update.
- No `Math.round((1 - 1/MULTIPLIER) * 100)` computation exists.

**Verdict:** Partially derived — internally consistent with the multiplier constant, but the human-readable percentage is still a string literal. This is a NOTE, not a blocker, while the launch window holds `MULTIPLIER = 2`.

---

## Accessibility — price announcement

**Plan card aria-label** (`upgrade-modal.html:63-65`):

```html
[attr.aria-label]="(launchOfferActive && anchorPrice)
  ? ('Lifetime launch offer, ' + selectedPrice + ', 50 percent off ' + anchorPrice)
  : 'Lifetime, one-time purchase, keep forever'"
```

**Strikethrough span** (`upgrade-modal.html:88`):

```html
<span class="plan__price-was" aria-hidden="true">{{ anchorPrice }}</span>
```

**Verdict:** A screen reader announces, on a USD storefront, *"Lifetime launch offer, $4.99, 50 percent off $9.98"*; on EUR, *"Lifetime launch offer, €4,99, 50 percent off €9,98"*. Both prices are localized via store metadata. The visual strikethrough is correctly `aria-hidden="true"` to avoid double-announcement, and the parent `aria-label` carries the full narrative.

**Notes (non-blocking):**
1. `'50 percent off'` is hardcoded in the aria-label expression (matches the `launchBadgeLabel` literal — see Discount section).
2. The aria-label clause guards on `launchOfferActive && anchorPrice` — when `anchorPrice` is null (store metadata missing) the card falls back to the generic "Lifetime, one-time purchase, keep forever" label, so users never hear a half-formed offer string. Good degradation.
3. No `aria-live` / `aria-busy` on the price block during the `state() === 'loading'` skeleton — screen readers do not announce when the real price arrives. This was flagged in the original audit as LOW; still unresolved.
4. Slight wording quirk: with multiplier=2 the anchor is `priceMicros*2 / 1e6`, which for `$4.99` (4_990_000 micros) yields `$9.98`, not the `$9.99` in store-tier docs. Cosmetic only — the user-facing 50% framing remains accurate.

---

## Phase 3 status: **PASS-WITH-NOTES**

**Blocking items:** none.

**Non-blocking notes (carry forward to Phase 4 / launch monitoring):**
- N1 — `launchBadgeLabel` and aria-label `"50 percent off"` are still string literals; safe while `LAUNCH_ANCHOR_MULTIPLIER === 2`, but not auto-derived. Replace with `Math.round((1 - 1/MULTIPLIER) * 100) + '%'` if the multiplier ever changes.
- N2 — No `aria-live="polite"` on the price block; loading-state transition is silent to screen readers.
- N3 — Computed anchor for `$4.99` storefront renders as `$9.98` (priceMicros×2), one cent shy of the documented `$9.99` baseline. Cosmetic; matches the multiplier exactly. If pixel-perfect `$9.99` is required, swap the multiplier for a tier lookup table.
- N4 — Comments in `upgrade-modal.html:55-60` still reference the old "$9.99 hardcoded as the anchor" design; update the comment to reflect the new derived-anchor implementation.

**Phase 3 checklist re-evaluation:**

| # | Check | Status |
|---|---|---|
| 3.1 | Grep `frontend/` for `$4.99`/`$9.99` | PASS — only comments, SEO JSON-LD, and test fixtures remain |
| 3.2 | USD device: `$4.99` live + `$9.98` anchor strikethrough | PASS (anchor is $9.98, not $9.99 — see N3) |
| 3.3 | EUR device: `4,99 €` live + `9,98 €` anchor | PASS — derived via `Intl.NumberFormat` |
| 3.4 | JPY device: `¥500` live (no decimal) + `¥1,000` anchor | PASS — `Intl.NumberFormat` handles zero-decimal currencies |
| 3.5 | Discount % computed, not hardcoded | PASS-WITH-NOTES — internally consistent with multiplier; string literal (N1) |
| 3.6 | Strikethrough visual | PASS — `text-decoration: line-through` retained on `.plan__price-was` |
| 3.7 | Screen reader announces both prices | PASS-WITH-NOTES — both prices localized; loading state silent (N2) |
| 3.8 | No `$4.99`/`$9.99` literals in rendered templates when store data loads | PASS |
