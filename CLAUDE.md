# CLAUDE.md — football-quizball (Stepover)

Football trivia + logo-quiz app. **Angular 20** (`frontend/`, Capacitor native iOS/Android, Vitest) + **NestJS** (`backend/`, Jest) + **Supabase** (Postgres, `supabase/migrations/`). Backend deploys on Railway; frontend on Vercel + the native shells.

---

## Monetization model (current reality — Monetization v2)

Canonical spec: **`docs/MONETIZATION_PLAN.md`** + build order in `docs/plans/2026-07-30-monetization-v2-phases.md`. Implemented across migrations `20260703000000`–`20260706000000`.

- **Stepover Points** is the central soft currency (1pt ≈ 1¢ anchor). ALL movement goes through the append-only `points_ledger` via idempotent `grant_points`/`spend_points` RPCs (`PointsService`, `GET /api/points/ledger`). Never mutate `profiles.stepovr_points` any other way; `backend/scripts/verify-points-ledger.ts` audits drift.
- **Faucets**: streak claim (`POST /api/streak/claim`), rewarded ads (+20, 5/day, SSV-verified → `GET /api/ads/ssv/points`), quiz-completion drip (+5, 3/day, ≥5 answered; doubled by the 2x power).
- **Sinks**: power recharges, +1 duel today (`POST /api/duel/bonus/purchase`, once/day), quiz unlocks. (The "+10 logos" unlock was a sink until 2026-08 — removed, see the ad-system section.)
- **Powers** (`backend/src/powers/`, `shared/power-bar/`): charge-based; server-side application (50/50 removes options server-picked, letter reveal, 2x doubles the drip only — **ELO is never touched by any power**); per-answer audit in `elo_history.power_used`; the anomaly flagger excludes assisted answers. **Hardcore rejects all power use server-side** (incl. the served-hardcore laundering guard). Rollout via feature flags `powers.normal`/`powers.ranked` (`app_settings`; ranked defaults OFF).
- **IAP catalog** (`iap.service.ts` + `subscription/`): `stepovr_pro_lifetime_v2` (non-consumable anchor), `stepovr_pro_monthly_v2`/`stepovr_pro_yearly` subs (monthly and lifetime are `_v2` because their v1 IDs were created-and-deleted in ASC and Apple burns product IDs forever), and 5 consumable Points packs (`stepovr_points_100/210/550/1200/2800` — the Monetization v3 ladder; amounts server-side in `POINTS_PACKS`). Consumables are credited exactly once via `iap_consumptions` + ledger (`record_iap_consumption`); the client finishes the store transaction only after the server credit. Consumable refunds claw Points back with a negative ledger row (balances may go below zero — deliberate).

## Ad system (`frontend/src/app/core/ad.service.ts`) — rewarded-only

Interstitials and banners were **deleted** (Monetization v2 Phase 6) — do not re-add them. The only format is user-initiated rewarded video: `showRewardedAd(trigger, { ssvUserId })`, whose value (+20 Points) is granted **exclusively** by AdMob's signed SSV callback (`GET /api/ads/ssv/points`, ECDSA-verified, tx-deduped, capped 5/day in `grant_points_from_ad`). `GET /api/ads/ssv/duel` remains only for old clients until the version gate. UMP consent + iOS ATT flows are unchanged; hidden debug panel has a rewarded test action (`showTestRewardedNow`). **There is no client-callable grant endpoint for any ad reward** — do not add one. SSV is async: after a watched ad the UI polls the profile balance (`ProfileStore.awaitPointsIncrease`).

The "+10 logos" bonus unlock was **removed entirely** (2026-08, migration `20260807000000_remove_logo_bonus_unlock.sql`): it began as watch-an-ad, became a Points sink (`purchase_bonus_logos`), and is now gone — `POST /api/logo-quiz/unlock-bonus-logos`, the upgrade modal's logo Points offer, the one-shot UNRANKED showcase (`LogoShowcaseService`), and the `purchase_bonus_logos`/`grant_bonus_logos` RPCs are all deleted; the modal's logo context is a pure Pro pitch. **Grandfathering:** `profiles.logo_bonus_count` and `get_free_logo_cutoff` remain, so previously purchased bonus logos still widen the free pool (`100 + logo_bonus_count`) — do not revoke them.

## Solo split + leaderboards (Board tab)

- **Solo split** (Monetization v3 Phase 1, migration `20260707000000_solo_split.sql`): Solo **NORMAL** = MC-4 options, powers allowed, a ±points session **Score** accumulated onto a weekly UTC-Monday ladder (`solo_weekly_scores` — non-spendable, never touches `points_ledger`, writes no ELO/`elo_history`). Solo **HARDCORE** = the pre-split behavior: free text, ELO-adaptive, zero powers — `profiles.elo` is effectively the hardcore trivia ELO now.
- **Board tab** (`frontend/src/app/features/leaderboard/`, redesigned 2026-08 per the claude-design "Board Tab" contract): Solo/Logo Quiz/Duel category tabs + sub-pills → **six boards** (soloWeekly PTS · solo ELO · logoQuiz ELO · logoQuizHardcore ELO · logoDuel Win% · duel Win%), champion card instead of a podium, sticky **me-bar** as the single home for personal rank (shown only when the user is outside the visible list), and a Pyramid tab for the tier ladder (the auto-opening legend modal is retired). `GET /api/leaderboard` settles each board independently and returns `soloWeeklyResetsAt` + `failedBoards`; degraded responses are `Cache-Control: no-store`, and the client renders a per-board error card instead of a fake-empty board.
- **Duel boards rank by win% ladder** (`20260810000000_duel_win_ratio_ladder.sql`): eligibility ≥ 3 games (below → NULL rank, backend maps to 0 = unranked), ties broken wins DESC → losses ASC → username → id.
- **Rank-parity invariant**: every personal-rank count (weekly, the three ELO boards, both duel RPCs) ranks over the **consent-visible population** (Guideline 5.1.2 — same filter as the public board) with the board's exact tie-break, so the me-bar "#N" always equals the board position. Keep any new board consistent with this.

## Manual / operational steps (not done automatically)

1. **Apply migrations in order before deploying the backend.** Pre-v2 chain: `20260624000000_logo_ad_bonus.sql`, `20260624000001_duel_ad_bonus_ssv.sql`, `20260630000000_stepovr_points.sql`, `20260701000000_streak_claim_reward.sql`, `20260702000000_logo_bonus_showcase.sql`. **Monetization v2 chain (backend hard-depends on all of these):** `20260703000000_points_ledger.sql` (ledger + `grant_points`/`spend_points`; rewrites `claim_daily_streak_reward`/`spend_points_unlock_quiz` in place; drops `award_stepovr_points`), `20260704000000_points_ad_ssv.sql` (`grant_points_from_ad`, `purchase_bonus_logos`, `purchase_duel_bonus`; **revokes client EXECUTE on `grant_bonus_logos`**), `20260705000000_powers.sql` (charges, drip, `elo_history.power_used`; **DROPs + recreates the three `commit_*_answer` RPCs** with `p_power_used` — apply before/with the backend), `20260706000000_iap_consumptions.sql` (consumable credits/refunds, `revoke_points`). ⚠️ `getProfile` selects `logo_bonus_count` **and** `stepovr_points` — backend before those migrations breaks every profile read. Migrate first/together. **App Review chain:** `20260712000000_leaderboard_consent.sql` (adds `profiles.leaderboard_consent_at`, backfills `username_set = true` rows, and recreates `get_blitz_leaderboard`/`get_duel_leaderboard`/`get_logo_duel_leaderboard` with the consent filter) — apply **before/with** the backend, since the three direct-select leaderboards (`getLeaderboard`, `getLogoQuizLeaderboard`, `getLogoQuizHardcoreLeaderboard`) now filter on that column and will 400 without it.
2. **AdMob**: create the **Points rewarded ad unit(s)** and set their SSV callback URL to `https://football-quizball-production.up.railway.app/api/ads/ssv/points`; keep the old duel-unit SSV (`…/api/ads/ssv/duel`) until the version gate retires old clients. Set **`ADMOB_POINTS_AD_UNITS`** and **`ADMOB_DUEL_AD_UNITS`** (backend env, comma-separated) — verifier keys are global across advertisers, so without the allowlist another AdMob account could mint rewards for arbitrary users (C-1). Opt-in: unset → grants work but warn; set before scaling; confirm the exact `ad_unit` string from a live callback log.
3. **Store consoles (ASC + Play)**: create the 5 consumable Points packs (`stepovr_points_100` $0.99 / `_210` $1.99 / `_550` $4.99 / `_1200` $9.99 / `_2800` $19.99 — the v3 ladder; the v2 250/700/1500/3400 SKUs were replaced in code before any console setup and must NOT be created) and the `stepovr_pro_monthly_v2` ($2.99) / `stepovr_pro_yearly` ($14.99) subscriptions; reprice `stepovr_pro_lifetime_v2` to the **$29.99 anchor** (existing $4.99 owners keep Pro via restore). Pricing UI is "Founders price" framing only — never a crossed-out reference price that was not actually charged. Sandbox-test: pack credit exactly once, kill-app-mid-purchase, refund → negative ledger row, old lifetime restore.
4. **Feature flags** (`app_settings.feature_flags`): powers ship dark on ranked (`powers.ranked=false` default) — flip after the anomaly integration is verified in prod. Known follow-up: Google consumable refunds arrive via the Voided Purchases API (not RTDN) and are **not yet polled**.

## Gotchas when editing

- **Supabase migrations**: every `SECURITY DEFINER` function MUST declare `SET search_path = public, pg_temp` (see `20260618000001_security_definer_search_path.sql`) — new functions aren't auto-patched.
- **`SupabaseService.getProfile`** selects an **explicit column list**, not `*`. New profile columns must be added there (and to the `Profile` interface + the dummy-user fallback) or they won't load.
- **Migration filenames** are sequential timestamps; new ones must sort after the current max (`ls supabase/migrations | tail`).
- **Tests**: frontend `npm test` (Vitest) from `frontend/`; backend `npx jest` from `backend/`. Backend `tsconfig.json` includes specs/scripts (pre-existing errors there); use `tsconfig.build.json` for a clean production typecheck.
- Component specs whose templates render `<so-power-bar>` (or the upgrade modal) must stub `PowersStoreService`, `ProfileStore`, and `IapService` — the real ones need auth observables / HttpClient at construction.
- **Money-path invariants**: Points move ONLY via the ledger RPCs; power effects are applied server-side; hardcore rejects powers; consumable store transactions are finished client-side only after the server credit. New value-moving `SECURITY DEFINER` functions are service_role-only EXECUTE.

---

## Temporary event-quiz modes (UCL 2026, Mundial 2026, …)

Limited-time trivia modes riding a just-finished tournament. **The questions live in `question_pool`** (under an existing category, e.g. `HISTORY`) tagged with `competition_id` + `event_year` + a `generation_version` marker, so **general modes (solo/duel/blitz) draw them** AND the dedicated mode serves the themed set **read-only** via `GET /api/event-quiz/:key` (`EventQuizService`, a pure SELECT that never touches `used`, so it can't dead-end or disturb the rotation). Gameplay lives in the reusable engine `frontend/src/app/features/event-quiz/` (`<app-event-quiz [config]>`), reusing the canonical `<so-question-chrome>` + `<app-game-question hostsChrome>` so timer/reveal/particles match solo. MCQ is stored the pool way: `correct_answer` + `wrong_choices[3]` (NOT an `options` array). **No Vertex** — curated questions are inserted as-is; `embedding` stays NULL.

**Shipped events**: `ucl2026` (68 q, marker `ucl2026-v1`) and `mundial2026` (FIFA World Cup 2026 — 67 q, marker `mundial2026-v1`, category `HISTORY` / `fifa-world-cup` / 2026, unlock 50 pts, seed migration `20260708000000_seed_mundial2026_pool.sql`). Both are applied and live in `question_pool`. `EventQuizService.getQuestions` scopes on the **marker** as well as category + competition_id + event_year, so a later general-generator question for the same tournament can't leak unreviewed content into a paid mode — keep that filter.

**Add a new event** (e.g. Euro 2028):
1. **Questions** — produce the curated, web-verified set (NOT via Vertex) at `backend/seed-data/event-quiz/<key>.json` (`{ id, question_text, options[4], correct_answer, explanation, difficulty }`).
2. **Register + seed** — add an `EVENT_QUIZZES` entry in `backend/src/event-quiz/event-quiz.registry.ts` (`category`, `competitionType`, `competitionId`, `eventYear`, `generationVersion`), then `npm run event-quiz:gen-migration <key>` and apply the generated `supabase/migrations/*_seed_<key>_pool.sql` (idempotent via the marker; the `question_pool_enforce_jsonb_shape` trigger strips extra keys).
3. **Wire the dedicated mode** — copy `features/ucl-2026/`: a config (`questionsUrl: \`${environment.apiUrl}/api/event-quiz/<key>\``) + a thin wrapper (**`host: { style: 'display: contents' }`** keeps the engine host in the shell flex chain) + a lazy route in `app.routes.ts` + **one entry in the themed-quiz catalog** (`features/quizzes/themed-quizzes.ts`) — that single entry surfaces it on both the home **Football Quizzes** section (capped preview) and the **/quizzes** "See all" page. No `home.html`/`home.ts` edits.

**Teardown** = `DELETE FROM question_pool WHERE generation_version = '<marker>';` + delete the registry entry + `seed-data/event-quiz/<key>.json` + the wrapper folder + hero image + route + its `themed-quizzes.ts` catalog entry. The shared engine + endpoint stay.

> The Vertex web-search generator (`backend/scripts/generate-event-quiz.ts` + `event-quiz.config.ts` `EVENTS`) and the `verify-event-quiz` workflow remain as an OPTIONAL way to draft/verify a question set, but the runtime source of truth is now the DB, not a static JSON.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
