# Home Page — Design Handoff

> Brief for claude-design. Goal: redesign the **Home** tab (route `/`) — the mode-picker hub.
> This doc describes what exists today, why it no longer works, the data available, the design
> system to build on, and the constraints the new design must respect. Written 2026-08-19.

---

## 1. Product context

- **Stepover** — competitive football trivia + logo-quiz app. Angular 20 + Capacitor (native iOS/Android) and web. Mobile-first, **dark theme only**.
- Design language: **"The Floodlit Arena"** (see `DESIGN.md`) — midnight-kickoff energy. Organic brutalism (bold type, raw dark surfaces) + glassmorphism depth. Premium broadcast production, not a casual quiz app. Neon accent glow on primary actions.
- Audience: obsessive football fans 18–35, competitive.
- Brand naming: display text is always **"Stepover"** (never "stepovr" — that spelling is reserved for SKUs/identifiers).
- Reality check: the app is **pre-launch (~23 profiles)**. The live online-player count is usually 0 or unknown; the design must not depend on big live numbers to look alive.

## 2. The problem (why we're redesigning)

The home page is a single fixed vertical stack, and its visual hierarchy no longer matches product priority:

1. **Visual weight ≠ importance.** The featured hero (Logo Quiz, ~220px card) is immediately followed by the 2-Player/multiplayer card, which rents almost the same pixel height (~200–220px rendered). It reads as a co-equal flagship — but it is, at its heart, local pass-and-play on one device plus an online entry point. It earns that weight purely from container height, not from a product decision.
2. **Limited-time quizzes are buried — and they're the growth surface.** Themed event quizzes ("Football Quizzes": World Cup 2026, UCL 2026, …) sit at the **bottom of the page, fully below the fold** (~960px from the top on an 844pt viewport that effectively shows ~760px after navs). We now have a cheap pipeline for producing these and **will ship new ones often** — events, competitions, clubs. They are time-sensitive AND monetization sinks (Stepover Points unlocks), yet every new one pushes the section further into the basement. The current layout structurally punishes exactly the content we want to ship weekly.
3. **Dead rows in prime estate.** 2 of the 4 "Pro Arena" rows are disabled "SOON" placeholders (Battle Royale, Blitz) occupying above-the-fold space.
4. **The stack doesn't scale.** Every future mode = one more full-width block on an ever-longer page. There's no shelf/rail/grid concept that lets a category grow without costing vertical space.

We're explicitly open to **horizontal-scrolling shelves/carousels** (see constraint §8.3 — allowed with an opt-out attribute), grids, a re-thought featured slot (e.g. rotating), a compact mode list, tabs/filter chips — whatever solves it. Rethink the whole page; nothing about the current section order is sacred.

## 3. Where the screen lives

- Bottom-nav tab **"Home"**, route `/`, component `frontend/src/app/features/home/`.
- Bottom nav (always visible): Home · Daily (`/today`) · **Shop (center button)** · Board (`/leaderboard`) · Profile. Note: the **Daily challenge has its own tab** — home does not need to sell it.
- The fixed **top nav overlays this page** (page reserves ~5.5rem top padding + safe-area). Content column capped at `--content-narrow-width`, centered; 768px/1024px breakpoints widen it (Pro Arena becomes a 2-col grid at ≥1024px).
- Page background: full-bleed stadium photo (`header-banner-bg.jpg`) with a slow 18s drift animation behind everything.
- Entrance: children stagger in (60ms steps, `anim-stagger-in`).
- Baseline viewport for mockups: **390 × 844** (iPhone-class), safe-area insets top and bottom.

## 4. Current screen anatomy (top → bottom)

1. **FEATURED hero** — `<so-mode-card>` 220px tall: full-bleed artwork, "FEATURED" chip, title "Logo Quiz", subtitle "Guess the club from its crest · Solo, Duel, or Royale". Tap → `/logo-quiz` (a lobby handles Solo/Duel/Royale sub-mode picking — home shows no sub-modes).
2. **Multiplayer card** — `<so-multiplayer-card>` (min-height 160px + content ≈ 200–220px): artwork, "Local Derby" chip, italic Space Grotesk title "2-Player Game" (or "Resume 2-Player" when a saved local game exists in localStorage), subtitle "2 players · 8 categories · 1 lifeline each", then a **split CTA footer**: primary **"Online"** (sub: live count "N online · ranked", fallback "Play ranked") → `/online-game`; secondary **"Local"** (sub "Same device") → `/game`.
3. **"Pro Arena" section** — `<so-section-header>` + 4 stacked `<so-mode-row>` (72px each, 10px gaps, gold "breathe" glow animation on the container):
   - **Duel** — ranked 1v1 trivia (`/duel`). Subtitle shows quota ("1v1 · 3 free today" / "Come back tomorrow" / "Unlimited" for Pro). Badge: W·L record when any.
   - **Solo Ranked** (`/solo`) — subtitle shows ELO + rank; badge "ELO 1240". (Post solo-split, the solo lobby offers Normal (weekly score) and Hardcore (ELO).)
   - **Battle Royale** — disabled, "SOON".
   - **Blitz** — disabled, "SOON".
4. **"Football Quizzes" section** — `<so-section-header label="Football Quizzes">` with a "See all" action (→ `/quizzes`, only when catalog > preview cap of 3) + **stacked `<so-mode-card>`s, 180px each**: currently World Cup 2026 and UCL 2026. Each: artwork, "LIMITED TIME" chip, title, subtitle, and — when locked — a dim + dark-glass lock chip "🔒 50" (Stepover Points). Tap when locked opens the Points unlock modal; when owned, routes to the quiz.

Fold math on 390×844: hero (220) + multiplayer (~215) + Pro Arena (4×72 + gaps + header ≈ 345) ≈ **780px of modes before the first event quiz**, under ~760px of usable viewport → the entire Football Quizzes section is below the fold, headline included.

## 5. The themed-quiz catalog (the thing that must scale)

Source: `frontend/src/app/features/quizzes/themed-quizzes.ts` — a static registry, shared by home (capped preview, currently first 3) and the `/quizzes` browse page (full list grouped by category).

Per entry the design can use: `title`, `subtitle`, `badge` (e.g. "LIMITED TIME"), `heroImage` (hand-made per quiz), `category` (`event` | `competition` | `club` — labels "Limited-time events" / "Competitions" / "Clubs"), locked state + `unlockCost` (Points, currently 50). Registry order = display order (most time-sensitive first).

Plan for the near future: **5–15 entries**, several concurrently "live" events, new ones shipping every few weeks (post-tournament events like Euro/UCL/league seasons, plus evergreen competition/club quizzes). Design for that population, and show what home looks like with 2 events AND with ~6+ catalog entries.

⚠️ What the data does **not** have today: an `endsAt`/countdown timestamp (badges are static strings), play counts, difficulty, progress/completion state, "NEW" flags. A design that wants a countdown ("Ends in 3d") or progress ring is welcome **but flag it as new config/backend scope**, like any other data need beyond the list above.

## 6. Full mode inventory (what home must expose)

| Mode | Route | Status / data available |
|---|---|---|
| Logo Quiz (Solo/Duel/Royale lobby) | `/logo-quiz` | Flagship. Own ELO + leaderboards. |
| Online ranked trivia | `/online-game` | Live count (usually 0/null pre-launch → "Play ranked" fallback). |
| Local 2-player (same device) | `/game` | Resume state via localStorage. Niche but beloved demo/party mode. |
| Duel (ranked 1v1 trivia) | `/duel` | Daily quota (free tier), W·L record, Pro = unlimited. |
| Solo Ranked (Normal + Hardcore) | `/solo` | ELO, rank #, weekly score ladder. |
| Battle Royale | `/battle-royale` | **Not shipped** — "SOON" placeholder. Keep-or-cut from home is a design/product call we're open to. |
| Blitz | — | **Not shipped** — same question. |
| Themed quizzes (per entry) | `/mundial2026`, `/ucl2026`, … | See §5. Points-locked until unlocked. |
| Daily challenge | `/today` | **Has its own bottom-nav tab** — home may cross-promote but doesn't have to house it. |

Logged-out variant: all personal badges (ELO, W·L, quota) disappear; hints become "Login required" copy. The page must still sell the game.

## 7. Design system to build on (`frontend/src/styles/tokens.css`)

- **Surfaces** (darkest→lightest): `--color-bg #131313`, `--color-surface-lowest #0e0e0e` → `--color-surface-bright #3a3939`. Foreground `#e5e2e1`, muted `#a8b3c4`.
- **Accent**: `--color-accent #007AFF` (+ light/dim/bg/glow variants). Win `#22C55E`, destructive `#ef4444`, warning ambers, Pro-gold `#e6a800` (the "Pro Arena" glow).
- **Glass**: `--glass-bg-subtle` / `--glass-bg-default` / `--glass-border` — used on chips/buttons/cards.
- **Typography roles** (use `.type-*` utilities, not raw font-family): `--font-display` Alfa Slab One (hero/brand only) · `--font-headline` Lexend, **about to flip to Space Grotesk** — design headlines assuming Space Grotesk · `--font-numeric` Space Grotesk (scores, counts) · `--font-label` Lexend (small uppercase labels/chips) · `--font-body` Inter. Scale: `type-hero-title` (current card titles), `type-headline-md` 28px, `type-body-md` 14px, `type-label-sm` 11px, etc.
- **Radii/spacing/motion**: radius 4/8/12/16/24/full; 4px grid; snappy 100–250ms with `--ease-out-quart/-spring/-expo`; existing page uses staggered entrances. `prefers-reduced-motion` variants required.
- **Icons**: Material Icons + Material Symbols both loaded; converge on **Symbols** where possible (some glyphs, e.g. `swords`, exist only there).
- **Existing home components** (evolve or replace — new DS components are welcome, that's how `<so-multiplayer-card>` was born): `so-mode-card` (image card, 180px default), `so-multiplayer-card` (split-CTA image card), `so-mode-row` (72px compact row: icon tile, title, sub, badge, chevron), `so-section-header` (label + optional "See all" action), `so-chip`, `so-button`.
- Per-quiz hero artwork exists and is hand-made (`/mundial2026.webp`, `/ucl2026.webp`, mode art like `/2-player-mode.png`) — the design can rely on strong imagery per card.

## 8. Hard constraints (must survive the redesign)

1. **Dark theme only**; iOS/Android safe areas; touch targets ≥ 44px; works 320px-wide up to desktop (≥768px may re-grid).
2. All copy through `LanguageService` translation keys — no text baked into images; strings translation-friendly.
3. **Horizontal scroll regions are allowed but not free**: the app has swipe-navigation between bottom-nav tabs. A carousel/shelf must carry `data-no-swipe` (existing opt-out), which **disables tab-swiping inside its bounds** — acceptable for a contained shelf, but the page must not become one giant horizontal region. Vertical scrolling remains the page's primary axis.
4. **Locked themed quizzes**: keep the affordance — visible cost in Points, artwork stays visible (dim, not hidden), tap opens the unlock modal (never navigates). Pricing display must never invent reference prices.
5. Navigation targets stay as in §6 (handlers exist; component APIs may change freely). Every mode tap fires an analytics `select_content` event — nothing to design, just don't merge two modes into one ambiguous tap target.
6. The Logo Quiz entry stays a **single card into the lobby** — do not re-add sub-mode rows on home (that redundancy was removed deliberately).
7. Overlays/modals must be native `<dialog>` top-layer elements (the shell's view-transition stacking context traps ordinary positioned overlays under the navs).
8. **Pro Arena naming isn't sacred** — the section label, grouping, and the SOON rows are all up for redesign. But Duel/Solo personal stats (ELO, quota, W·L) are proven motivators for the ranked audience — keep them reachable at a glance somewhere.
9. No new backend/data without flagging it explicitly (countdowns, "NEW" logic, play counts, per-quiz progress — all currently nonexistent, see §5).

## 9. What we'd like back from claude-design

Screens (390×844, dark, §7 tokens/type), as a canvas in the usual format:

1. **Home default** — logged-in user with ELO/quota data, catalog = 2 live events + a couple of evergreen quizzes. The money question this screen must answer: **where do limited-time quizzes live so they're seen without scrolling past two hero-height cards, and how does the layout absorb #5 and #6 next month?**
2. **Home with a grown catalog** (~6+ themed quizzes across events/competitions/clubs) — prove the scaling story, including how "See all" / `/quizzes` fits in.
3. **Featured-slot treatment** — how the flagship (Logo Quiz today) is framed vs. everything else; whether the 2-Player/Online entry keeps a split-CTA identity and at what visual weight.
4. **Logged-out state** (no personal stats; still sells the game; login nudge welcome).
5. **Resume state** (active local 2-player game exists) — where does "Resume" surface?
6. Notes: scroll/gesture behavior of any shelf (incl. the `data-no-swipe` tradeoff), entrance/scroll motion, empty/1-event edge case, component-level annotations (spacing, type roles, token refs), any new tokens/DS components, and explicit flags for anything needing new data (§5) or product decisions (SOON rows).

## 10. Implementation file map (for reference)

```
frontend/src/app/features/home/
  home.ts / home.html / home.css        — the page (layout only; visuals live in so-* components)
frontend/src/app/features/quizzes/
  themed-quizzes.ts                     — themed-quiz registry (catalog + categories + preview cap)
  quizzes.ts / .html / .css             — the "See all" browse page (grouped by category)
frontend/src/app/shared/ui/
  so-mode-card/ so-multiplayer-card/ so-mode-row/ so-section-header/ so-chip/ so-button/
frontend/src/app/shared/directives/so-tab-swipe.directive.ts   — tab-swipe gesture + data-no-swipe opt-out
frontend/src/styles/tokens.css          — design tokens (single source of truth)
DESIGN.md                               — "Floodlit Arena" design language
```
