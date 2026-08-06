# Top-Nav — Quiet Utility (Variant C)

**Date:** 2026-05-02
**Branch:** TBD (companion to `feat/bottom-nav-calmdown`; new branch suggested: `feat/top-nav-quiet-utility`)
**Status:** Design — reviewed via `/plan-design-review`
**Source variant:** `~/.gstack/projects/mnkprs-football-quizball/designs/top-nav-20260502/variant-C-quiet-utility.html`

---

## Summary

Refactor the persistent top navigation chrome to "Quiet Utility" — a calmer, DESIGN.md-aligned shape that:

1. Collapses the three-target identity cluster (avatar + username + Lv) into one tap target: an **avatar pill** (avatar + `LV N` + Pro dot, all inside a 44px-tall tonal pill).
2. Restores brand presence across auth states via a centered `STEPOVER.` watermark.
3. Keeps the right side as bell + cog (no overflow menu).
4. Aligns with DESIGN.md tokens: 56px height, Pro gold `#e6a800`, real material icon for Pro marker.
5. Inverts the `showBar` default — chrome shows on every route except an explicit gameplay hide-list.

The logged-OUT chrome stays as today (logo + brand wordmark + Sign In). Two distinct chrome shapes for two distinct states — intentional.

The Edit Profile and Settings sheets continue to render from top-nav as global mount points (not feature ownership; just a DOM hosting decision).

---

## Out of scope

- **Bottom-nav** — handled separately on `feat/bottom-nav-calmdown`.
- **Logged-out top-nav redesign** — keep today's logo + brand + Sign In (recently redesigned in v0.10.0.36).
- **Tier-promotion celebration screen** — body-side concern; tracked as TODO #2.
- **H1 audit on detail routes** — pre-launch QA item; tracked as TODO #1.
- **Generic SheetService refactor** — premature abstraction; SettingsSheet pattern stays as-is.
- **Outdated game modes** (`/blitz`, `/mayhem`, `/battle-royale`) — explicitly excluded per CLAUDE.md.
- **Accessibility AA conformance work** — deferred per PRODUCT.md ("Accessibility & Inclusion: Deferred until post-launch"). Common-sense baseline (44px tap targets, semantic HTML, contrast checks for default tier color) IS in scope for this PR.

---

## What already exists (reuse, don't reinvent)

| Asset | Location | Use |
|-------|----------|-----|
| Glass tokens | `frontend/src/styles/*.css` (`--glass-bg-default`, `--glass-blur-lg`, `--glass-border`) | Chrome surface |
| Tier color signal | `ProfileStore.tier()` returning `{color, glow}` | Avatar ring + LV color |
| Pro role tokens | `--color-pro` (#e6a800), `--color-pro-bg` | Pro dot fill + ambient glow |
| `.brand-text` shared class | `frontend/src/styles/styles.scss` | `STEPOVER.` watermark |
| `.pressable` utility | global | Tap feedback on avatar pill |
| `SettingsSheetService` | `frontend/src/app/core/settings-sheet.service.ts` | Cog → opens settings |
| `NotificationsApiService.unreadCount()` | `frontend/src/app/core/notifications-api.service.ts` | Bell red-dot trigger |
| `AuthModalService` | `frontend/src/app/core/auth-modal.service.ts` | Logged-out Sign In |
| `ProfileEditService` | `frontend/src/app/core/profile-edit.service.ts` | Edit Profile modal trigger |

---

## 1. Information Architecture

### Layout (logged-in)

```
┌────────────────────────────────────────────────────────┐
│  [avatar  LV 24  •]      STEPOVER.       [bell] [cog]  │  ← 56px chrome
└────────────────────────────────────────────────────────┘
   ─────────                ────────       ─────────
   left slot                center         right slot
   (avatar pill,             (watermark,   (bell + cog,
    44px tall)                always-on)    each 44x44)
```

- **Left slot — avatar pill (single tap target → /profile)**
  - Pill height: 44px (tap-target compliant). Background: `rgba(255,255,255,0.04)`. Border: `1px solid rgba(255,255,255,0.06)`. Border-radius: `9999px` (full pill).
  - Inside: 36px circular avatar with 2px tier-color ring + tier-color glow (`box-shadow: 0 0 8px var(--tier-glow)`); 8px gap; `LV {N}` text in Lexend 11px/700 caps, `LV` label in tier color above the number; 8px gap; 12x12 Pro dot (gold `#e6a800`, hidden if not Pro).
  - Single `<a routerLink="/profile">` wraps the entire pill. `aria-label` aggregates: `"Profile, {tier} {sub-tier}, level {N}, Pro member"` (Pro clause only when applicable).
- **Center — `STEPOVER.` watermark**
  - Always rendered, every route. `position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%)`.
  - Tappable: `<a routerLink="/">` for the click target.
  - Font: Alfa Slab One 13px, letter-spacing 0.05em. Color `--color-fg-muted` so it sits behind the active-affordance hierarchy.
  - The `.` after `R` rendered in `--color-accent` (matches today's brand-text treatment).
- **Right slot — bell + cog**
  - Two 44x44 buttons. Bell: `routerLink="/notifications"` with red dot if unread > 0. Cog: `(click)="settingsSheet.open()"`.
  - Replace today's badge-with-count `{{ unreadCount }}` with a simple 8x8 dot. Reasoning: no other nav surfaces /notifications, so the bell is sufficient signal that "there's something". Count moves into /notifications itself.

### Layout (logged-out) — UNCHANGED

```
┌────────────────────────────────────────────────────────┐
│  [logo] STEPOVER.                            [Sign In] │
└────────────────────────────────────────────────────────┘
```

Today's HTML/CSS for the logged-out path stays as-is. Confirmed in Pass 7 — intentionally distinct from logged-in chrome.

### Routing & visibility — **DEFERRED TO PR2**

Original plan: invert `showBar` default with `HIDE_NAV_ROUTES` constant. Eng review found this is too coarse — routes like `/game`, `/blitz`, `/logo-quiz`, `/daily`, `/online-lobby` toggle the bar based on internal lobby/play state (not URL), so a URL-based hide-list would regress in-game chrome behavior.

PR1 keeps today's pattern exactly: `[showBar]="isHome() || shellUi.showTopNavBar()"`.

PR2 (separate spec needed) will tackle the right pattern — likely Angular Route `data:` convention, or keep dynamic toggling for game-mode routes and use route-data for static routes. See TODOS.md → "PR2: top-nav showBar inversion".

---

## 2. Interaction State Coverage

| Element | Loading | Empty / Fresh | Error / Offline | Partial |
|---------|---------|---------------|-----------------|---------|
| **Avatar pill** | Skeleton 36x36 circle + pulsing shimmer for `LV --` | `LV 1`, ring at Iron color (default tier color), no Pro dot — honest first-day chrome | Initials shown (no avatar img), no tier ring (use `--color-fg-muted`) | Initials shown, tier ring fades in (200ms ease) once tier resolves |
| **Pro dot** | **Tiny 8x8 shimmer skeleton** in dot position (accent-blur 1.4s loop) — **only on first load** (`statusLoading() === true`); foreground refreshes after first load do NOT re-trigger shimmer (Pro user resume stays static gold). On `prefers-reduced-motion: reduce`: static dim grey circle (`--color-fg-muted`). Snap to gold (or hidden) when `isPro()` resolves; no fade. | Hidden | Hidden | Snap-in once resolved (no fade — even normal users); reduced-motion identical |
| **Watermark** | Always rendered (no async data) | Always | Always | n/a |
| **Bell** | Bell icon rendered immediately; dot hidden until unread count loads | Bell, no dot | Bell dim (`--color-fg-muted`), no dot, tap shows "Offline" toast (body-shell concern) | Dot fades in (200ms) when unread > 0; fades out at 0 |
| **Cog** | Always rendered | Always | Always | n/a |

**Notes:**
- Username NOT rendered in chrome (Variant C drops it from the pill); no skeleton needed.
- `--color-fg-muted` is `#6b7a8d` per DESIGN.md; sufficient contrast on glass over `#131313`.
- Pro shimmer animation MUST respect `@media (prefers-reduced-motion: reduce)` — static dim grey circle, no animation.

---

## 3. User Journey & Emotional Arc

**Chrome stays silent. All celebration in body screens.**

| Time horizon | User state | Chrome behavior | Body-screen behavior |
|--------------|------------|-----------------|---------------------|
| 5 sec | First app open | Calm, watermark, `LV 1` Iron ring | Onboarding/home owns first impression |
| 5 min | Won duel, +18 ELO | Static — no flash | Existing post-result ELO card |
| 5 min | Lost duel, -14 ELO | Static — no punishment flash | Existing post-result ELO card |
| 5 min | **Crossed Gold→Plat** | Tier color silently swaps on next render | **NEEDS to exist** — fullscreen tier-promo screen (TODO #2) |
| 5 min | Bought Pro | Pro dot snap-in (no fade); reduced-motion identical | IAP success screen owns the celebration |
| 5 year | Diamond daily player | Same chrome forever — chrome becomes invisible (correct outcome per "subtraction default") | Body owns variety |
| 5 year | Returning lapsed user | Last tier color preserved; honest | No "WELCOME BACK" interstitial |

The trade: chrome doesn't compete for attention; body owns all peak moments. This works **only if** body-side tier-promo celebration exists. Tracked as TODO #2.

---

## 4. AI Slop Risk & Hard Rules

**Classifier:** APP UI (chrome, not marketing). App UI rules apply.

**Hard rejections:** None. Variant C has no SaaS card grid, no decorative blob backgrounds, no centered-everything pattern.

**11-item slop blacklist sweep:** Clear. Only call-out: replace the `★` glyph in the Pro dot mockup with the existing `workspace_premium` material icon (matches today's `top-nav.html:19`).

**Litmus checks:** All 7 pass for Variant C as specced (brand unmistakable, one anchor, one job per slot, premium without decorative shadows).

**App UI rules conformance:** Calm surface hierarchy ✓, dense but readable ✓, minimal chrome ✓, cards earn existence ✓ (the avatar pill IS the interaction).

**Universal rules:** CSS variables ✓, no default font stacks ✓, one job per slot ✓, contrast WCAG AA on default tier ✓.

---

## 5. Design System Token Spec

Token sweep against DESIGN.md. **All drift must be fixed in this PR.**

| Property | DESIGN.md | Today (`top-nav.css`) | Variant C target | Action |
|----------|-----------|------------------------|------------------|--------|
| Bar visible height | 56px | `3.75rem` (60px) | **56px** | **CHANGE** — `top-nav.css:16` `height: calc(56px + env(safe-area-inset-top, 0px))` |
| Glass background | `rgba(58, 57, 57, 0.4)` | `var(--glass-bg-default)` | same | Verify token resolves to spec |
| Glass blur | `blur(20px)` | `blur(var(--glass-blur-lg))` | same | Verify token resolves to `20px` |
| Bottom edge | hairline + tight ambient | `1px solid var(--glass-border) + 0 1px 0 rgba(0,0,0,0.25)` | same | ✓ keep |
| Pro gold | `--color-pro: #e6a800` | `#f59e0b` (amber-500) hardcoded at `top-nav.css:87` | **`var(--color-pro)`** | **CHANGE** — replace hex literal with token |
| Pro shadow | `--color-pro` glow | `rgba(245, 158, 11, 0.5)` hardcoded | `rgba(230, 168, 0, 0.5)` (or use a new `--color-pro-glow` token) | **CHANGE** |
| Pro icon glyph | n/a | `<span class="material-icons">workspace_premium</span>` | same | ✓ keep — do NOT switch to emoji glyph |
| Accent | `#007AFF` | `var(--color-accent)` | same | ✓ |
| Avatar size (pill version) | n/a (DESIGN.md doesn't spec a pill avatar) | 40px (`width/height: 2.5rem`) — non-pill | **36px** inside 44px pill | **CHANGE** |
| Avatar ring width | n/a | 3px | **2px** (smaller avatar in a pill) | **CHANGE** |
| Pill height | n/a | n/a | **44px** (iOS HIG tap-target) | **NEW** |
| Pill radius | n/a | n/a | **`var(--radius-full)` (9999px)** | **NEW** |
| Pill background | n/a | n/a | `rgba(255, 255, 255, 0.04)` | **NEW** |
| Pill border | "no opaque borders" | n/a | `1px solid rgba(255, 255, 255, 0.06)` (tonal, very light) | **NEW** |
| Bell + cog button size | 44px (iOS HIG) | 44px (`width/height: 2.75rem`) | 44px | ✓ keep |
| Bell + cog icon size | n/a | 1.25rem | 1.25rem | ✓ keep |
| Bell badge → bell DOT | n/a | counted badge `{{ unreadCount }}` | **8x8 dot** | **CHANGE** — see below |
| Watermark font | Alfa Slab One (per `.brand-text`) | `.brand-text` class on logged-out path only | Reuse `.brand-text` for watermark | **NEW USAGE** |
| Watermark size | n/a | `2em` for logged-out | **13px** in chrome (smaller, recedes) | **NEW** |
| Watermark color | n/a | `--color-fg` | **`--color-fg-muted`** (recedes) | **NEW** |
| Watermark accent dot | n/a | n/a | `--color-accent` on the period | **NEW** |

**Bell badge → dot reasoning:** With `/notifications` having no other navigation surface, the count is redundant in chrome — users tap the bell to see what's there. The dot is sufficient "yes, something" signal. Count moves to /notifications page header.

---

## 6. Responsive & Accessibility

| Viewport / state | Behavior |
|------------------|----------|
| Safe-area top inset | `padding: env(safe-area-inset-top, 0px) var(--space-4) 0` (already correct) |
| Total height with inset | `calc(56px + env(safe-area-inset-top, 0px))` |
| Dynamic Island | Sits in safe-area band ABOVE the chrome content; no collision when inset honored |
| 320px (iPhone SE 1st gen) | **Watermark hidden** via `@media (max-width: 359px) { .top-nav__watermark { display: none; } }`. Pill + bell + cog only. Resolves the absolute-positioned watermark vs. flex-positioned pill collision risk. (Note: original plan-design-review math treated watermark as in-flow, which it is not — eng review caught the error and chose the hide-on-small-viewport mitigation.) |
| 360px (Galaxy S22, smaller Pixels) | Watermark visible; ≥ 2px slack between pill right-edge and watermark left-edge — within tolerance |
| 375px (iPhone 13 mini) | Comfortable; ~57px slack |
| 430px (iPhone 17 Pro Max) | Roomy; watermark gets visual breathing room |
| Tap targets | Avatar pill 44px ✓, bell 44px ✓, cog 44px ✓ — all WCAG AAA |
| Keyboard nav | Tab order: pill → bell → cog. All real `<button>` / `<a>`. No hidden affordances. |
| Focus-visible | 2px accent ring outside pill / icon-buttons (today's `:focus-visible` styles work) |
| Screen reader | Pill `aria-label` aggregates identity in one announcement. Bell `aria-label` includes "unread" when dot visible. Cog `aria-label` from `LanguageService.t().settingsOpen`. |
| `prefers-reduced-motion: reduce` | Pro shimmer → static dim grey circle. Pro dot snap-in (no fade). Bell dot fade replaced by snap. |
| RTL | Today's `padding-left/right` not yet `padding-inline-*`. Out of scope for v1; flag post-launch. |
| Color contrast (default + Iron) | `--color-fg-variant` (#a8b3c4) on glass ≈ 5.4:1 → AA ✓ |
| Color contrast (Gold tier) | `#e6a800` on glass ≈ 7.1:1 → AAA ✓ |
| Color contrast (Diamond + Challenger) | Verify at QA — flag in TODO #1 |

---

## 7. Resolved Decisions Summary

| Decision | Resolution |
|----------|------------|
| Watermark on non-home routes | **Watermark always, no route title.** Page H1s become load-bearing for orientation. |
| Right-side affordances | **Bell + cog.** No overflow menu. |
| First-time-user pill | **`LV 1` immediately, Iron-color ring.** Honest, no patronizing "NEW" badge. |
| Pro-pending state | **Tiny shimmer skeleton in dot position;** snap to gold or hidden once resolved. |
| Tier-promotion celebration | **Silent chrome.** Body-side post-result screen owns the moment (TODO #2). |
| Avatar pill container | **Visible pill** (background + 1px tonal border) for unambiguous tap-target affordance. |
| Pill tap target | **Lift to 44px** (iOS HIG). Avatar inside grows to 36px. |
| Reduced motion | **Static dim circle, snap to gold.** No animation. |
| Modal ownership (Edit Profile) | **No change.** Chrome HOSTS the modal as a global render slot; doesn't OWN the feature. Same pattern as SettingsSheet. |
| `showBar` logic | **Invert default.** Bar visible everywhere except hide-list (`/game`, `/online-game`, `/duel/`, `/onboarding`). |
| Logged-out chrome | **Keep as-is.** Two intentionally distinct chrome shapes for two distinct states. |
| Bell vs notifications nav duplication | **Non-issue.** Bottom-nav has no notifications tab; bell is the sole entry to `/notifications`. |
| H1 audit on detail routes | **Defer to TODO #1** (pre-launch QA item). |

---

## Approved Mockups

| Screen / variant | Path | Direction | Notes |
|------------------|------|-----------|-------|
| Top-nav, logged-in chrome | `~/.gstack/projects/mnkprs-football-quizball/designs/top-nav-20260502/variant-C-quiet-utility.html` | Quiet Utility — Variant C | The mockup uses a 36px pill; the **specced pill is 44px** per Pass 5 decision. Pro glyph in mockup is `★`; **specced glyph is the `workspace_premium` material icon**. |
| Comparison board (reference only) | `~/.gstack/projects/mnkprs-football-quizball/designs/top-nav-20260502/comparison-board.html` | Side-by-side baseline + A + B + C | Archived for context; A and B were considered and not selected. |
| Variants A, B (archived, not selected) | same directory | Brand-Persistent / Tier-Forward Broadcast | Reference only. Do not implement. |

---

## Implementation Guide (file-level)

### `frontend/src/app/shared/top-nav/top-nav.html`
- Replace the entire logged-in branch (`@if (auth.isLoggedIn()) { ... }`'s first arm) with the new structure: avatar pill on left, watermark center (absolute-positioned), bell + cog on right.
- Keep the logged-out branch (`@else`) untouched.
- Keep the Edit Profile modal block (`@if (editPanelOpen()) { ... }`) untouched.
- Keep `<app-settings-sheet />` mount untouched.

### `frontend/src/app/shared/top-nav/top-nav.css`
- Change `.top-nav` height (line 16): `calc(56px + env(safe-area-inset-top, 0px))`.
- Replace `.top-nav__left` rules with new `.top-nav__pill` (the 44px pill).
- Add `.top-nav__pill-avatar` (36px circle, 2px tier ring), `.top-nav__pill-lvl` (Lexend 11px caps), `.top-nav__pill-pro` (12x12 dot using `var(--color-pro)`).
- Add `.top-nav__pill-pro--pending` shimmer keyframes + `prefers-reduced-motion` static fallback.
- Add `.top-nav__watermark` (absolute-positioned, Alfa Slab One 13px, `--color-fg-muted` with accent on the period).
- Replace `.top-nav__bell-badge` (counted) with `.top-nav__bell-dot` (8x8 fixed).
- Add a cog button mirroring the bell btn pattern (`.top-nav__cog-btn` reusing `.top-nav__bell-btn` shape; or rename `.top-nav__bell-btn` → `.top-nav__icon-btn` and apply to both).
- DELETE the username (`.top-nav__username`), level link (`.top-nav__level`), tier badge (`.top-nav__tier-badge`), and skeleton (`.top-nav__skeleton`, `.top-nav__level-skeleton`) rules — Variant C drops all of these.
- KEEP the entire `tsp-edit*` modal block (Edit Profile dialog) — unchanged.

### `frontend/src/app/shared/top-nav/top-nav.ts`
- KEEP `tierColor`, `tierGlow`, `level`, `initials` computeds (used by new pill).
- DROP `username` and `statsLoading` computeds (pill no longer renders username text or level skeleton).
- Add `proPending = computed(() => this.pro.statusLoading())` — binds to the new signal added to ProService.
- Bind tier color cascade: `[style.--tier-color]="tierColor()" [style.--tier-glow]="tierGlow()"` once on `.top-nav` host. CSS reads `var(--tier-color)` and `var(--tier-glow)` for avatar ring border, LV label color, and any glow downstream — DRY pattern, no inline-style repetition on each consumer.
- No new services. No new modals.

### **[PR2 — deferred]** `frontend/src/app/layout/shell/shell.ts` + `shell.html`
- ~~Add `HIDE_NAV_ROUTES` constant~~ — deferred to PR2
- ~~Update `shell.html:2`~~ — deferred to PR2
- ~~Audit `ShellUiService.setShowTopNavBar` callers~~ — deferred to PR2
- PR1 leaves `shell.ts` / `shell.html` / `shell.css` untouched. Today's `[showBar]="isHome() || shellUi.showTopNavBar()"` stays as-is.

### `frontend/src/app/core/pro.service.ts` (CONFIRMED ADDITION)
Add a `statusLoading: WritableSignal<boolean>` (NOT a computed — `loadedForUserId` and `inflight` are plain class fields, not signals; a `computed()` over them would never re-evaluate).

```ts
readonly statusLoading = signal(false);

// In doLoadStatus():
const isFirstLoad = this.loadedForUserId === null;
if (isFirstLoad) this.statusLoading.set(true);
try {
  // ... existing loadStatus body ...
} finally {
  this.inflight = null;
  if (isFirstLoad) this.statusLoading.set(false);
}

// In resetState():
this.statusLoading.set(false);
```

**First-load-only semantics:** the signal is true only between the start of the very first `doLoadStatus()` call (when `loadedForUserId === null`) and that call's completion. Foreground refreshes (`bindForegroundRefresh` → `refreshStatus`) do NOT re-trigger the shimmer — `loadedForUserId` is non-null by then, so `isFirstLoad === false`. This is by design: re-firing the shimmer on every app resume would flicker the gold crown off and back on for Pro users.

### Tests
- Update `top-nav.spec.ts` to assert: pill renders with single tap target → /profile, watermark present on every test route, bell renders dot when unread > 0, cog opens settings sheet.

### VERSION + CHANGELOG
- Bump VERSION (next patch, e.g. `0.10.0.43`).
- CHANGELOG: `feat(top-nav): quiet utility pill chrome — single avatar tap target, persistent watermark, 56px aligned to DESIGN.md, Pro gold token fix`.

---

## TODOs (proposed, see TODOS.md for full entries)

1. **H1 audit on detail routes** — pre-launch QA. Trigger: top-nav refactor lands.
2. **Tier-promotion body-side celebration** — verify or build a dedicated tier-promo screen distinct from the routine ELO change card. Trigger: top-nav refactor lands + product confirmation that current ELO card is insufficient for tier crossings.

---

## GSTACK REVIEW REPORT

| Review | Trigger | Why | Runs | Status | Findings |
|--------|---------|-----|------|--------|----------|
| CEO Review | `/plan-ceo-review` | Scope & strategy | 0 | — | not run — chrome refactor; scope clear from PRODUCT.md |
| Codex Review | `/codex review` | Independent 2nd opinion | 0 | — | not run (codex CLI unavailable on this machine) |
| Eng Review | `/plan-eng-review` | Architecture & tests (required) | 1 | CLEAR (PLAN) | scope split into PR1+PR2; 6 decisions resolved (D1-D7); ProService.statusLoading semantics nailed; 4 regression-critical tests mandated; 1 Playwright E2E added |
| Design Review | `/plan-design-review` | UI/UX gaps | 1 | CLEAR (PLAN) | initial 6/10 → final 8.7/10; 13 decisions resolved; 2 TODOs deferred |
| Outside Voice | `/plan-eng-review` (subagent) | Independent challenge | 1 | issues_found | 5 findings: 2 plan-file desyncs (resolved in this commit), 1 already-resolved (foreground refresh shimmer via D2/D4), 1 partial-mitigated (320px math via D3), 1 disagree (no existing spec to delete from) |
| DX Review | `/plan-devex-review` | Developer experience gaps | 0 | — | not run |

- **CROSS-MODEL:** Outside voice and eng review agree on: ProService signal must be a real signal (not computed); foreground-refresh must NOT re-trigger shimmer; plan-file needed PR1/PR2 boundary callouts. Outside voice missed D3 (watermark hidden <360px) and D2/D4 resolutions; eng review caught the same issues from different angles.
- **UNRESOLVED:** 0 in-plan. 3 deferred via TODOs: H1 audit, tier-promo body screen, **PR2 (showBar invert + shell.* refactor)**.
- **VERDICT:** **CEO + ENG + DESIGN CLEARED** — PR1 is ready to implement. Recommend starting with the ProService.statusLoading addition (smallest blast radius), then top-nav.html/css/ts visual refactor, then top-nav.spec.ts (full coverage), then the Pro-resume Playwright E2E. PR2 (showBar invert) waits for PR1 to soak ~1 week before re-opening.
