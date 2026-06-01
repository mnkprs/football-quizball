# Landing Page Audit — Mismatches & Incorrect Information

> **Resolution (applied 2026-06-01):** Fixed in code — **C1** (no-ads → "Free to play", 4 spots + FAQ rewritten to the real ad-supported / $4.99-unlock model), **C2** (all "weekly seasons / this season / this week" language removed), **C3** (real 7-tier ladder Sunday League→GOAT in `content.ts`, `landing.scss` colors, and the win-screen mock), **C4** (friends tab/FAQ replaced with real Duel/Solo + Pass & Play), **L1** (streak chip raised `bottom: 96px→150px`), **S1/S3/S4/S5** (Pro-now, no "Friday packs", Android 6.0+, email → `stepover.xyz`). Verified: landing Vitest 10/10, `tsc` clean.
> **Still your call (not changed):** the ⚪ illustrative numbers; whether to drop the 4 mode cards that are really categories/formats (Geography, Guess the Score, Player ID, Higher/Lower) — kept but **Battle Royale/Blitz now badged "Soon"**; confirm `support@stepover.xyz` is a real mailbox; and a visual confirm of the streak-chip position (math-based, not yet eyeballed).

**Scope:** `frontend/src/app/features/landing/` (`landing.html`, `content.ts`, `landing.scss`, `win-screen/`).
**Date:** 2026-06-01. **Method:** Cross-checked every marketing claim against the real app code (backend modules, migrations, `ad.service.ts`, `iap.service.ts`, `achievements.service.ts`, `home.html`).

**Live variant note:** The page ships three hero variants in one DOM; Hero **A** is the active default (`landing.ts:43` → `@HostBinding data-hero = 'A'`). So anything in Hero A is what real visitors see.

Findings are grouped by severity. The last group (⚪) is *intentional* marketing placeholders the team already marked as fake — listed only so you can decide if they're safe on a public page.

---

## 🔴 Critical — the page tells users things the app does not do

### C1. "Free · No ads" — but the app shows ads
The shipping model is **"$4.99 one-time unlock OR ads"** (CLAUDE.md). `ad.service.ts` runs AdMob interstitials (every 3rd answer + game end) and end-screen banners for all non-Pro users. The landing claims the opposite in **four** places — fix must catch all:
- Hero A trust row — `landing.html:63` → "Free · No ads"
- Hero B trust row — `landing.html:152` → "Free · No ads"
- Final-CTA legal line — `landing.html:500` → "Free · No ads · No data sold · GDPR-friendly"
- FAQ #1 — `content.ts:109` → "No ads, no paywalls on core gameplay"

This is the headline issue: it's a monetization claim (not an illustrative number) and it's a false-advertising / App-Store-guideline risk on a public page. Related: the hero implies **unlimited duels** (`landing.html:35`), but the free tier is capped at **1 duel/day** (`supabase.service.ts` duel-quota; Pro removes the cap).

### C2. "Weekly seasons" / season system — does not exist
There is **no season feature anywhere** in the backend or migrations (zero `season` references; daily-duel reset is the only periodic reset). The landing leans on seasons repeatedly:
- Showcase bullet — `landing.html:287` → "Weekly seasons so it's never too late to climb"
- FAQ #2 — `content.ts:112` → "Seasons reset partially every two weeks"
- Trust strip — `landing.html:244` / `content.ts:126` → "Matches played this season"
- Hero stat — `content.ts:142` → "2.1M … this season"
- Modes — `landing.html:309` → "New modes drop every season"; `landing.html:337` → "New every season" ghost card
- Proof section + board tab — `landing.html:368,386` → "Your name. Live. This week." + "This week" tab

### C3. Rank tiers are wrong — both names and count
Real ladder has **7 tiers**: **Sunday League → Academy → Substitute → Pro → Starting XI → Ballon d'Or → GOAT** (`achievements.service.ts:32-42`, corroborated by `bot.service.ts:31-36`). The landing invents a different 5-tier ladder:
- `landing.html:279` → "Five ranked tiers from Grassroots to Legend" — wrong **count** (7, not 5) and wrong names.
- `content.ts:85-91` → Legend 2000+, Elite 1700+, Challenger 1400+, Contender 1100+, Grassroots <1100 — no name or threshold matches reality.
- **The win-screen mock repeats it**: `win-screen.html:59-62` shows "Contender → Challenger 1,400". That mock renders in all 3 heroes **and** the showcase, so the fictional tiers appear ~4× on the page.

### C4. Friends features claimed but not built
No friends list or friend-scoped leaderboard exists in code (leaderboards are global/per-mode only).
- `landing.html:386` → "Friends" leaderboard tab
- FAQ #5 — `content.ts:117-118` → "Duel a friend directly… Friends list syncs across devices"

---

## 🟠 Layout bug

### L1. `float-chip--streak` overlaps the Rematch button (Hero A — the live variant)
`.float-chip--streak { left: -32px; bottom: 96px }` (`landing.scss:275-279`) sits over the lower-left of the 280×580 phone (`landing.scss:366`). The win-screen's action buttons — **Rematch** (primary) + **Share result** (secondary) — are pinned to the phone's bottom (`win-screen.html:69-72`, `win-screen.scss:196-219`), so the decorative "7-day streak" chip paints on top of the Rematch button. The chip exists only in Hero A (`landing.html:80-85`), which is the default variant.
**Fix (CSS-only, localized):** raise the chip clear of the action stack (e.g. `bottom: ~170px`) and/or push it fully off the phone edge (e.g. `left: -64px`). The ELO chip (`top: 64px`) is fine.

---

## 🟡 Stale / secondary mismatches

### S1. "Pro tier later this year" — Pro already exists
`content.ts:109` → "We offer an optional Pro tier later this year." Reality: `stepovr_pro_lifetime_v2` ($4.99 one-time) is live now (CLAUDE.md, `iap.service.ts`).

### S2. Modes grid overstates the lineup
Real home/mode-select (`home.html:30-110`) shows **Logo Quiz, 2-Player (Online + Local), Duel, Solo** as live; **Battle Royale** and **Blitz** are explicitly **"Coming soon"/disabled** (`home.html:86-109`). The landing:
- `landing.html:307` → "Twelve modes & counting" and renders 11 mode cards as if all are live.
- Shows Battle Royale and Blitz as normal live modes — no "soon".
- Presents question **categories** as standalone modes: **Geography**, **Guess the Score** are categories (`language.service.ts:72-73`, `board.ts:26-27`), not modes — `content.ts:75-76`.
- Presents question **body formats** as standalone modes: **Player ID** (`body-player-id`), **Higher / Lower** (`body-hol`) — `content.ts:70,74`.
- **Mayhem** has a backend module but is not surfaced on the home screen.
- ✅ **Pass & Play is real** (local 2-player) — that card is accurate.

### S3. "New question packs added every Friday" — no such cadence
`content.ts:116`. No weekly content/pack scheduler in backend.

### S4. "Android (10+)" — real minimum is Android 6.0 (API 23)
`content.ts:120` vs `android/variables.gradle → minSdkVersion = 23`. iOS 15+ is correct. Either fix the copy or raise `minSdkVersion`.

### S5. Contact email domain mismatch
Landing uses `support@stepover.app` (`content.ts:145`); app config uses `admin@stepover.xyz` (`environment.prod.ts`). Point to one mailbox that actually receives mail.

---

## ⚪ Known illustrative placeholders (not bugs — awareness only)
`content.ts` header already flags leaderboard rows + trust counters as "illustrative, not wired to a live source." Normal for a marketing mock, but the app is **unpublished/in testing**, so on a public page these carry some risk:
- "50,000+ fans" / "50K+ active players" (Hero A/B/C, trust strip)
- "4.8 stars · 2,400 App Store reviews" (multiple)
- "top-100 sports app in 12 countries" (`landing.html:162`)
- Fake leaderboard rows (Marco K., Júlia S., …) and testimonials.

Riskiest of the set: **"2,400 App Store reviews"** for an app with no live store listing yet — a concrete, falsifiable claim (advertising-standards / App-Store-guideline exposure), unlike a vague "50K fans".

---

## Suggested fix priority
1. **C1 "No ads"** (4 spots) + unlimited-duels implication — accuracy + compliance.
2. **C2 seasons** language (6+ spots) — remove or reword to a real cadence.
3. **C3 tiers** — replace landing + win-screen mock with the real 7-tier ladder.
4. **L1** streak-chip overlap — CSS one-liner.
5. **C4 friends**, **S1 Pro-now**, **S2 modes**, **S3 Fridays**, **S4 Android**, **S5 email** — copy corrections.
6. **⚪ placeholders** — product-owner decision (soften vs. keep) before public launch.
