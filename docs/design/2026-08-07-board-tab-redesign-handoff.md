# BOARD Tab (Leaderboard) — Design Handoff

> Brief for claude-design. Goal: redesign the UI of the **Board** tab (route `/leaderboard`).
> This doc describes what exists today, the data available, the design system to build on,
> and the constraints the new design must respect. Written 2026-08-07.
>
> ⚠️ **Superseded in part (2026-08-10):** the design session's final contract
> (`Board Tab.dc.html` in the "Shop redesign brief" claude-design project) replaced
> §3/§4/§7.3 — six boards under Solo / Logo Quiz / Duel category tabs (solo split into
> weekly-Score Normal + all-time-ELO Hardcore, trivia Duel board reinstated as win %),
> champion card instead of a podium, sticky me-bar, Pyramid tab instead of the legend
> modal. Implemented on `feat/board-tab-redesign`. §5 (tiers), §6 (tokens) and the
> remaining §7 constraints still hold.

---

## 1. Product context

- **Stepover** — competitive football trivia + logo-quiz app. Angular 20 + Capacitor (native iOS/Android) and web. Mobile-first, **dark theme only**.
- Design language: **"The Floodlit Arena"** (see `DESIGN.md`) — midnight-kickoff energy. Organic brutalism (bold type, raw dark surfaces) + glassmorphism depth. Premium broadcast production, not a casual quiz app. Neon accent glow on primary actions.
- Audience: obsessive football fans 18–35, competitive.
- Brand naming: display text is always **"Stepover"** (never "stepovr" — that spelling is reserved for SKUs/identifiers).
- ⚠️ Reality check that should shape the design: the app is **pre-launch (~23 profiles)**. Leaderboards will routinely have **fewer than 10 entries**. Sparse and empty states are not edge cases — they are the launch experience. The design must look intentional with 3–5 players, not like a broken top-100.

## 2. Where the screen lives

- Bottom-nav tab labeled **"Board"** (translation key `navLeaderboard`), route `/leaderboard`, component `frontend/src/app/features/leaderboard/`.
- The fixed **top nav bar overlays this page** (page reserves `--top-nav-reserve` + 1rem top padding). Bottom nav is always present. Content column is capped at `--app-max-width`, centered.
- Baseline viewport for mockups: **390 × 844** (iPhone-class), with safe-area insets top and bottom.

## 3. Current screen anatomy (top → bottom)

1. **Header** — page title (`lbTitle`) + a circular **info button** that opens the tier legend dialog.
2. **"Your Rankings" strip** (logged-in + ranked users only) — horizontal snap-scroll cards, one per mode the user is ranked in (Solo / Logo / Logo Duel). Each card: mode icon, mode name, `#rank`, score + label. Cards link to the user's profile.
3. **Mode tab strip** (`<so-tab-strip>`, shared component) — 3 tabs:
   - **Solo** (accent `#10b981`) — trivia ELO
   - **Logo** (accent `#a855f7`) — logo-quiz ELO
   - **Logo Duel** (accent `#a855f7`) — head-to-head logo duels, ranked by **wins** (no ELO)
4. **Per-tab leaderboard section** (`lb-section`, shared across all 3 tabs):
   - **Podium** — top 3 as gold/silver/bronze pedestals with avatar (initial letter), name, score, crown on #1, staggered entrance animations. Only rendered when **≥ 3 rows** exist; with fewer, everyone renders in the flat list.
   - **List** — ranks 4–10 as rows (`<so-leaderboard-row>`): rank number, avatar (36px, tier-colored ring), username, tier icon+label + meta line, right-aligned score (Space Grotesk) + small uppercase label ("ELO" / "Wins"). The logged-in user's row gets a blue highlight + "(YOU)" badge. Every row links to `/profile/:id`.
   - **"Your Rank" separator + me-row** — if the user is ranked but outside the visible top 10, a divider labeled `lbYourRank` and their row is appended below.
   - **Empty state** — Material Symbols icon + one-liner (per-mode copy: `lbNoPlayers`, `lbNoLogoQuiz`, hardcoded logo-duel string).
5. **Tier legend dialog — "The Pyramid"** — native `<dialog>` (top-layer) modal: 🏆 header, "Sunday League to GOAT. Climb.", the 7 tiers listed top→bottom with icon/name/range and a **"YOU" marker** on the user's current tier (auto-scrolled into view), an ELO explainer ("Beat a 2000: +18 · Lose to a 900: −22"), a footer status line ("1240 ELO · 60 from Pro" or, logged out, "Everyone starts as a Substitute (1000 ELO)"), and a "Climb" CTA. **Auto-opens on first ever visit** (localStorage `leaderboard_legend_seen`).

Other current behaviors: pull-to-refresh does a **silent** background reload (no skeleton flash); load failure swaps the page for a shared error state with retry (`lbLoadFailed`).

## 4. Data contract (what the design can and cannot show)

One request hydrates everything: `GET /api/leaderboard` returns **top 10 per mode**; `GET /api/leaderboard/me` returns the logged-in user's entry + rank per mode. **No pagination, no search, no filters** exist today — a design that needs "top 100" or time-window toggles (weekly/all-time) requires new backend work and should be flagged as such, not assumed.

Normalized row shape available to every list (`leaderboard-row.ts`):

| Field | Notes |
|---|---|
| `rank` | 1-based |
| `username` | consent-gated (see §7) |
| `score` + `scoreLabel` | ELO for Solo/Logo; **Wins** for Logo Duel |
| `meta` | Solo: "132 questions · 78% accuracy" · Logo: "24 games played" · Logo Duel: "5W · 2L · 71% win rate" |
| `tier` | 7-tier id for ring/accent color — **undefined for Logo Duel** (no ELO → no tier visuals) |
| `isMe` | current-user highlight |

There are **no avatar images** — avatars are initial-letter circles with tier-colored rings (`<so-avatar>`).

## 5. Tier system (canonical — source of truth is `frontend/src/app/core/elo-tier.ts`)

| Tier | Range | Color | Icon |
|---|---|---|---|
| GOAT | 2400+ | `#e8ff7a` | 🐐 |
| Ballon d'Or | 2000–2399 | `#eab308` | 🥇 |
| Starting XI | 1650–1999 | `#2563eb` | 🎽 |
| Pro | 1300–1649 | `#10b981` | ⚽ |
| Substitute | 1000–1299 | `#94a3b8` | 🪑 |
| Academy | 750–999 | `#b45309` | 🎒 |
| Sunday League | 500–749 | `#6b7280` | 🥾 |

Everyone starts at 1000 (Substitute). ⚠️ **Do not use** the tier ladders in `DESIGN.md`/`PRODUCT.md` or the `--tier-legend/--tier-elite/--tier-challenger/...` tokens in `tokens.css` — those are a **stale, older ladder**. The 7-tier table above is canonical.

## 6. Design system to build on (`frontend/src/styles/tokens.css`)

- **Surfaces** (darkest→lightest): `--color-bg #131313`, `--color-surface-lowest #0e0e0e` → `--color-surface-bright #3a3939`. Foreground `#e5e2e1`, muted-foreground `#a8b3c4`.
- **Accent**: `--color-accent #007AFF` (+ light/dim/bg/glow variants). Win `#22C55E`, loss/destructive `#ef4444`, draw/warning ambers. Pro-gold `#e6a800`.
- **Glass**: `--glass-bg-subtle` / `--glass-bg-default` / `--glass-border` are in active use on this screen (buttons, cards).
- **Typography roles** (use the `.type-*` utility classes, not raw font-family):
  - `--font-display` Alfa Slab One — hero/brand moments only
  - `--font-headline` currently Lexend, **about to flip to Space Grotesk** (one-line change pending QA) — design headlines assuming **Space Grotesk**
  - `--font-numeric` Space Grotesk — scores, ELO, ranks, counters (already used for row scores)
  - `--font-label` Lexend — small uppercase labels, badges, eyebrows (stays Lexend after the flip)
  - `--font-body` Inter
  - Scale: `type-headline-md` 28px (current page title), `type-title-lg` 22px, `type-body-md` 14px, `type-label-sm` 11px, etc.
- **Radii/spacing/motion**: radius 4/8/12/24/full; 4px-grid spacing; snappy durations (100–250ms) with `--ease-out-quart/-spring/-expo` and an iOS sheet curve. Existing page uses staggered entrance animations (`page-stagger`, podium stagger, legend cascade).
- **Icons**: both legacy **Material Icons** and **Material Symbols Outlined** are loaded. Caveat: some glyphs (e.g. `swords`) exist **only** in Symbols — the design should ideally converge on one set (Symbols) rather than mixing.

## 7. Hard constraints (must survive the redesign)

1. **Top-10 + me** is the data ceiling per mode (unless backend scope is explicitly added).
2. **Privacy/App Review**: only users who granted leaderboard consent appear (backend filters on `profiles.leaderboard_consent_at`). Never design flows that imply everyone is listed.
3. **Logo Duel has no ELO and no tier** — it ranks by wins. Standard (trivia) duel deliberately has **no leaderboard** (only stores W-L). The **hardcore logo quiz** leaderboard is intentionally hidden (mode went unranked/casual) — don't resurface either without a product decision. Blitz is legacy/removed.
4. **Gestures**: the app has swipe-navigation between bottom-nav tabs (View Transitions). Horizontal scroll regions inside the page (like the current Your-Rankings strip) fight that gesture — a design that avoids load-bearing horizontal scroll is preferred.
5. **Overlays** must work as native `<dialog>` top-layer elements (the shell's view-transition stacking context traps ordinary absolutely-positioned overlays under the navs).
6. All copy goes through `LanguageService` translation keys — no baked-in-image text, and strings should be translation-friendly.
7. Rows/cards keep linking to `/profile/:id`. Pull-to-refresh stays.
8. Dark theme only; must respect iOS/Android safe areas; touch targets ≥ 44px.

## 8. Known pain points (observations — motivation for the refactor)

- **First-load has no skeleton**: while loading, the page is just the header — content pops in. A designed loading state is missing.
- **Redundancy**: the "Your Rankings" strip, the highlighted me-row in the list, and the me-row-below-separator all restate the user's rank; the hierarchy between them is muddy.
- **Mixed icon sets** (Material Icons + Symbols) and mixed visual vocab between podium, strip cards, and rows.
- **The legend auto-opening as a modal** on first visit is intrusive; the tier ladder ("The Pyramid") is strong content that could earn a more integrated home.
- **Sparse-data awkwardness**: with < 3 players the podium disappears entirely; with 4 players the "top-3 + list" split looks unbalanced. See §1 — this is the common case at launch.
- The commented-out refresh button in the header is dead weight; PTR covers refresh.

## 9. What we'd like back from claude-design

Screens (390×844, dark, using §6 tokens/type):
1. Board tab **default state** — Solo tab active, ranked logged-in user inside top 10.
2. Solo tab with the user **outside** the visible list (me-row treatment).
3. **Logo Duel** tab (wins-based, tierless rows) — show how it differs from ELO modes.
4. **Sparse state** (3–5 players) and **empty state** per §1.
5. **Logged-out** state (still shows the board; no personal rank anywhere; a sign-in nudge is welcome).
6. **Loading skeleton**.
7. **Tier ladder ("The Pyramid")** — redesigned presentation (modal or integrated), including the "YOU" marker and next-tier progress.
8. Error state (can inherit the shared error component's look, but a board-specific treatment is welcome).

Please deliver: component-level annotations (spacing, type roles, token references), motion notes (entrance/tab-switch), and any new tokens needed. Flag anything that needs backend/data work (§4) explicitly.

## 10. Implementation file map (for reference)

```
frontend/src/app/features/leaderboard/
  leaderboard.ts / .html / .css     — page: header, ranks strip, tabs, legend dialog
  leaderboard-row.ts                — normalized row shapes per mode
  lb-section/                       — podium + list + me-row + empty state (shared by all tabs)
frontend/src/app/shared/ui/
  so-leaderboard-row/               — single list row (also used elsewhere)
  so-tab-strip/                     — mode tab strip (SoTab: id/label/color)
frontend/src/app/core/
  elo-tier.ts                       — canonical tier table (colors/icons/thresholds)
  leaderboard-api.service.ts        — API contract (top-10 + /me)
frontend/src/styles/tokens.css      — design tokens (single source of truth)
DESIGN.md                           — "Floodlit Arena" design language (tier ladder in it is STALE)
```
