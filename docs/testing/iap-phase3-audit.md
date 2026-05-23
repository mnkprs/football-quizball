# IAP Phase 3 Pricing Display Audit

**Date:** 2026-05-23
**Commit audited:** 6da854f (v0.10.0.97 -- $4.99 launch offer with $9.99 anchor)
**Scope:** frontend/ directory -- read-only static analysis. No source code was modified.

---

## 1. Grep Results -- Hardcoded Price Strings

Search terms: $4.99, $9.99, 4.99, 9.99, 499, 999

| File | Line | Match | Classification | Notes |
|------|------|-------|----------------|-------|
| `frontend/src/app/core/iap.service.ts` | 28 | `$4.99` | OK | Code comment only, never rendered |
| `frontend/src/app/core/iap.service.ts` | 34 | `$9.99` | OK | Code comment only, never rendered |
| `frontend/src/app/core/iap.service.ts` | 327 | `$4.99` | **BUG** | Fallback price string shown to user if store metadata unavailable |
| `frontend/src/app/core/iap.service.ts` | 328 | `4990000` | SUSPICIOUS | Fallback priceMicros -- hardcoded USD assumption |
| `frontend/src/app/core/iap.service.ts` | 329 | `USD` | SUSPICIOUS | Fallback currency -- hardcoded USD assumption |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts` | 53 | `$4.99` | **BUG** | Fallback in `selectedPrice` getter, shown in template |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts` | 63 | `$9.99` | **BUG** | `anchorPrice` always USD, never localized |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts` | 68 | `$4.99` | **BUG** | Fallback in `selectedCtaLabel` getter, shown in CTA button |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.html` | 57-58 | `$4.99 / $9.99` | OK | HTML comment, never rendered |
| `frontend/src/app/shared/upgrade-modal/upgrade-modal.html` | 90 | `$4.99` | **BUG** | Template expression fallback -- lifetimeProduct()?.price ?? '$4.99' |

**Total: 5 BUGs, 2 SUSPICIOUS, 4 OK**

---

## 2. Price Determination Architecture

### How prices should flow

1. `IapService.initialize()` registers product `stepovr_pro_lifetime_v2` with `cordova-plugin-purchase` (CdvPurchase global)
2. The native store (StoreKit on iOS / Play Billing on Android) returns localized pricing metadata
3. `IapService.refreshProducts()` maps `lifetime.pricing.price` into `IAPProduct.price` (a pre-formatted locale string like `4,99 EUR` or `500 JPY`)
4. `UpgradeModalComponent.loadProducts()` calls `iap.getProducts()` and stores the result in the `lifetimeProduct` signal
5. The template reads `lifetimeProduct()?.price` for display

### Fallback chain (where bugs live)

There are TWO separate fallback layers, both hardcoding USD:

**Layer 1 -- IapService (iap.service.ts:327-329)**

When the CdvPurchase store returns a product but `pricing` is absent/null:

```typescript
price: pricing?.price || '$4.99',
priceMicros: pricing?.priceMicros || 4990000,
currency: pricing?.currency || 'USD',
```

A EUR user whose store metadata loads slowly or fails will see $4.99 -- a US-formatted string with a dollar sign.

**Layer 2 -- UpgradeModalComponent (upgrade-modal.ts:53, :63, :68 + upgrade-modal.html:90)**

When the `lifetimeProduct` signal is null (store initialization failed entirely):

```typescript
// selectedPrice getter
return this.lifetimeProduct()?.price ?? '$4.99';

// readonly field
readonly anchorPrice = '$9.99';

// selectedCtaLabel getter
const price = this.lifetimeProduct()?.price ?? '$4.99';
```

```html
<!-- upgrade-modal.html:90 -->
{{ lifetimeProduct()?.price ?? '$4.99' }}
```

---

## 3. Currency Formatting Approach

- **Live price:** Delegated entirely to the native store SDK. `pricing.price` is a pre-formatted locale string produced by StoreKit / Play Billing (e.g., `4,99 EUR`, `$4.99`, `500 JPY`). No `Intl.NumberFormat` is used in the frontend.
- **Anchor price:** Hardcoded string `$9.99` -- always USD, never localized. This is a documented design constraint (Apple non-consumables have no Introductory Offer API), acknowledged in comments in both `iap.service.ts` and `upgrade-modal.ts`. However, it breaks for non-USD storefronts: a EUR user sees `$9.99` crossed out next to `4,99 EUR`.
- **priceMicros / currency fields:** Used for analytics and potential future backend validation, not for display. The hardcoded fallbacks (`4990000` / `USD`) are SUSPICIOUS -- if analytics ever segment by currency, USD will be recorded for non-USD purchases when metadata fails to load.

---

## 4. Discount Percentage

- **Hardcoded -- not computed.**
- `launchBadgeLabel = '-50% LAUNCH'` (`upgrade-modal.ts:65`) -- literal string, not derived from a `priceMicros` comparison.
- The `aria-label` on the plan card (`upgrade-modal.html:64`) also contains the hardcoded string `50 percent off`.
- The 50% figure is mathematically correct while both tiers are live ($4.99 vs $9.99 = 49.85%, rounded to 50%), but will silently become wrong if the launch price changes without updating this string.
- **No computed discount guard exists.**

---

## 5. Strikethrough Anchor Price -- Visual Treatment

**Template (`upgrade-modal.html:88`):**

```html
<span class="plan__price-was" aria-hidden="true">{{ anchorPrice }}</span>
```

**CSS (`upgrade-modal.css`, `.plan__price-was`):**
- `text-decoration: line-through`
- `text-decoration-thickness: 1.5px`
- `font-size: 13px` (vs 20px for the live price -- intentional visual hierarchy)
- `color: var(--color-muted-foreground)` -- muted/secondary color token

The element is `aria-hidden="true"`, so the strikethrough is purely visual. Screen readers recover the anchor price via the parent `[attr.aria-label]` binding on the plan card (see Section 6).

**Note:** The `#999` occurrences in `upgrade-modal.css` are hex color values, not price strings. They are OK.

---

## 6. Accessibility -- Screen Reader Announcements

### Current implementation

**Plan card aria-label (`upgrade-modal.html:63-65`):**

```html
[attr.aria-label]="launchOfferActive
  ? ('Lifetime launch offer, ' + selectedPrice + ', 50 percent off ' + anchorPrice)
  : 'Lifetime, one-time purchase, keep forever'"
```

When `launchOfferActive` is true, VoiceOver / TalkBack reads:
`Lifetime launch offer, [selectedPrice], 50 percent off [anchorPrice]`

### Issues

1. **Hardcoded percentage in aria-label** -- `50 percent off` is a string literal embedded in the binding expression. If the discount badge changes, the aria-label diverges silently.

2. **anchorPrice in aria-label is USD-only** -- `anchorPrice` is `$9.99`. A EUR user hears `50 percent off $9.99` -- wrong currency, confusing alongside a localized live price.

3. **`.plan__price-was` is aria-hidden** -- The strikethrough span is correctly hidden from the accessibility tree. Screen readers rely on the parent aria-label for the anchor price narrative. This is the right pattern, but it amplifies Bug #3 since the only a11y disclosure of the anchor price is the hardcoded USD string.

4. **No loading state announcement** -- While `state() === 'loading'`, the price skeleton is shown but no `aria-busy` or `aria-live` region announces when the real price is ready.

---

## 7. Phase 3 Checklist Results

| # | Check | Status | Notes |
|---|-------|--------|-------|
| 3.1 | Grep frontend/ for $4.99 / $9.99 | DONE | 5 bugs + 2 suspicious found (see Section 1) |
| 3.2 | USD device shows $4.99 live + $9.99 anchor | PASS (expected) | Hardcoded USD strings display correctly on USD storefronts |
| 3.3 | EUR device shows 4,99 EUR live + EUR-formatted anchor | FAIL | Live price localizes via SDK; anchor always shows $9.99 |
| 3.4 | JPY device shows 500 JPY live (no decimal) | CONDITIONAL PASS | Live price from SDK should localize; anchor shows $9.99 |
| 3.5 | Discount % is computed, not hardcoded | FAIL | -50% LAUNCH and 50 percent off are hardcoded strings |
| 3.6 | Strikethrough visual confirmed | PASS | text-decoration: line-through with correct muted styling |
| 3.7 | Screen reader announces both prices correctly | PARTIAL | Live price OK; anchor price USD-only; loading state not announced |
| 3.8 | No $4.99/$9.99 in rendered templates when store data loads | FAIL | upgrade-modal.html:90 has ?? '$4.99' template fallback |

---

## 8. Bug Summary

### BUG-1: IapService fallback price is USD-hardcoded
**File:** `frontend/src/app/core/iap.service.ts:327`
**Code:** `price: pricing?.price || '$4.99'`
**Impact:** If the CdvPurchase store initializes the product but returns null/undefined pricing (e.g., slow network, partial load), the user sees a USD string regardless of their locale.
**Fix:** Return `null` or omit the fallback; surface a loading/error state in the modal rather than showing a wrong price.

### BUG-2: UpgradeModal selectedPrice getter hardcodes USD fallback
**File:** `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts:53`
**Code:** `return this.lifetimeProduct()?.price ?? '$4.99';`
**Impact:** If product loading fails entirely, the modal shows $4.99 to EUR/JPY users.
**Fix:** Return empty string or a loading placeholder; let the template show an error state rather than a wrong currency.

### BUG-3: anchorPrice is always USD
**File:** `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts:63`
**Code:** `readonly anchorPrice = '$9.99';`
**Impact:** Non-USD users see a USD anchor crossed out next to a localized live price -- currency mismatch in both visual display and screen reader output.
**Fix (short-term):** Document the USD-anchor constraint as an accepted gap for the launch window. **Fix (long-term):** Derive the anchor from `priceMicros * 2` and format with `Intl.NumberFormat` using the `currency` field from the store.

### BUG-4: selectedCtaLabel getter hardcodes USD fallback
**File:** `frontend/src/app/shared/upgrade-modal/upgrade-modal.ts:68`
**Code:** `const price = this.lifetimeProduct()?.price ?? '$4.99';`
**Impact:** CTA button reads `Claim Launch Offer -- $4.99` for EUR users when product load fails.
**Fix:** Same as BUG-2 -- use empty/placeholder string, not a USD literal.

### BUG-5: Template hardcodes USD fallback independently
**File:** `frontend/src/app/shared/upgrade-modal/upgrade-modal.html:90`
**Code:** `{{ lifetimeProduct()?.price ?? '$4.99' }}`
**Impact:** A third independent fallback duplicating BUG-2 in the template layer. If `selectedPrice` is fixed but this line is not, the rendered price still shows the wrong currency.
**Fix:** Replace with `{{ selectedPrice }}` to use the single source of truth from the component getter.

### SUSPICIOUS-1: Hardcoded priceMicros fallback
**File:** `frontend/src/app/core/iap.service.ts:328`
**Code:** `priceMicros: pricing?.priceMicros || 4990000`
**Impact:** If pricing metadata is unavailable, analytics assumes USD Tier 5. Acceptable risk currently; will corrupt analytics segmentation if the launch price changes.

### SUSPICIOUS-2: Hardcoded currency fallback
**File:** `frontend/src/app/core/iap.service.ts:329`
**Code:** `currency: pricing?.currency || 'USD'`
**Impact:** Non-USD purchase failures are misattributed to USD in analytics.

---

## 9. Recommended Fixes (Priority Order)

1. **(HIGH) Consolidate to a single price source** -- Remove the `?? '$4.99'` fallback from `upgrade-modal.html:90`. Use `{{ selectedPrice }}` and fix the `selectedPrice` getter to return `null` / empty string on failure, not a USD literal.

2. **(HIGH) Fix IapService fallback** -- Replace `pricing?.price || '$4.99'` with `pricing?.price ?? null` and propagate `null` upward. Let the modal detect null and show a generic loading/error state.

3. **(MEDIUM) Anchor price localization** -- During the launch window, document the USD-anchor constraint clearly in the codebase (already partially done in comments). After the window closes and price is raised to $9.99, remove `anchorPrice` and `launchOfferActive` entirely.

4. **(MEDIUM) Computed discount** -- Derive `launchBadgeLabel` and the aria-label discount phrase from `Math.round((1 - livePriceMicros / anchorPriceMicros) * 100)` so price tier changes update all references atomically.

5. **(LOW) Loading state accessibility** -- Add `aria-live="polite"` to the price block container so VoiceOver / TalkBack announces when the real price replaces the skeleton.

6. **(LOW) Fix SUSPICIOUS fallbacks** -- Replace `|| 4990000` and `|| 'USD'` with `?? 0` and `?? null` (or remove entirely) to avoid analytics drift on metadata load failures.
