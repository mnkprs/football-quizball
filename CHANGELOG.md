# Changelog

All notable changes to StepOvr will be documented in this file.

## [Unreleased] - 2026-11-14

### Fixed — Two near-duplicate blind spots in `question_pool`

Near-duplicate protection for generated questions rests on the pgvector `embedding` column and the `find_near_duplicate_in_pool` RPC. Two holes let duplicates through: the check **failed open** (an RPC error was treated as "not a duplicate", so a database hiccup inserted the candidate unchecked), and **rows inserted by SQL migration have no embedding** — the event-quiz sets (`ucl2026-v1`, `mundial2026-v1`, 135 rows in `HISTORY`) are seeded with `embedding = NULL`, the RPC filters `embedding IS NOT NULL`, so until someone runs the manual `pool:backfill-embeddings` step the general generator is free to re-create a question a paid event mode already serves. That step was missing from the documented event flow, which said "embedding stays NULL". No migration, no new cron, no new store.

- **Fail closed — `PoolSeedService.isNearDuplicate`** (`backend/src/questions/pool-seed.service.ts`). On an RPC error it retries once after 250 ms; if the retry also errors it logs at `error` and **throws** instead of returning `false`. No caller changes: the throw aborts the run through paths that already exist — `seedPool` records the session as `cancelled`, `refillIfNeeded` logs via its `.catch`, `seedSlot` surfaces the error to the admin/CLI caller, and `withRefillLock` releases the advisory lock in its `finally`. Throwing rather than dropping the one candidate is deliberate: with the RPC down for good, dropping would keep the bounded retry loops paying for generation + integrity batches that can never be inserted. The single retry covers a transient blip, since that cost is already spent by the time dedup runs.
- **New `PoolEmbeddingBackfillService`** (`backend/src/questions/pool-embedding-backfill.service.ts`, registered + exported in `QuestionsModule`). Holds the logic that used to live only in the script: `findMissing({ category?, limit? })` (paginated; excludes `LOGO_QUIZ` unless named, same reasoning as before; `id` added as a sort tie-break because rows seeded by one migration share a `created_at`) and `backfill({ category?, limit?, batchSize = 20, onProgress?, rows?, stopOnFailedBatch? })` → `{ found, ok, failed, skipped, failures }`. Rows with empty `question_text` are counted as failed without an embed call; per-row and per-batch failures are counted, never thrown.
- **`PoolSeedService.ensurePoolEmbedded(category)`** runs at the top of the three per-category paths that deduplicate — `seedCategoryPasses`, `seedSlotPasses`, `fillCategoryUntilSatisfied` — and embeds up to 500 of that category's un-embedded rows before anything is compared against the pool. Leftover failures and a failed backfill are logged at `warn` and the run continues: one row that can never be embedded must not block seeding. It never touches `LOGO_QUIZ` (every row shares one `question_text`), and it stops at the first batch that yields no embedding at all (`stopOnFailedBatch`, batches of 5) — a rate-limited embedder costs up to ~90 s of backoff per row, which would otherwise hold the refill lock for hours. Cost when there is nothing to do: one small `SELECT` per category per actual seed run; `refillIfNeeded` returns before this point when every slot is at target, so game creation does not pay for it.
- **`backend/scripts/backfill-pool-embeddings.ts`** is now a thin CLI over the service — same flags, same dry-run default, same output — so there is one implementation.
- **Docs and generator messages no longer say the NULL is fine.** `CLAUDE.md` (event-quiz section + "Add a new event" step 2), the `event-quiz.registry.ts` header, and `gen-event-pool-migration.ts` (header, both emitted SQL comments, and a printed `NEXT:` reminder) now say to run `npm run pool:backfill-embeddings -- --apply --category <category>` after applying an event seed migration.
- **Tests.** `pool-seed.service.spec.ts`: RPC error twice → rejects, error then success → candidate kept with exactly two calls, `ensureEmbeddingsAndDedup`/`persistQuestionsToPool` reject before any insert, `ensurePoolEmbedded` calls the backfill for the category / swallows a rejection / skips `LOGO_QUIZ`, and each of the three paths embeds before it reads the pool. New `pool-embedding-backfill.service.spec.ts` (17 tests): NULL-only select, `LOGO_QUIZ` exclusion, limit + pagination, one `UPDATE` per embedded row, null embedding / update error counted as failed, a throwing `embedTexts` fails that batch and continues, `stopOnFailedBatch`.

Behavior change: a seed or refill whose near-duplicate check cannot run now stops instead of inserting unchecked rows.

State of the live pool, checked read-only on 2026-11-14: no row outside `LOGO_QUIZ` has a NULL embedding (all 135 event rows were embedded by hand at some point), and `find_near_duplicate_in_pool` is present and executable by `service_role` — so the backfill is a no-op today and this change closes the hole for the next event. Two near-duplicate pairs of `mundial2026-v1` rows did get in (Enzo Fernandez's red card in the final, Rodri's Golden Ball), both from the hand-authored `pool-refresh-2026-08-v2` set, which is inserted by `seed-pool-refresh.ts` with an exact-text scan only. Operational follow-up (not automatic): `npm run pool:dedupe-near -- --category HISTORY` as a dry run — review by hand before `--apply`, because that script keeps the older row of each pair and the event-marked rows must be the ones kept (they are the older row in both pairs).

## [0.10.1.1] - 2026-05-20

### Test — Characterization tests for username moderation, answer-type modifier cache, and difficulty scorer

Backfills targeted Jest characterization tests for three previously under-tested pieces of core logic. No application code is modified — each spec was written, run, and adjusted to match the implementation when assertions and reality disagreed. 115 new tests, all green. Pre-existing `duel.reservation.spec.ts` failures on `main` are unrelated and out of scope.

- **`backend/src/profile/username-moderation.spec.ts`** (67 tests, new). Pins the live behavior of `rejectUsername` — reserved-prefix regexes (`^admin/i`, `^moderator/i`) match at the start only so `superadmin` passes while `adminfan` blocks; exact-match patterns (`^help$`, `^root$`) do not partial-match so `helper` and `rooted` pass; the brand-impersonation regex `^stepove?r?(_?team)?$` accepts `stepov`/`stepovr`/`stepover_team` and rejects `stepoverfan`; leetspeak normalization handles only `0/1/3/4/5/7` (digits `2/6/8/9` are stripped, not substituted) so `n4z1`/`h1tler`/`p3do` resolve to deny terms; trim applies to outer whitespace only; reserved-prefix precedes the deny-term sweep when both could match.
- **`backend/src/questions/answer-type-modifier.service.spec.ts`** (19 tests, new). Pins the cache+state behavior of `AnswerTypeModifierService`: `getModifier` returns `0` before `onModuleInit`; category-specific rows (`category:key`) win over global rows (`key`); fallback to global when the category-specific row is absent; lookups are normalized (lowercase + trim); `ensureAnswerType` short-circuits when the cache already has the key; cache refreshes after a successful upsert and after a unique-violation (`23505`) race; generic insert errors are swallowed (logged, no throw); empty/whitespace keys never touch Supabase.
- **`backend/src/questions/difficulty-scorer.characterization.spec.ts`** (29 tests, new). Complements the existing modern-era-floor spec by pinning the surface that wasn't covered: `CATEGORY_FIXED_DIFFICULTY` (PLAYER_ID/HIGHER_OR_LOWER → MEDIUM, TOP_5 → HARD) overrides raw score and bypasses rejection; GUESS_SCORE fame-floor rejection (`fame_score < 4`); obscure-league rejection (tier ≥ 4 AND fame ≤ 3); rejected results return `difficulty: 'HARD'`, `points: 3`, `raw: 1` (not the EASY/0/0 a naive reader assumes); raw score monotonic in `fame_score` (lower fame → higher raw); robustness for `null`/whitespace competition (maps to "Unknown" → default tier 3 → **not** auto-rejected); `allowedDifficulties` expansion. Test data is self-anchored via `LEAGUE_FAMILIARITY_TIERS` guard tests so a future rebalance in `league.config.ts` surfaces drift instead of letting the rejection tests silently no-op.

## [0.10.1.0] - 2026-05-20

### Chore — Baseline test framework (Vitest FE, Jest BE, shared helpers, CI gate)

Both stacks had working test runners but no shared conventions and no CI gate. The frontend was on Angular's default Karma+Jasmine (on Angular's deprecation roadmap); the backend already had Jest 30 wired but with config inline in `package.json` and no setup/factory layer. Twelve frontend specs and thirty-three backend specs existed in pockets with no reusable mocks for the 1,663-line `SupabaseService` or the 16 frontend API services. No CI workflow ran tests on PRs. This commit ships **test infrastructure only** — zero application-code edits — so future PRs can plug into a documented harness instead of reinventing setup per spec.

- **Frontend: Karma → Vitest via `@analogjs/vitest-angular`.** Karma + Jasmine devDeps removed; Vitest, `@analogjs/vitest-angular`, `@vitest/ui`, `jsdom` added. New `frontend/vitest.config.ts` declares the Angular plugin, jsdom env, globals on, and the `src/test-setup.ts` entry. `frontend/tsconfig.spec.json` swaps `types: ["jasmine"]` → `types: ["vitest/globals"]`. The `test` architect block in `frontend/angular.json` is removed (Vitest runs outside the Angular CLI). Twelve existing Jasmine specs are mechanically converted (`jasmine.createSpyObj` → typed `vi.fn()` partials, `jasmine.any` → `expect.any`, `.and.returnValue` → `.mockReturnValue`); no test *behavior* changed.
- **Frontend: shared test helpers under `frontend/src/test-helpers/`.** `test-bed.ts` provides `configureStandalone()` which wires `HttpClientTestingModule`, `provideRouter([])`, `NoopAnimationsModule`, and stub `ToastService` / `AuthService` so every component spec drops one provider block instead of repeating boilerplate. `api-mocks.ts` factories return typed `Partial<>` for every service in `src/app/core/` that maps to a backend endpoint. `factories.ts` mirrors the backend `Profile` / `Match` / `Question` shapes so frontend + backend specs can agree on fixture identity.
- **Backend: Jest config lifted to `backend/jest.config.ts`.** The inline `"jest"` block in `package.json` is removed and replaced by a dedicated config file with `globalSetup: '<rootDir>/test/setup.ts'`, permissive coverage thresholds (0, ratchet target documented at 80), and an explicit `testRegex` covering both `src/**/*.spec.ts` and `test/**/*.spec.ts` so canary specs can live under `test/`. A new `npm run test:ci` script runs `jest --coverage --runInBand --ci` for the CI workflow.
- **Backend: shared test helpers under `backend/test/helpers/` + factories under `backend/test/factories/`.** `supabase.mock.ts` exports `makeSupabaseMock()` returning a `Partial<SupabaseService>` keyed by the methods our services actually call (`getProfile`, `getLeaderboard`, `commitSoloAnswer`, `recordAnswerOutcome`, `incrementGamesPlayed`, `getMayhemStats`, `upsertMayhemStats`, `getAchievements`, `awardAchievement`, plus the duel/blitz/logo variants) — every method is a `jest.fn()` resolved to a safe default so specs only opt-in to what they care about. `redis.mock.ts` is an in-memory `Map`-backed stub of `RedisService`. `llm.mock.ts` returns deterministic structured JSON for `LlmService`. The `factories/` directory adds `makeProfile`, `makeMatch`, `makeQuestion` typed builders.
- **Canary specs.** `backend/test/canary.spec.ts` boots a Nest testing module wired to the new mocks and asserts the module compiles — the cheapest possible signal that the harness itself is healthy independent of any service implementation. `frontend/src/test-helpers/canary.spec.ts` configures a trivial standalone component via `configureStandalone()` and asserts it renders without throwing. Both intentionally test the harness, not app behavior.
- **CI: `.github/workflows/ci.yml` extended with `backend-test` + `frontend-test` jobs.** Both run on `pull_request` to `main` and `push` to `main`, cache `node_modules` against `package-lock.json`, install with `npm ci`, and execute `npm run test:ci`. Initially **non-blocking** (`continue-on-error: true`) so the gate doesn't kneecap in-flight PRs while we settle the harness; flip to required in a follow-up once we've watched a week of green runs. Coverage artifacts upload for later inspection.
- **`docs/testing/README.md`.** Documents which runner each stack uses, where helpers live, the "mock at the service boundary, not the HTTP client" convention, the single-spec invocation cheatsheet, and the deferred decisions (Vitest UI mode, Supabase staging integration tier, coverage threshold ratcheting).

Out of scope intentionally: backfilling tests for existing components/services, integration tests against a real Supabase project, Playwright expansion, and promoting CI to blocking. Each is a separate follow-up.

## [0.10.0.97] - 2026-05-17

### Changed — Launch-offer pricing: $4.99 (was $9.99, -50%)

Pro Lifetime drops from $14.99 to a **$4.99 launch offer**, anchored against a **$9.99 baseline** so the modal can frame it as "-50% LAUNCH" without violating Apple's price-honesty rules (we commit to raising to $9.99 once the launch window closes). Apple non-consumables don't support Introductory Offers — that mechanism is auto-renewable-subscription-only — so the discount narrative lives entirely in the UI; the actual ASC + Play tier price IS $4.99 for the launch window.

- **`upgrade-modal.html` + `upgrade-modal.ts`.** New `anchorPrice = '$9.99'`, `launchOfferActive = true`, and `launchBadgeLabel = '-50% LAUNCH'` fields on the component drive a gated render: when the offer is active, the plan row shows a struck-through `$9.99` next to the live `$4.99`, the `BEST VALUE` badge is replaced with a gold `-50% LAUNCH` chip (uses `--color-pro` with a soft glow so it reads as scarcity, not informational), the sub-line becomes `Launch offer · one-time · keep forever`, and the CTA reads `Claim Launch Offer — $4.99` instead of plain `Continue — $X`. The price comparison and badge are wrapped in a single `aria-label` so screen readers hear "Lifetime launch offer, $4.99, 50 percent off $9.99" as one continuous statement rather than three disconnected tokens.
- **`upgrade-modal.css`.** New `.plan__badge--launch` (gold palette + soft `box-shadow` glow) and `.plan__price-was` (smaller, dimmer, line-through with `text-decoration-thickness: 1.5px`). The `.plan__price-block` flips from column/flex-end to row/baseline so the anchor sits inline-left of the live price — the eye reads `$̶9̶.̶9̶9̶ $4.99` left to right as "was → now" without needing arrows or copy.
- **`iap.service.ts`.** Fallback price string in `refreshProducts()` drops from `$14.99` / `14990000` micros to `$4.99` / `4990000` so browser dev mode and the no-IAP-plugin path show the launch price. Replaced the stale `TODO(pricing)` block with a current operating note documenting the launch → $9.99 cutover plan and pointing future maintainers at the `launchOfferActive` flag.
- **Product ID migration to `stepovr_pro_lifetime_v2`.** The original `stepovr_pro_lifetime` SKU was deleted in App Store Connect during the pricing reset; Apple/Google product IDs are permanent at the team level even after deletion, so the launch product ships under a `_v2` suffix. Updated in `iap.service.ts` (`PRODUCT_LIFETIME`), `upgrade-modal.ts` (product lookup), and `iap-validation.service.ts` (both `APPLE_LIFETIME_PRODUCT` and `GOOGLE_LIFETIME_PRODUCT` — kept aligned across platforms). Any users on a prior build will continue to see "Pro" once their receipts validate against the legacy v1 row in `subscriptions` (already stored server-side); only new purchases route through v2. No DB migration needed.
- **Operating procedure for ending the launch.** When the window closes: flip `launchOfferActive = false` in `upgrade-modal.ts`, raise the IAP tier to $9.99 USD in **App Store Connect** (In-App Purchase → `stepovr_pro_lifetime_v2` → Pricing → Tier 10) and **Google Play Console** (Monetize → In-app products → `stepovr_pro_lifetime_v2` → Manage prices → $9.99 default template), bump VERSION + ship. Re-align the hardcoded `'$4.99'` fallback in `iap.service.ts` to `'$9.99'` in the same release so dev mode reflects the new baseline.

Behavior change: paywall conversion will skew higher (lower price + visible discount), but per-convert revenue drops ~67% vs. $14.99 — net depends on volume × elasticity. Track `paywall_purchase_completed` rate against the prior baseline to validate.

## [0.10.0.96] - 2026-05-17

### Fixed — 2-Player lobby bottom-nav restored + Leave/Back pill correctness

The 2-player game lobby (`app-setup`) lost its bottom-nav on May 12 when `/game` was lifted out of the shell to fix a notch double-padding bug. Players naming themselves and picking a kick-off no longer had a way to jump back to Today, Home, Pro, or Leaderboard without abandoning the form. Today's earlier top-bar refactor (v0.10.0.95) also shipped with **swapped click handlers**: the red "Leave" pill was calling `endGame()` (finalize → results) and the safe "Back" pill was calling `leaveGame()` (abandon → home), so the labels, colors, and confirm-modal copy all disagreed with the actual behavior. Both fixed in one branch:

- **`app.routes.ts`.** `/game` moves back inside `shell.children` alongside `/online-game`. The lobby now renders inside the shell again so the bottom-nav strip is present on `setup`. The notch isn't double-padded because `.game-shell` drops its own `pt-safe pb-safe` — `shell-main` already adds `env(safe-area-inset-top)` when the top-nav is hidden, and `--bottom-nav-reserve` for the nav strip. `min-h-screen` → `min-h-full` for the same reason: the shell sizes the scroll container, the game just fills it.
- **`game.ts`.** Injects `ShellUiService` and registers an `effect()` that sets `hideBottomNav` to `true` for every phase except `setup` — so the bottom-nav stays visible on the lobby and disappears the instant the player kicks off into loading / board / question / result / finished. `ngOnDestroy` resets `hideBottomNav` to `false` so routes navigated to after the game don't inherit a leaked hidden state.
- **`game.html` click-handler swap (v0.10.0.95 regression).** `.game-leave-btn` (red, left, "Leave") now calls `leaveGame()` and fires the `showLeaveModal` ("Walk off the pitch?" → routes home without saving). `.game-end-btn` (default fg, right, "Back") now calls `endGame()` and fires the `showEndGameModal` ("End the game now and see final scores?" → `store.endGame()` → finalize and route to results). Labels, colors, aria-labels, and confirm-modal copy now all describe the same behavior.
- **`game.html` phase-gating.** Both top-bar pills are now gated to `phase === 'board'` only. Showing the red destructive "Leave" pill on the `setup` lobby was nonsensical (there's no in-progress match to abandon yet — bottom-nav handles navigation now) and showing it on `loading` / `result` between rounds was redundant chrome. Question and finished phases continue to own their own exit affordances.

Behavior: lobby gets bottom-nav back; pills behave exactly as their colors and labels promise; no other phases affected.

## [0.10.0.95] - 2026-05-17

### Changed — 2-Player game: colocated exit controls in the top bar

The board's small ✕ "end game" button hidden in the score-bar's VS divider has been promoted up to the game-shell top bar, next to the existing leave pill, so both ways out of an in-progress board sit side-by-side as one consistent control group. The leave pill is now styled with a red/danger surface (`--color-error-surface` / `--color-error-light`) to make the destructive nature of abandoning the session unmistakable; the safe "finalize-and-see-results" action sits on the right, labeled **Back** in plain text instead of a glyph that requires interpretation:

- **`game.html` top-bar.** Two pills: left `game-leave-btn` ("Leave", red, shown on `setup` / `loading` / `board` / `result`), right `game-end-btn` ("Back", glass chrome, shown only on `board` since finalizing requires an active scoreboard). Question and finished phases own their own chrome and remain untouched.
- **End-game flow lifted to `GameComponent`.** `showEndGameModal`, `endGame()`, and `onEndGameConfirm()` move from `BoardComponent` up to the shell that now owns the trigger. The board no longer needs to depend on `ConfirmModalComponent`; that import + the `signal`/`endGame` plumbing are removed (`board.ts`, `board.html`).
- **`board.css` cleanup.** Drops `.board-end-btn` rules and the `flex-col` / `padding-top` / `gap` from `.board-vs-divider` that previously made room for the ✕; the VS hex coin now centers cleanly in the divider with no leftover whitespace.
- **`game.css` chrome.** `.game-back-btn` is renamed to `.game-leave-btn` and re-skinned with the destructive token palette; a new `.game-end-btn` mirrors the original glass styling on the right side, both pushed beneath the safe-area / Dynamic Island.
- **Copy.** `leaveGameShort` drops the "← " arrow (it no longer pretends to be a back affordance — the red color tells that story now); new `backLabel: 'Back'` for the relocated end-game button. Confirmation copy + aria labels are unchanged.
- **Final pass — iOS-native flat nav-bar pattern.** The chunky glass-pill containers (red surface on Leave, glass surface on Back) were pulling the chrome forward and breaking the "deliberate silence" the design system asks for on idle surfaces. They've been stripped to flat text buttons — same pattern Apple Mail / Music / Notes use for top-bar nav: container is `transparent`, no `box-shadow`, no `backdrop-filter`. Color is the sole signal between destructive and safe (`--color-error-light` red text for Leave, `--color-fg` for Back), with identical typography (`text-base font-medium`, same letter-spacing) so the eye reads them as one paired nav strip even though they sit at opposite safe-area corners. Tap targets preserved (`min-h-[44px]`, `px-4`) but the visual footprint drops by roughly 60% so the score bar below it becomes the visual anchor it should be. Active state uses `opacity: 0.55` for tactile feedback — no scale transforms that would jank the compositor. The `--color-error-light` text holds at 7.1:1 contrast against `#131313`, well past WCAG AA for ≥14px text.

Behavior is identical: Leave still routes to `/` without saving, Back still calls `store.endGame()` after confirm. This is a chrome / IA change only, not a flow change.

## [0.10.0.94] - 2026-05-17

### Added — Team crests on 2-Player GUESS_SCORE match card

The 2-Player board's "Guess the Score" question screen now renders each team's real crest in the match-meta card (in `.so-bg__crest`) instead of the generic placeholder, reusing the existing LOGO_QUIZ pool as the crest source — no separate asset pipeline. Pure auto-inference, zero alias maintenance:

- **New backend endpoint `GET /api/logo-quiz/team-logos`** (`backend/src/logo-quiz/logo-quiz.controller.ts` + `logo-quiz.service.ts`). Returns `[{name, image_url}]` for every LOGO_QUIZ row, using `meta.original_image_url` (the un-obscured crest) — not the obscured `image_url` shown during play. Public endpoint (same sensitivity profile as `/api/logo-quiz/teams`), Redis-cached for 1h, invalidated alongside the existing team-names / anon-pool caches when LOGO_QUIZ rows are reseeded.
- **New frontend resolver `TeamLogosService`** (`frontend/src/app/core/team-logos.service.ts`). Lazy-loads the team-logo list once per app session (shared via `LogoQuizApiService.getTeamLogos()` + `shareReplay(1)`) and exposes a synchronous `resolveCrest(teamName)`. Matching auto-infers across both pool and LLM naming variations via two progressive stages: (1) strict — lowercase + NFD + alnum-only, mirroring `LogoQuizService.fuzzyMatch` so behavior is consistent with how Logo Quiz already validates answers; (2) loose — same, after dropping common football affix tokens (FC, CF, AFC, AC, SC, CD, BK, SK, FK, FSV, SV, RCD, UD, CP, AS, SS, US). Together they handle "Real Madrid CF" ↔ "Real Madrid", "AC Milan" ↔ "Milan", diacritic/punctuation/casing drift, and similar — without any hand-maintained alias list. Missing matches degrade gracefully to the existing placeholder; future LOGO_QUIZ pool growth automatically extends crest coverage.
- **2-Player question wrapper now enriches GUESS_SCORE `match_meta`** (`frontend/src/app/features/question/question.ts`). `matchMetaFromMeta` looks the home + away team names up through `TeamLogosService` and stamps `home_crest_url` / `away_crest_url` into the meta the body receives. Reads the resolver's `loaded` signal inside the `questionData` computed so the crest appears reactively on first question render even if the team-logo HTTP call lands after the first paint — no imperative refresh path, no flicker. `<so-body-guess-score>` already had crest+placeholder branches; no template changes there.

Scope is intentionally the 2-Player board for v1; the same `match_meta` enrichment hook can be extended to Solo's GUESS_SCORE surface in a follow-up by routing Solo's match-meta builder through `TeamLogosService` the same way.

## [0.10.0.93] - 2026-05-17

### Fixed — Solo Ranked + Logo Quiz: typed answers lost to timer race

Reported case: solo ranked question `c9a2034c-…` (`"Which team did Wigan Athletic famously defeat in the 2013 FA Cup Final?"`, `correct_answer: "Manchester City"`) — user typed "Manchester City", DB recorded `correct: false, timed_out: true`. Root cause: when the client-side timer fired at the same moment the user tapped Submit, the timer-expiry handler raced ahead, posting the bare `'TIMEOUT'` sentinel to the server and discarding the typed text. The fuzzy validator was never invoked. Logo Quiz had the same latent bug.

- **Frontend auto-submit on timer expiry (solo + logo-quiz).** `submitTimeout`/`onTimeout` now read the user's typed text from a new `typedAnswer` signal and submit *that* string instead of the bare `'TIMEOUT'` sentinel when the input is non-empty. New `typedAnswerChanged` output on `<app-game-question>` bubbles up from `body-classic`, `body-logo` (existing `queryChange` re-purposed), and `body-player-id` (new `queryChange` output added). `submitTimeout` and logo-quiz `onTimeout` also early-return when a submit is already in flight, so the timer interval firing on the next tick cannot pre-empt the user's submission.
- **Anon-mode logo quiz validates regardless of timeout flag.** `applyAnonAnswer` in the local-only anon pipeline now fuzzy-matches the user's text even when the timer fired. No anti-cheat surface here (no server, no ELO), so the only question is "did they type the right thing?" — and a near-miss timer race shouldn't say "Wrong!" for a typed-in-time correct answer.
- **Server grace bumped: solo `+2s → +3s`, logo quiz `MAX_THINK_MS 32s → 33s`.** Mobile cellular RTT jitter (1.2s+) was pushing the server-measured `elapsed` past the prior grace on otherwise-on-time submissions. The new ceiling absorbs the jitter without weakening the anti-cheat enforcement that kicks in well beyond the timer.

**Anti-cheat preserved.** The server still short-circuits the validator when `timed_out=true` (whether claimed by the client within the grace, or force-set by C3 server-side enforcement past the grace). A tampered client that delays submission past the grace still gets `correct=false`. The frontend fix is sufficient because the client *now* sends the real answer string instead of `'TIMEOUT'` — so the legitimate "typed in time, race on the last tick" case is resolved before the request even leaves the device.

No DB migration. No new telemetry fields. Compatible with existing `elo_history` rows (the new code only changes how the *string payload* `answer` is constructed before being posted).

## [0.10.0.92] - 2026-05-17

### Fixed — Dead vertical scroll on question screens (2-Player, Solo, Duel, Logo Quiz, Daily)

Every screen wrapped by `<so-question-chrome>` scrolled past its viewport with empty space at the bottom — the user noticed it on 2-Player question screens, but the same pattern existed across all five game modes. Two root causes:

- **Stacked `min-height: 100dvh`** — `frontend/src/app/shared/question-chrome/question-chrome/question-chrome.component.scss` declared `min-height: 100dvh` on both `:host` and `.qc`. Every consumer already mounts the chrome inside a parent that owns the viewport height (`.game-shell` in `game.html`, `.shell-main` in `shell.css`, the `<div class="min-h-screen pt-safe pb-safe …">` root in `duel-play.html`, etc.) AND adds safe-area padding via `pt-safe`/`pb-safe` or `env(safe-area-inset-top/bottom)`. With `box-sizing: border-box`, that padding is reserved INSIDE the parent's `100vh` floor, leaving the available content box at `100vh − safeTop − safeBottom`. Forcing the chrome to be a full `100dvh` inside that smaller box bloated the document by `safeTop + safeBottom` (~81px on a notched iPhone) — the "extra padding" the user observed. Dropped the `min-height: 100dvh` on `:host` and `.qc`; the chrome now sizes to its content and the parent's existing full-viewport container carries the visual fill.
- **Double body padding** — `.qc__body` declared `padding: 16px 16px 16px` while the projected body (`<app-game-question>`'s `.gq` in `frontend/src/app/shared/game-question/game-question.css`) declared `padding: 1rem` of its own. Stacked, the question content was inset by 32px on every side — compressed horizontally and pushed vertically. Removed the chrome-side padding; `.gq` now owns its own 16px padding, which also re-aligns the question body with the chrome's header (`.qc__header` at `padding: 12px 16px 6px`) and footer-row (`margin: 12px 16px 0`) horizontal axis.
- Also removed the now-redundant `min-height: 100%` on `.gq` — it was anchored to the chrome's now-removed `100dvh` and would resolve to `0` against the chrome's natural-height parent without it.

No template changes — the fix is purely CSS in two files. All five game modes (`/game`, `/solo`, `/duel/:id`, `/logo-quiz`, `/daily`) inherit the fix without per-mode work because they share the same chrome.

## [0.10.0.91] - 2026-05-17

### Fixed — Solo Ranked: too many pre-1990s questions at low ELO

Users reported that solo ranked at low ELO surfaced too many deep-historical cup-final questions (e.g. 1958 World Cup winner, 1974 European Cup top scorer). Two coordinated changes:

- **Generation prompts are now difficulty-aware.** `backend/src/questions/diversity/diversity-dimensions.config.ts` adds `YEAR_RANGES_BY_DIFFICULTY` — EASY constrains to **2000+** only, MEDIUM to **1990+** only, HARD/EXPERT keep the full historical range. `pickConstraints` / `getExplicitConstraintsWithMeta` / `getExplicitConstraints` now take an optional `difficulty?: Difficulty`. Threaded through every category generator (`history`, `top5`, `guess-score`, `player-id`, `higher-or-lower`, `gossip`, `geography`) via the new `GeneratorOptions.targetDifficulty`. `QuestionsService.generateOne` auto-fills `targetDifficulty` from the requested slot's difficulty, and `SoloQuestionGenerator` passes the resolved difficulty into the diversity hints. GUESS_SCORE / TOP_5 decade buckets are also tier-gated.
- **Difficulty scorer now applies a modern-era floor.** `MODERN_ERA_EASY_FLOOR_YEARS=26` (events before 2000) and `MODERN_ERA_HARD_FLOOR_YEARS=36` (events before 1990) in `difficulty-scoring.config.ts`. `applyModernEraFloor()` in `difficulty-scorer.service.ts` promotes the dynamic difficulty after the raw-score map: pre-2000 events cannot resolve to EASY, and pre-1990 HISTORY/TOP_5 events promote to at least HARD. Guarded by `Number.isFinite(event_year)` so legacy rows with missing `event_year` are unaffected at score-time (those are fixed by the backfill below).
- **New `backend/scripts/backfill-event-year.ts`** — pages through `question_pool`, infers `event_year` from the question text via regex (`/\b(19[5-9]\d|20\d{2})\b/`, picks the latest match), and writes it back into `question.difficulty_factors.event_year`. Dry-run by default; `--apply` to persist; `--category=HISTORY` to scope.
- **New `backend/scripts/era-distribution-stats.ts`** — prints `<1990 / 1990s / 2000s / 2010s / 2020s / unknown` counts per `(category, difficulty)` slot for before/after recalibration sanity-checks.
- **Recalibration sweep** — after the code merges, run `backfill-event-year.ts --apply` then `migrate-question-pool-difficulty.ts --apply` (existing script, no change). All in-pool questions get re-scored against the new floor; pre-1990 EASY/MEDIUM rows automatically migrate to HARD/EXPERT.
- **Tests** — new specs at `difficulty-scorer.service.spec.ts` (7 cases covering recent/pre-2000/pre-1990 era floor) and `constraint-builder.spec.ts` (5 cases covering 300-sample distribution checks per difficulty tier).

## [0.10.0.90] - 2026-05-16

### Fixed — `{code: 'UNIMPLEMENTED'}` analytics spam in Xcode logs

`AnalyticsService` (`frontend/src/app/core/analytics.service.ts`) guarded plugin calls with `Capacitor.isNativePlatform()` only. When the native bridge's plugin registry was out-of-sync with the JS bundle's `registerPlugin` registry (typically a TestFlight build shipped without a fresh `npx cap sync ios` + rebuild), Capacitor's plugin proxy silently fell through to the web shim. The web shim's `resetAnalyticsData()` throws `CapacitorException{code:'UNIMPLEMENTED', message:'Not implemented on web.'}`, which `fireAndForget` caught and surfaced as `console.warn` lines visible in Xcode — once on every login (`identify`) and again on every logout (`reset`). Same root cause as the documented `FirebaseMessaging` UNIMPLEMENTED pattern at `app.ts:75-80`.

- Added `canDispatch()` helper that combines `Capacitor.isNativePlatform()` with `Capacitor.isPluginAvailable('FirebaseAnalytics')`. On iOS, `isPluginAvailable` returns `true` only when the native pluginHeader is registered (`@capacitor/core/dist/index.js:178` adds the current platform to `plugin.platforms` only when `pluginHeader` is present), so the guard correctly distinguishes "native plugin wired" from "only web fallback registered".
- Single warn-once-per-session log emits when the guard trips, with platform-aware copy (`Capacitor.getPlatform()`) so the suggested fix command (`npx cap sync ios|android`) matches reality on each platform.
- All three public methods (`track`, `identify`, `reset`) route through `canDispatch()` instead of the bare `isNativePlatform()` check.

## [0.10.0.89] - 2026-05-16

### Changed — Unified endscreen across Logo Quiz Solo, Solo Ranked, Duel, and 2-Player

All four active modes now share `<app-endscreen-scoreboard>` at `frontend/src/app/shared/endscreen-scoreboard/` — Direction A "Stadium Scoreboard" from the design bundle. Replaces four bespoke inline finished-state templates that drifted apart over time. The redesign fixes the `+0` ELO rendering green like a win, surfaces walkover state for abandoned duels, animates ELO/score tickers, and adds verdict commentary (`Comfortable.` / `Edged it.` / `Tough lesson.` / `Held the line.` / `Promoted.` / `Walkover.`) per outcome.

- **`frontend/src/app/shared/endscreen-scoreboard/*`** — new shared component (8 files: scoreboard, tier-rail, feature-block, confetti, types, outcome helper). Standalone, OnPush, `prefers-reduced-motion` aware.
- **Logo Quiz Solo / Solo Ranked** — replaced finished-state templates; added session timer + `justPromotedTo` / `justDemotedTo` tier-change signals that piggyback on the existing `TierPromotionService.show()` call site so the new ribbon and the existing tier-up modal fire together. Anonymous Logo Quiz still hides the ELO tape gracefully.
- **Duel** — `duelOutcome` / `duelWalkoverSide` / `endConfig` computeds; reads new `abandonedBy` / `myEloBefore` / `myEloAfter` / `opponentEloAfter` fields from the public game view. Feature block stays `{ kind: 'none' }` in v1 (pace-graph wiring deferred).
- **Results (2-Player local)** — entire template body replaced with the scoreboard; players hydrated with a neutral `getEloTier(1000)` since the local board game has no ranked ELO.
- **Backend `duel_games`** (`supabase/migrations/20260516105936_duel_endscreen_fields.sql`) — added `abandoned_by`, `host_elo_before` / `host_elo_after`, `guest_elo_before` / `guest_elo_after`. `DuelQuestionResult` JSONB rows now also carry `host_answer_ms` / `guest_answer_ms` (no schema change needed; per-round timing lives on the existing JSONB column).
- **`backend/src/duel/duel.service.ts`** — every abandon path writes `abandoned_by`; `submitAnswer` / `advanceTimedOutQuestion` write per-round timing; `finalizeDuelGame` snapshots both players' ELO via new `writeEndscreenEloSnapshot()` (honest snapshot — duel itself doesn't move ELO yet, so before==after for normal outcomes; forfeit path reconstructs pre-penalty before from elo+penalty).
- **`backend/src/duel/duel.types.ts` + `frontend/src/app/features/duel/duel-api.service.ts`** — mirrored the new fields on `DuelPublicView` and `DuelQuestionResult` so the store and component get them typed.

Feature-block bottom slot intentionally hidden (`kind: 'none'`) across all modes for v1 — hot-category / quest / weekly-arc / pace-graph all require data sources that aren't exposed yet. Follow-up PR will wire them when the underlying counters land.

## [0.10.0.88] - 2026-05-13

### Added — Public account-deletion landing page for Play Store data-safety form

Play Store data-safety questionnaire requires a publicly-accessible URL where users can read how to request account + data deletion without needing to install the app. The in-app flow at `settings-sheet.ts:130` (`DELETE /api/profile/account` → cascades through Supabase auth + storage) already exists, but the web URL field on the Play form needs a real page behind it — generic privacy policy pages get rejected.

- **`frontend/src/app/features/legal/delete-account.{ts,html}`** — new public page at `/delete-account` documenting the in-app flow (cog → Settings → Delete Account), an email fallback to `mkaparos95@gmail.com` for users without app access, the precise data deleted (auth record, profile, ELO history, match history, FCM tokens, avatar storage) and retained (anonymised aggregates, Firebase Analytics up to 14 months, AdMob impressions, Apple/Google purchase records ~7 years), and a subscription-cancellation reminder since deleting the account does not cancel Apple/Google billing.
- **`frontend/src/app/app.routes.ts`** — registered the route in both `fullRoutes` (native + companion-app builds) and `landingRoutes` (Vercel `landingMode` build) so the URL resolves regardless of which bundle Vercel ships.
- **`frontend/src/app/features/legal/privacy.html`** — section 8 ("Right to Erasure") now cross-links to `/delete-account` so the chain Store-listing → Privacy Policy → Account Deletion that Play reviewers follow is intact.

Page reuses `LobbyHeaderComponent` + `legal.css` to match the existing Privacy / Terms surfaces — same back-button affordance and typography. URL to enter in the Play console data-safety form is `https://football-quizball.vercel.app/delete-account`.

## [0.10.0.87] - 2026-05-13

### Fixed — Geography generator produced trivially-inferable "country of <club>'s stadium" questions

Audit found 83 of 391 (~21%) pooled `GEOGRAPHY` rows matched the pattern "In which country is the stadium of <famous club>?" — a player who recognizes the club can answer in under a second. The generator was structurally inviting the shape: `GEOGRAPHY_ENTITY_TYPES` listed `"country where a specific club is located"`, `GEOGRAPHY_QUESTION_PATTERNS` listed the bare `"In which country is..."`, and the system prompt told the model to vary across both.

- **`backend/src/questions/diversity/prompt-helpers.ts`** — added `getNonInferableAnswerInstruction()`. Hard-bans country/league/continent of a named club, continent of well-known national teams, and nationality of universally-known players. Includes a "can a fan answer this in under one second" self-check and lists allowed alternatives (city of stadium, opening year, capacity, architect, born-vs-represented allegiance, unusual geography facts).
- **`backend/src/questions/diversity-hints.ts`** — re-exported the new helper.
- **`backend/src/questions/generators/geography.generator.ts`** — wired the instruction into both `generate()` and `generateBatch()` system prompts. Batch prompt's variety guidance updated so country-questions explicitly must NOT be inferable from a named club.
- **`backend/src/questions/diversity/diversity-dimensions.config.ts`** — removed `"country where a specific club is located"` and `"stadium capacity or location fact"` from `GEOGRAPHY_ENTITY_TYPES`; replaced with unusual stadium facts, allegiance-switch players, first-time qualifiers, host city of a final. Rewrote `GEOGRAPHY_QUESTION_PATTERNS` to drop the bare `"In which country is..."` and `"Which club is based in..."` shapes; new patterns ask for city, stadium name, opening year, host nation/confederation, or born-vs-represented allegiance.
- **`backend/scripts/delete-inferable-geography.ts`** — new manual cleanup script for the 83 existing bad rows. Dry-run by default (`npx ts-node backend/scripts/delete-inferable-geography.ts`), `--apply` to delete, `--json` for machine-readable output. Matches the same regex used in the audit query.

Defect lives at the question-quality layer (the bad questions are factually correct, properly tagged, schema-valid), so no validator catches them — fix has to be in the prompt-level anti-pattern rules. The cleanup script is a one-shot for known-bad existing data, not an ongoing gate.

## [0.10.0.86] - 2026-05-13

### Changed — DB hygiene cleanup + Daily Records writers wired (matview was orphaned)

Audit of the 38-table `public` schema found `solo_session_summaries` + `records_current` matview + `refresh_records_current()` function created on 2026-04-18 for a Daily Records feature, but **zero writers** in the application layer — schema shipped, code didn't. This change fixes the gap and lands a separate hygiene migration for the security advisor's critical RLS findings.

- **`supabase/migrations/20260622000000_db_hygiene_cleanup.sql`** — applied to prod via MCP `apply_migration`. Drops dead `kofi_donation_rewards` (zero rows, zero code refs); drops the duplicate `user_news_progress_user_question_unique` constraint (identical to PK); splits the cmd=ALL "service role" policies on `user_mode_stats` and `user_question_history` into INSERT/UPDATE/DELETE-only (eliminates SELECT overlap flagged by `multiple_permissive_policies` advisor); enables RLS on `achievements`, `competition_metadata`, `news_rounds` (public-read), `admin_error_logs`, `admin_audit_log`, `scheduled_job_runs` (service-role only). Clears all 7 `rls_disabled` critical advisor findings and all 12 `multiple_permissive_policies` warnings.
- **`backend/src/supabase/supabase.service.ts`** — new `insertSoloSessionSummary()` helper. Skips when `questions_answered <= 0` so the matview's accuracy CTEs never see zero-divide rows.
- **`backend/src/solo/solo.service.ts`** + **`backend/src/common/interfaces/solo.interface.ts`** — `SoloSession` gains a `maxStreak` field that bumps whenever `consecutiveCorrect` peaks. `endSession()` fire-and-forwards a `mode='solo'` summary row.
- **`backend/src/logo-quiz/logo-quiz.controller.ts`** + **`backend/src/logo-quiz/logo-quiz.service.ts`** — `/api/logo-quiz/check-achievements` body extended with `session_answered` + `session_elo_delta`. Service writes a `mode='logo_solo'` summary row (the matview's `streak_king` CTE filters `mode='solo'` only, so `max_streak: 0` for logo_solo is intentional).
- **`frontend/src/app/core/logo-quiz-api.service.ts`** + **`frontend/src/app/features/logo-quiz/logo-quiz.ts`** — `checkAchievements()` now forwards `questionsAnswered()` and `eloDelta()` on session end.
- **`backend/src/records/records.module.ts`** + **`backend/src/records/records-refresh.service.ts`** — new module + `@Cron(EVERY_5_MINUTES)` job that calls `refresh_records_current()`. Wrapped in try/catch so the cron never throws on either `{error}` responses or raw network rejections. Wired into `AppModule`.
- **Tests:** 11 new tests across 3 specs (`insert-solo-session-summary.spec.ts`, `records-refresh.service.spec.ts`, `check-achievements-summary.spec.ts`). The records-refresh "rejects" test caught a real bug — original implementation only handled `{error}` responses, not raw rejections — and drove the try/catch fix.

Out of scope (follow-ups): logo-quiz frontend doesn't track per-session max streak today, so `logo_solo` rows persist `max_streak: 0`. If `@Cron` ever runs on N>1 backend instances, multiple `REFRESH MATERIALIZED VIEW CONCURRENTLY` calls serialize via lock — wrap the RPC in `pg_try_advisory_lock` when scaling. Pre-existing `_phase2c_id_remapping` auto-drop already scheduled for 2026-05-20.

## [0.10.0.85] - 2026-05-13

### Changed — News mode prompt: filter for intriguing, educational facts instead of generating from every headline

The news question generator previously asked the LLM for "1 question per headline, skip only when unanswerable", producing tautological questions like `Headline: "Haaland scores hat-trick in City win"` → `"Who scored a hat-trick for City?"` — answerable verbatim from the headline. The fix inverts the default: skip by default, generate only when the headline carries a teachable contextual fact.

- **`backend/src/news/news-question.generator.ts`** — rewrote the system prompt with three structural changes. (1) **Intrigue filter**: explicit list of qualifying angles (records broken, firsts, surprises, returns, milestones, transfers with non-obvious context, stat oddities) plus an explicit skip list (routine match reports, generic injury updates, schedule announcements, opinion previews). (2) **Tautology ban**: examples of bad vs good question shapes — "Who scored for X?" rejected when the headline already names the scorer; "X's hat-trick made him the fastest to 100 PL goals — in how many apps?" preferred. (3) **Educational explanation**: the `explanation` field must add new context (why the fact matters, what record it touches, what the precedent was), not restate the answer. User prompt reframed from "generate questions from these headlines" to "decide whether each headline carries an intriguing fact, skip the routine ones — fewer strong questions beat a full batch of weak ones".

Downstream pipeline already tolerates smaller batches: `NewsService.ingestNews()` warns at `< 5` questions but still creates the round. No schema or downstream changes required.

## [0.10.0.84] - 2026-05-13

### Changed — Upgrade modal Pro benefits rail: sharper copy, split pre-purchase vs. success states

Rewrote the benefit labels in `upgrade-modal.ts` to drop filler ("Premium"), align "free-tier cap" framing across all gated items, and reframe the analytics line as an action (`Replay every match with analytics`) instead of a feature stack. The pricing state and the post-purchase success state previously shared one list — they now use two: `contextFeatures` keeps the sharp `(free: N)` loss-aversion framing for the sell, while a new `successFeatures` celebrates with already-won verbs (`unlocked`, `no limits`, `yours`).

- **`frontend/src/app/shared/upgrade-modal/upgrade-modal.ts`** — `contextFeatures()` now returns `{ label, gold?, wide? }`. Default list: `All 1,000+ Club Logos` (gold) / `Unlimited Duels & Battle Royale` / `100-match history (free: 10)` / `Unlimited online matches (free: 2)` / `Replay every match with analytics` / `Ad-free, forever` / `Every future mode included` (wide). Duel and battle-royale contexts: `vs 10` → `free: 10`, `1000+ Premium Logos` → `All 1,000+ Club Logos`, `Post-match question review` → `Replay every match with analytics`. New `successFeatures` getter returns the post-purchase celebration list (no comparisons, win-framed).
- **`frontend/src/app/shared/upgrade-modal/upgrade-modal.html`** — success rail binds to `successFeatures`; pricing rail keeps `contextFeatures`. Both rails bind `[class.feature--wide]="f.wide"` on the feature `<li>`.
- **`frontend/src/app/shared/upgrade-modal/upgrade-modal.css`** — added `.feature--wide { grid-column: 1 / -1; }`. Rail layout tuned (single-column with denser gap) so the 7-item default reads as a clean stacked list.

Why: pre-existing copy mixed comparison framing (`vs 10`, which reads as a competitor) with feature-stack framing (`Post-match review + Analytics`). Free-tier numbers now use a single explicit pattern (`free: N`), and benefit-led verbs replace feature listings. Item 7 was previously two ideas (`Ad-free, all future modes`) jammed into one row; splitting them lets each promise stand on its own. Splitting pre-purchase vs. success lists fixes the tonal mismatch where `(free: 10)` rendered on the "Welcome to the Arena" celebration screen — that state now reads as a win, not a comparison.

## [0.10.0.83] - 2026-05-12

### Fixed — Logo-quiz free-tier ELO clamped to a meaningless 15-point band

Non-pro users' `logo_quiz_elo` was clamped after every answer to `get_free_logo_cutoff()` (≈515 in current data). Combined with the player floor of 500 enforced in `EloService.applyChange`, free users were squeezed into the band `[500, 515]` — the rank chip never moved, no tier progression was visible, and the "mastery" upsell modal fired on the first correct answer instead of when it was earned. The cap was originally intended as a content paywall but accidentally became a rating paywall; the content gate (`question_elo ≤ cutoff` filter in `getQuestion`) was already doing the legitimate paywall work on its own.

- **`backend/src/logo-quiz/logo-quiz.service.ts`** — deleted the `if (!isPro)` clamp in `submitAnswer` and dropped `elo_capped` from the response payload. Free users' ELO now climbs naturally based on the standard ELO math. Math sanity-check: against the 401–515 question_elo range of the free pool, an 80%-accuracy player plateaus around 740, a 90%-accuracy player around 880, a perfect player around 1300 — no runaway to Challenger possible.
- **`backend/src/logo-quiz/logo-quiz.types.ts`** + **`frontend/src/app/core/logo-quiz-api.service.ts`** — marked the `elo_capped` field `@deprecated`. Kept the optional field for one release so any in-flight FE caches don't choke; never set true going forward.
- **`frontend/src/app/features/logo-quiz/logo-quiz.ts`** — replaced the `elo_capped` modal trigger with a first-tier-up detection using `getEloTier`. The mastery upsell now fires once when a non-pro user crosses from Sunday League (<750 ELO) into Academy (≥750). Reused the existing `logo_mastery_upsell_dismissed` localStorage key — shared dismiss flag covers standard + hardcore modes.
- **`frontend/src/app/features/logo-quiz/logo-quiz.html`** — refreshed modal copy from "You've mastered the free logos" to "You've outgrown the free pool" to match the new earned-tier-up trigger semantics.

Content gate (`question_elo ≤ cutoff` filter in `getQuestion`) is unchanged — non-pro users still see only the 100 easiest logos. Pro unlocks more logos AND more headroom (no rating ceiling).

## [0.10.0.82] - 2026-05-12

### Fixed — Logo quiz solo: `logo_answer_unbound_question` 400 after a long reveal pause

Users who paused on the reveal screen (phone locked, scrolled away, app backgrounded) for more than ~2 minutes were unable to submit the next question — every tap on Submit returned a 400 with `Question not served to this user or session expired`, and the client had no escape path because the binding check rejects before the server-timeout branch can score the answer.

Root cause: `LogoQuizService.SERVED_KEY_TTL_SEC` was 120s under the assumption that `markServed()` ran when the question was shown to the user. The frontend prefetch flow (`logo-quiz.ts → prefetchNextQuestion()`) breaks that assumption — it fires `GET /question` (and therefore `markServed` for Q_next) *while the user is still on the reveal of Q_current*. The 120s clock would then expire before the user ever saw Q_next.

- **`backend/src/logo-quiz/logo-quiz.service.ts`** — raised `SERVED_KEY_TTL_SEC` from 120s to 1800s (30 min). The new window covers prefetch + reveal idle + app backgrounding + the 30s active timer with comfortable headroom, while still bounding the replay window to a single realistic session pause. The Redis key is still deleted on first successful submission, so double-scoring protection is unchanged.

No client change needed — the bug was a purely server-side TTL miscalibration.

## [0.10.0.81] - 2026-05-12

### Fixed — Logo-quiz duplicate teams across domestic-league and country-clubs buckets

Sixteen teams were double-listed in `footy-logos.json`: once in their domestic-league section with the official-prefix slug (e.g. `sl-benfica`, `tsg-hoffenheim`, `fc-nantes`) and once in the country-clubs section with a bare slug (e.g. `benfica`, `hoffenheim`, `nantes`). Each duplicate had its own `question_pool` rows (EASY + HARD), so the same club could be served as two different questions with different erasures and metadata. User-flagged via the SL Benfica / Benfica pair.

Kept the domestic-league slug in every case (canonical official prefix) and dropped the country-clubs duplicate.

- **`footy-logos.json`** — removed 16 duplicate entries from the country-clubs buckets: `amorebieta`, `annecy`, `arouca`, `avai`, `benfica`, `casa-pia-ac`, `catanzaro`, `famalicao`, `farense`, `hoffenheim`, `internacional`, `monza`, `nantes`, `suditrol`, `toulouse`, `vizela`. Total entries 1650 → 1634.
- **`supabase/migrations/20260512163800_dedupe_logo_quiz_country_clubs_duplicates.sql`** — deletes the matching 32 `question_pool` rows (16 slugs × EASY/HARD). FK impact: `blitz_user_seen_questions.question_id` CASCADEs, `elo_history.question_id` is `SET NULL` so prior ELO history rows are preserved without dangling references. Applied to prod via MCP `apply_migration` against project `npwneqworgyclzaofuln` before this commit.

Verified the 16 kept slugs (`sl-benfica`, `tsg-hoffenheim`, …) all still have their EASY+HARD rows in `question_pool` after the delete. Look-alikes that are NOT duplicates and were intentionally left alone: `psv-eindhoven` vs `fc-eindhoven`, `club-libertad` (Paraguay) vs `libertad-fc` (Ecuador), `logrones` vs `ud-logrones`, `ourense-cf` vs `ud-ourense`, `rangers` (Scottish) vs `fc-rangers` (Andorran), `vitoria` (EC Vitória) vs `vitoria-sc` (Vitória de Guimarães).

Redis `logo:team_names` cache (1h TTL) was not invalidated from the migration; the dropped names will fade from the searchable team list within the hour, and each one has a domestic-league twin still in the pool so search still resolves the team.

## [0.10.0.80] - 2026-05-12

### Fixed — Daily-streak chip vanished after a session

The flame chip in the top-nav was mis-wired. Its aria-label / title / route all advertise a daily-login streak (`'-day streak'`, `routerLink="/daily"`), but the binding was `ProfileStore.correctStreak` — a count of consecutive correct **solo** answers derived from `elo_history` filtered to `mode='solo'` (`SupabaseService.getCorrectStreak`). One wrong solo answer (or finishing in a non-solo mode whose last solo row was wrong) zeroed it, so the chip disappeared right after a session.

The real daily streak — `profiles.current_daily_streak`, maintained by `SupabaseService.updateDailyStreak` and incremented at session end by every mode (solo / logo-quiz / blitz / duel / battle-royale / mayhem / match-history) — was already on the wire inside `/api/solo/profile/:userId`. The frontend just wasn't reading it.

- **`frontend/src/app/core/solo-api.service.ts`** — added `current_daily_streak?: number` to `LeaderboardEntry` so the field stops being silently dropped at the type boundary.
- **`frontend/src/app/core/profile-store.service.ts`** — added `dailyStreak = computed(() => this.profile()?.current_daily_streak ?? 0)`.
- **`frontend/src/app/shared/top-nav/top-nav.ts`** — rebound the chip from `store.correctStreak()` to `store.dailyStreak()`. The aria-label, title, and `/daily` route now match the data.

Net effect: finishing a session now grows the chip (or holds it steady if already counted today), never zeroes it. Skipping a full calendar day still resets to 1 on the next session, as designed.

## [0.10.0.79] - 2026-05-12

### Fixed — `/notifications` and `/game` double-padded the notch + duplicate walk-off buttons

Two defects surfaced in the same audit — both rooted in the shell wrapping routes that have their own chrome.

- **`frontend/src/app/app.routes.ts`** — lifted `/game` and `/notifications` OUT of the shell's children. The shell adds `padding-top: env(safe-area-inset-top, 0px)` to `.shell-main` whenever its top-nav is hidden (in-game phases, notifications). `<app-lobby-header>` already adds the same inset (`lobby-header.css:6`), and `<game-shell>` already uses `pt-safe`. Wrapping these routes with the shell double-padded the notch on iOS. Now they live as top-level routes alongside `/duel/:id`, `/online-game/:id`, etc., which were already out of the shell for the same reason. The shell top-nav was never visible on either route.
- **`frontend/src/app/features/game/game.ts` + `.html` + `.css`** — dropped the `ShellUiService` toggle and the `effect()` that flipped `hideBottomNav` / `showTopNavBar` per phase. `:host` is now `display: block` (was `flex: 1; min-height: 0` to size against `.shell-main`). `.game-shell` uses `min-h-screen max-w-md mx-auto` instead of `flex-1 min-h-0`, matching `duel-play.html`'s out-of-shell pattern.
- **`frontend/src/app/features/game/game.html`** — differentiated the two exit affordances that previously read identically ("Walk off the pitch?" with confirm-label "Walk off" on both):
  - **Top-left pill** (`.game-back-btn`) is now `← Leave` and routes through `leaveGame()` → modal: *"Leave the game? Your progress will be lost."* / confirm: *Leave*. Pure abandon path — navigates to `/` without saving. Visible on `setup`, `loading`, `board`, `result` phases (previously only `board` + `result`; the new `setup` + `loading` coverage replaces the shell top-nav's back affordance that the route move removed).
  - **Board's ✕** (`.board-end-btn` in the VS divider) is now labeled `End game` (aria + title) and its modal is *"End the game now and see final scores?"* / confirm: *End game*. Finalize path — `store.endGame()` transitions the game to `FINISHED` so the results screen renders with the current scores.
  - Question-chrome `✕` continues to bubble up as `leaveGame()` (consistent with the pill's semantics — there's no "finalize from mid-question" path).
- **`frontend/src/app/core/language.service.ts`** — added `leaveGameLabel` / `leaveGameShort` / `leaveGameConfirm` keys for the abandon path; reframed `endGameLabel` from `'Walk off'` to `'End game'` and `endGameConfirm` from `'Walk off the pitch?'` to `'End the game now and see final scores?'` so the finalize path reads truthfully. Dropped the now-unused `walkOffShort` key (no remaining callers across `_legacy/` either).
- **`frontend/src/app/features/board/board.html`** — board's end-game confirm now uses `endGameLabel` ("End game") instead of the generic `'end'` token; added `title` for hover affordance on the ✕.
- **`frontend/src/app/features/notifications/notifications.css`** — added `padding-bottom: env(safe-area-inset-bottom, 0px)` to `.notifications-page`. The shell previously reserved this implicitly via `--bottom-nav-reserve`; now that /notifications is out of the shell, the last list card could be clipped by the iOS home indicator without this fallback.

### Why this matters

The two buttons did genuinely different things — *abandon* (no record, no results screen) versus *finalize* (transition to FINISHED, render results). Identical modal copy plus near-identical visual treatment made every player guess. The fix preserves both intents but makes them legible: one says "Leave," the other says "End game," and their modals describe what actually happens.

## [0.10.0.78] - 2026-05-12

### Fixed — `POST /api/online-games` 400 on invite-code creation

- **`backend/src/online-game/online-game.types.ts`** — dropped the required `playerName` field from `CreateOnlineGameDto`. The frontend lobby (`frontend/src/app/core/online-game-api.service.ts` → `online-lobby.ts:209`) correctly posts an empty body because the host's display name is derived server-side from `req.user.id` + the `profiles` row. The DTO field was required-by-validation but never read by `OnlineGameService.createGame` — a dead validator that 400'd every legitimate request with `"playerName must be a string"`.
- **`backend/src/online-game/online-game.service.ts`** — `joinQueue` no longer passes the `{ playerName: 'Player' }` placeholder when falling through to `createGame`; calls `createGame(userId, {})`.

The sibling `JoinOnlineGameDto.playerName` field is also dead but the controller routes through `JoinByCodeDto`, so it stays untouched until a broader DTO sweep.

## [0.10.0.77] - 2026-05-12

### Fixed — iOS device-log audit follow-ups (Firebase Analytics + FCM delegate)

Fixes two real issues surfaced in a physical-device log dump from the iOS build:

- **`frontend/patches/@capacitor-firebase+analytics+8.2.0.patch`** (new) — restores `node_modules/@capacitor-firebase/analytics/ios/Plugin/FirebaseAnalytics.swift:34` after a stray `x§` typo got saved into the file (mtime delta proves a manual edit on 2026-04-28 vs. the rest of the plugin source on 2026-04-09). With that line invalid, the plugin pod target failed to register the `FirebaseAnalyticsPlugin` class at runtime, so every call from `analytics.service.ts` (`track` / `identify` / `reset`) fell through to the web stub and returned `{code: "UNIMPLEMENTED"}` — meaning **zero events were reaching Firebase from the JS layer**, even though the native `FirebaseAnalytics` SDK itself was initialized via `AppDelegate.swift`. The patch is wired through `patch-package` (already in `postinstall`) so future `npm install` runs can't reintroduce the corruption.
- **`frontend/ios/App/App/AppDelegate.swift`** — removes `Messaging.messaging().delegate = self` and the `MessagingDelegate` conformance. `@capacitor-firebase/messaging` already owns this delegate and forwards `messaging:didReceiveRegistrationToken:` to the JS `tokenReceived` listener wired in `push-notifications.service.ts`. Our own assignment triggered Firebase's `"object does not respond to -messaging:didReceiveRegistrationToken:"` warning at every cold start and risked race-condition stomping on the plugin's delegate registration before plugin load completed. `UNUserNotificationCenter.current().delegate = self` is retained — we still use the foreground-presentation hook there.

### Verification

After `npm install` (re-applies the patch via postinstall), `pod install` in `ios/App/`, and a clean Xcode rebuild:

- The three `[AnalyticsService] (reset|identify|track) failed: {"code":"UNIMPLEMENTED"}` warn lines stop appearing in device logs.
- The Firebase `"does not respond to -messaging:didReceiveRegistrationToken:"` warning stops appearing.
- FCM token retrieval continues to work (initial token still returned via `FirebaseMessaging.getToken()`); refresh events now reach the plugin's delegate uncontested.

### Not changed (investigated, no-op)

- **Rewarded ad "Loading failed" error log** — comes from `@capacitor-community/admob`'s native plugin verbose logging, not from app code (`ad.service.ts` already swallows the error in `catch {}`). No app-side fix.
- **`makeImagePlus` WEBP `err=-50`** — both shipped webp assets (`public/game-bg.webp`, `public/world-best-clubs.webp`) verify as valid VP8 via `file(1)`. One-shot WebContent decoder hiccup during first paint, not a content bug.

## [0.10.0.76] - 2026-05-12

### Fixed — Post-hoc review follow-ups for PRs #170–#179

Bundled fixes from the `/review` post-hoc audit of the 10-PR IAP + online-game + cross-mode redesign window. Closes 5 of the 5 follow-ups recorded in `TODOS.md` (no behavior change for the happy path; tightens failure modes and removes dead code).

- **`backend/src/online-game/online-game.service.ts`** — `assertNoActiveInviteCode` now throws `ServiceUnavailableException(INVITE_CODE_CHECK_UNAVAILABLE)` on Supabase errors instead of logging warn + silently returning. Previous fail-open behavior turned a brief Supabase blip into a hole through the "one open invite per host" rule. `createGame`'s insert error handler translates PostgreSQL `23505` unique-violation on the new partial index into `BadRequestException(MAX_ACTIVE_INVITE_CODES)` so concurrent double-tap creates surface the same domain error the pre-check would have raised.
- **`supabase/migrations/20260621000000_one_open_invite_per_host.sql`** — new `UNIQUE INDEX online_games_one_open_invite_per_host ON online_games(host_id) WHERE status = 'waiting' AND guest_id IS NULL`. Hard DB constraint enforces the one-open-invite-per-host rule; the application pre-check is now best-effort UX and the index is the source of truth.
- **`backend/src/online-game/online-game.service.spec.ts`** — new `assertNoActiveInviteCode` describe block: happy path (no open invite passes), duplicate path (existing waiting row throws `BadRequestException`), fail-closed path (Supabase error throws `ServiceUnavailableException`).
- **`frontend/src/app/core/iap.service.ts`** — the per-purchase `onApproved` transaction-shape diagnostic is now gated behind `!environment.production` and downgraded to `console.debug`. Matches the backend `/validate-receipt` diag, which is already gated. Production purchases no longer emit transaction shape into device logs / Apple App Privacy traces. Also initializes `let productId: string = ''` so the catch-path `pendingApproval.get(productId)` has a stable type.
- **`frontend/src/app/features/duel/duel-play.ts`** — deletes confirmed-dead logo-search state: the `logoSearchQuery` / `logoDropdownOpen` signals, the `filteredTeams` computed, the `onLogoSearchInput` method, and the effect that reset them on `currentQuestionIndex` change. `<app-game-question>` owns its own autocomplete state internally; duel-play only had to supply `[teamNames]`. Verified by reading `duel-play.html` (no template bindings to the deleted symbols).
- **`frontend/src/app/shared/game-question/game-question.ts` + `.html`** — drops the now-boolean-equivalent `chromeMode` computed and collapses the `@switch` to `@if (!hostsChrome())`. Behaviorally identical — every solo/duel/2p/news/online consumer already sets `[hostsChrome]="true"`.
- **`frontend/src/app/features/online-game/online-play.ts`** — tracks the `wrongFeedback` and `copied` setTimeouts on instance fields; `ngOnDestroy` clears them. Introduces `flashWrongFeedback()` so back-to-back wrong submits cancel any in-flight clear before queueing a new one (same pattern duel-play uses).
- **`frontend/src/app/features/question/question.ts` + `shared/game-question/index.ts`** — retires stale `gq-chrome-*` references in comments / docstring example imports left behind by PR #176's chrome consolidation.

## [0.10.0.75] - 2026-05-12

### Changed — Solo + Logo-Quiz next-question swap goes prefetch-first, no full-screen loader

`/solo` and `/logo-quiz` previously flipped `phase` to `'loading-question'` / `'loading'` between every question, which unmounted the entire chrome (mode label, timer, ELO/correct/streak cells, session header) and rendered a centered logo-tile loader in its place. After fetch, everything re-mounted from scratch — visually this reads as a hard page reload between every question.

Both modes now run a single `phase = 'question'` through every transition. As soon as the reveal is shown for the current question, the next question is fetched in the background. On Next-click:

- **Fast path (prefetch ready)** — `applyNextQuestion()` swaps `revealing` / `currentQuestion` / timer state synchronously in one tick. The body's built-in 150ms exit + 300ms enter animation now plays over real new content instead of stale data. No loader visible.
- **Slow path (prefetch missed / fast-clicker)** — `loadingNext` flips on. The previous question stays mounted (chrome intact); only the hero crest inside `<so-body-logo>` overlays a spinner via the existing `heroLoading` input. Locks Next via `[submitting]=submitting() || loadingNext()` so the user can't fire a second fetch.

- **`frontend/src/app/features/solo/solo.ts`** — new `loadingNext` signal + `prefetchedQuestion` cache + `prefetchInFlight` guard. `prefetchNextQuestion()` runs after the reveal lands (post-ad). `applyNextQuestion()` does the synchronous swap. `nextQuestion()` is fast-path / slow-path. `resetToIdle()` clears the prefetch.
- **`frontend/src/app/features/solo/solo.html`** — `<app-game-question>` `[submitting]` now `submitting() || loadingNext()` so Next stays locked during slow-path fetch.
- **`frontend/src/app/features/logo-quiz/logo-quiz.ts`** — same prefetch pattern. `loadNextQuestion()` only flips `phase` to `'loading'` on first-time entry; `nextQuestion()` now stays on `phase='question'` end-to-end. `[heroLoading]="loadingNext()"` wires the slow-path spinner to the existing hero-crest overlay (added upstream in #176). Anon mode unaffected — already instant via local pool.

### Fixed — IAP service ignores Apple's application-level receipt

cordova-plugin-purchase emits a synthetic `application` receipt on every app open carrying the bundle id (`com.stepovr.app`) and `transactionId="appstore.application"`. The frontend was forwarding it to `validate-receipt`, which the backend correctly rejected as a productId mismatch — spamming 400s on every cold start.

- **`frontend/src/app/core/iap.service.ts`** — adds a `KNOWN_IAP_PRODUCTS` allow-list (currently just `stepovr_pro_lifetime`) and bails the validator early on any productId outside the set. Real purchases / restores still validate as before.

## [0.10.0.74] - 2026-05-12

### Changed — Online-play migrates question phase onto `<app-game-question>` + `<so-question-chrome>` (final PR in the sequence)

PR 6b — the closing PR of the 7-PR cross-mode `<app-game-question>` redesign sequence. Online-play's `@case ('question')` phase previously re-implemented the most complex question UI in the codebase: a category-`@switch` that hand-rolled HOL buttons, the entire Top-5 slot grid + wrong-guesses + input, a 50/50 picker, a text-answer composer with wrong-shake feedback, an attempts-list, and 50/50 + Double lifeline buttons (~150 lines). The migration replaces all of it with a single `<so-question-chrome>` + `<app-game-question mode="2p-online">` block; the shell dispatches per-category to body-classic / body-mc / body-hol / body-top-5 / body-logo as appropriate, plus owns the 50/50 picker UI and lifeline CTA.

- **`frontend/src/app/features/online-game/online-play.ts`** — adds `GameQuestionComponent`, `QuestionChromeComponent`, `PlayerCellComponent` imports. New signal adapters: `questionDataForShell` (`OnlineQuestionDetail` → `QuestionData`), `top5StateForShell` (`OnlineTop5Progress` → `Top5State`, computing `filledCount` / `wrongCount` from array lengths), `currentPlayerInfo` / `opponentPlayerInfo` (store → `PlayerInfo`), `top5CanBank` (≥1 filled, <5 filled, not complete), `showLifeline` (fifty_fifty_applicable && !lifelineUsed && !fiftyFiftyOptions). New shell-event handlers: `onAnswerSubmitted` (single entry point for body-classic/body-mc/body-hol/body-logo submit), `onTop5Guessed` / `onTop5Bank` / `onLifelineUsed` / `onFiftyFiftySelected`.
- **`frontend/src/app/features/online-game/online-play.html`** — the entire `@case ('question')` block rewrites around `<so-question-chrome modeLabel="YOUR TURN" [timer]="null">`. `[left]` / `[right]` slots mount `<so-player-cell>` for me / opponent. Inside the chrome body: `<app-game-question mode="2p-online" [hostsChrome]="true">` dispatches the question with the full input set (`[submitting]`, `[doubleArmed]`, `[showLifeline]`, `[fiftyFiftyOptions]`, `[top5State]`) and the matching output handlers. Online-only affordances projected below the body: ⚡ Double / Double Armed badge, ✗ wrong-attempts list, wrong-feedback status line. Other phases (`waiting`, `ready-up`, `board`, `spectate-board`, `spectating`, `finished`) unchanged in this PR — the `'spectating'` phase still uses bespoke UI since it's read-only.

### What this closes

All 7 PRs in the redesign sequence are now landed:

1. ✅ PR #172 — Token foundation + body-mc news vocabulary
2. ✅ PR #173 — Shared `<so-text-answer-input>`
3. ✅ PR #175 — Question-chrome infrastructure (turn-indicator-cell, 44px touch, compositor timer, pulse keyframe)
4. ✅ PR #176 — Collapse `gq-chrome-{solo,duel,2p}` into `<so-question-chrome>`
5. ✅ PR #177 — News-mode migration
6. ✅ PR #178 — Duel-play migration (6a)
7. ✅ PR 6b (this) — Online-play migration

Every screen using `<app-game-question>` now hosts its own chrome via `<so-question-chrome>`. The mode-specific drift the audit flagged (header padding, close-glyph, touch targets, timer location, label tracking, mode-color, score-change animation, particle-burst coverage, text-input duplication, MC reveal vocabulary, etc.) is closed.

## [0.10.0.73] - 2026-05-12

### Changed — Duel-play migrates question phase onto `<app-game-question>` + `<so-question-chrome>`

PR 6a of the cross-mode `<app-game-question>` redesign sequence. Duel-play's `active` / `answered` phase previously re-implemented its own question UI (scoreboard header + native logo/text input + status messages) and bypassed the shared shell entirely. The migration replaces lines 115-232 of `duel-play.html` with a single wrapping `<so-question-chrome>` + `<app-game-question mode="duel">` block; the shell now dispatches to body-classic / body-logo / body-hol per question category instead of duel-play hand-rolling each variant.

- **`frontend/src/app/features/duel/duel-play.ts`** — drops `BodyLogoComponent` import in favor of `GameQuestionComponent` + `QuestionChromeComponent` + `PlayerCellComponent`. Adds three computed signal adapters: `questionDataForShell` (`DuelPublicQuestion` → `QuestionData`), `currentPlayerInfo` / `opponentPlayerInfo` (store usernames + scores → `PlayerInfo` for the chrome scoreboard cells). New `onAnswerSubmitted(value: string)` is the single entry point every body (`(answerSubmitted)`, `(optionSelected)`, `(holAnswered)`) emits through — wraps the existing `submitAnswerWithText` path. The local `filteredTeams` / `logoSearchQuery` / `logoDropdownOpen` / `onLogoSearchInput` are now dead but kept in this PR to minimize blast radius; the shell filters `teamNames` internally.
- **`frontend/src/app/features/duel/duel-play.html`** — `active` / `answered` phase rewrites around `<so-question-chrome modeLabel="1V1 RANKED" [timer]="timeLeft()" [totalTime]="20">`. `[left]` slot = my-side `<so-player-cell>` (accent tint, active=true). `[right]` slot = opponent-side `<so-player-cell>` (ember tint). Inside the body slot: opponent/my flash banners stay (a11y-driven shared `<app-answer-flash>`), `<app-game-question mode="duel" [hostsChrome]="true">` dispatches the question, and duel-specific status messages (time's-up, wrong-feedback, lostRace) project below. Other phases (`waiting`, `ready-up`, `finished`) unchanged.

Net delta: question rendering for logo / text / HOL / MC duels now goes through the same shell every other screen uses. ~120 lines of bespoke MC + text + body-logo wiring replaced with a single chrome-wrap + shell-dispatch.

PR 6b will follow with the matching online-play migration (more phases, more category-specific logic — its own review).

## [0.10.0.72] - 2026-05-12

### Changed — News-mode migrates onto `<app-game-question>` + `<so-question-chrome>`

PR 5 of the cross-mode `<app-game-question>` redesign sequence. News-mode previously re-implemented question UI natively (audit-flagged: text-input + reveal + badge + custom header in 631 lines of CSS); the question + result phases now use the shared shell instead, eliminating the parallel implementation that was the canonical visual reference for PRs 2-4.

- **`frontend/src/app/features/news-mode/news-mode.html`** — question + result phases re-implemented around `<so-question-chrome modeLabel="DAILY ROUND" [timer]="null">` (untimed; news has cross-question countdown, not per-question clock). `<app-game-question mode="news" [hostsChrome]="true">` mounts body-classic for text input + reveal. Atmospheric `news-bg.png` floodlit background + loading / empty / finished phases preserved as-is.
- **`frontend/src/app/features/news-mode/news-mode.ts`** — adds `questionData` (`NewsQuestion` → `QuestionData`) + `revealResultData` (`NewsAnswerResponse` → `RevealResult`) signal adapters. New `onAnswerSubmitted` + `onNextClicked` event handlers wire the shared shell back to the news-mode store. `category: 'CLASSIC'` dispatches the shell to `<so-body-classic>`, which uses the shared `<so-text-answer-input>` extracted in PR 3.
- **Chrome slots**: `[left]` projects a "NEXT IN" countdown cell (cross-question, only when an `expires_at` is set); `[right]` projects a "CORRECT" ratio cell (`{{ correctCount }}/{{ questionsTotal }}`); `[footerRight]` projects the streak flame pill when active.
- **`frontend/src/app/features/news-mode/news-mode.css`** — trimmed 631 → 308 lines. Drops the now-duplicated `.news-progress`, `.news-header`, `.news-badge` (pulsing-dot DAILY-ROUND chip), `.news-question` (editorial display type — already adopted globally via `--gq-question-*` in PR 2), `.news-input`, `.news-result-badge`, `.news-answer-reveal`, `.news-answer-icon` (CSS-drawn check/cross — adopted into body-mc as borrowed vocabulary in PR 2), `.news-explanation`, `.news-round-header`, and `.news-phase` styles. Keeps `.news-bg` (atmospheric), `.news-loading`/`.news-empty`/`.news-finished` (terminal phases), `.news-streak*`, `.news-countdown-card`, `.news-action-btn`, and the new `.news-cell` (inline meta cell for chrome slots) + `.news-streak-pill` + `.news-source` attribution link.

Known minor regressions documented for follow-up:
- The pulsing red "DAILY ROUND" badge dot is gone — chrome's modeLabel is plain text. Could reintroduce via a chrome-level decorator or by skinning `<so-question-chrome>` for news-mode.
- Source URL link now renders below the chrome (it was previously between the explanation and the next-question button). `<app-question-reveal>` doesn't accept a `sourceUrl` prop yet; adding it is a small additive PR if positioning matters.

## [0.10.0.71] - 2026-05-12

### Changed — Chrome unification: collapse `gq-chrome-{solo,duel,2p}` into `<so-question-chrome>`

PR 4b of the cross-mode `<app-game-question>` redesign sequence. **The legacy `gq-chrome-{solo,duel,2p}` variants are gone.** Every consumer of `<app-game-question>` now wraps with `<so-question-chrome>` (the slot-based host-chrome introduced in v0.10.0.64), or in logo-quiz's case keeps its bespoke `lq-session-header` while suppressing the shell's chrome.

- **`frontend/src/app/shared/question-chrome/meta-strip/meta-strip.component.{ts,scss}`** — `[timer]` now accepts `number | null`. When `null`, the middle timer column + its leading divider collapse; the strip renders just `left | right`. Used by 2P phase-board (paced socially, not by a per-question clock).
- **`frontend/src/app/shared/question-chrome/question-chrome/question-chrome.component.ts`** — `[timer]` becomes `number | null` (was required). Forwards to the meta-strip; no shape change to existing timed consumers.
- **`frontend/src/app/features/logo-quiz/logo-quiz.html`** — adds `[hostsChrome]="true"` on `<app-game-question>`. The bespoke `.lq-session-header` (ELO tier + correct count + streak) keeps providing the chrome — the redundant legacy `gq-chrome-solo` that was stacking on top is gone.
- **`frontend/src/app/features/onboarding/onboarding.html`** — adds `[hostsChrome]="true"`. Onboarding has no timer / quit / report needs, so it deliberately renders without a chrome wrap. The existing `category-pill` provides the only meta-affordance the walkthrough needs.
- **`frontend/src/app/features/question/question.ts`** — wraps `<app-game-question mode="2p-local">` with `<so-question-chrome>` providing `<so-turn-indicator-cell>` in the `[left]` slot (current player avatar + "YOUR TURN" + name) and two `<so-player-cell>` instances in `[right]` (per-player scoreboards). Timer is null (2P is untimed). Replaces the legacy `<gq-chrome-2p>` band + score strip with the canonical meta-strip layout.
- **`frontend/src/app/shared/game-question/game-question.ts`** — drops the gq-chrome-{solo,duel,2p} imports; `chromeMode()` collapses to `'none' | null` (was a 5-state union). Default branch still renders the inline fallback header for mayhem / news / blitz call sites.
- **`frontend/src/app/shared/game-question/game-question.html`** — removes the `@case ('solo' | 'duel' | '2p')` blocks. Only `'none'` (host owns chrome) and `@default` (legacy inline fallback) remain.
- **`frontend/src/app/shared/game-question/index.ts`** — drops the chrome exports.
- **Deleted (6 files, ≈700 lines):** `frontend/src/app/shared/game-question/chrome/gq-chrome-{solo,duel,2p}.component.{ts,scss}`.

Net result: one chrome system (`<so-question-chrome>` + meta-cells) instead of two parallel ones. The audit-flagged drift across header padding, close-glyph, touch targets, timer location, label tracking, mode-color consumption, and score-change animation is now collapsed into the single host-chrome implementation.

## [0.10.0.70] - 2026-05-12

### Added — Question-chrome infrastructure for cross-mode unification

PR 4a of the cross-mode `<app-game-question>` redesign sequence. **Additive infrastructure only — zero consumer changes.** Lays the groundwork for PR 4b's chrome migrations by adding the missing meta-cell, bumping touch targets to standards-compliant, and switching the timer fill to compositor-friendly motion.

- **`frontend/src/app/shared/question-chrome/meta-cells/turn-indicator-cell.component.ts`** (new) — `<so-turn-indicator-cell>` renders the current-player turn announcement for 2P modes (avatar tile + UPPERCASE label + player name). Companion to the existing `<so-player-cell>` score-column primitive. PR 4b mounts this in the 2p chrome's meta-strip slot.
- **`frontend/src/app/shared/question-chrome/question-chrome/question-chrome.component.scss`** — `.qc__close` and `.qc__report` bump from 32×32 to 44×44 (WCAG 2.5.5 Target Size Minimum + Apple HIG 44pt). Visible icon stays 14px (SVG is intrinsic); only the tap surface grows. Audit-confirmed: the legacy `gq-chrome-*` variants already shipped 44×44, so this aligns the host-chrome with them ahead of PR 4b's unification.
- **`frontend/src/app/shared/question-chrome/meta-strip/meta-strip.component.{ts,scss}`** — `.ms__bar-fill` migrates from `[style.width.%]` + `transition: width 1s linear` to `[style.transform]="scaleX(...)"` + `transform-origin: left` + `transition: transform 1s linear`. Compositor-friendly per the `web/coding-style.md` rule (no layout-bound property animation). Visual behavior identical; performance moves off the main thread.
- **`frontend/src/app/shared/question-chrome/meta-cells/cells.shared.scss`** — adds `.cell__value--pulse` opt-in class + `cell-value-pulse` 450ms keyframe (transform-only scale 1 → 1.08 + currentColor text-shadow flash). Hooks into the existing 450ms body transition cadence so chrome and body settle together. PR 4b wires this into elo-cell / score-cell / player-cell on score change — currently no chrome in the codebase animates score changes.
- **`frontend/src/app/shared/question-chrome/index.ts`** — exports the new cell.

## [0.10.0.69] - 2026-05-12

### Changed — Extract shared `<so-text-answer-input>` (consolidate body-classic / body-logo / body-player-id compose rows)

PR 3 of the cross-mode `<app-game-question>` redesign sequence. Eliminates three near-identical text-input implementations (≈75 lines of duplicated SCSS each, three separately-named spinners doing the same animation) by extracting a canonical compose row. Visual donor: body-logo's upward autocomplete dropdown + centered-when-empty input + focus halo. Public API of each body is unchanged for hosts that don't use suggestions.

- **`frontend/src/app/shared/game-question/text-answer-input/text-answer-input.component.{ts,scss}`** (new) — `<so-text-answer-input>` with two-way `value` model binding, optional upward suggestions dropdown, centered-when-empty mode, configurable placeholder / aria-label / submit copy. Consumes the new `--gq-option-radius` / `--gq-cta-glow` / `--gq-anim-tap` tokens defined in PR 2; submit button now carries the news-vocabulary glow shadow.
- **`frontend/src/app/shared/game-question/bodies/body-classic/body-classic.component.{ts,scss}`** — compose row replaced with `<so-text-answer-input>`. Body keeps the question card + canonical typography only. SCSS goes from 106 → 26 lines.
- **`frontend/src/app/shared/game-question/bodies/body-logo/body-logo.component.{ts,scss}`** — compose row replaced. Hero (crest + halo + ORIGINAL pill + heroLoading overlay) stays. SCSS goes from ~245 → 130 lines.
- **`frontend/src/app/shared/game-question/bodies/body-player-id/body-player-id.component.{ts,scss}`** — compose row replaced. **Removes dead `[suggestions]` / `[showSuggestions]` / `(queryChange)` API surface** — no caller ever wired them (no backend player-roster feed yet). When that ships, re-introduce via the shared input pattern. SCSS goes from ~232 → 130 lines.

Net delta: ≈250 lines of duplicated CSS deleted; one canonical text-input vocabulary for every text-answer body. No public-API regressions for any current caller of the three bodies.

## [0.10.0.68] - 2026-05-11

### Changed — `<app-game-question>` token foundation + body-mc news vocabulary

Foundation pass for the cross-mode question-screen redesign. PR 2 of a 6-PR sequence; ships the design-token plumbing every subsequent body / chrome PR will consume, and lands the news-vocabulary visual borrow inside `body-mc`. No public API or @Input changes — every consumer keeps working.

- **`frontend/src/styles/tokens.css`** — defines the `--gq-accent` / `--gq-accent-dim` / `--gq-accent-glow` plumbing every chrome + body already referenced but was silently falling back to `--color-accent`. Adds semantic `--gq-state-correct*` / `--gq-state-wrong*` tokens so correct/wrong feedback reads identically across every body type. Adds `--gq-card-radius`, `--gq-option-radius`, `--gq-cta-glow`, and motion tokens (`--gq-wrong-shake-duration`, etc.). Bumps `--gq-question-*` to Space Grotesk 800 / 1.625rem / -0.03em tracking (was Lexend 600 / 1.375rem) — matches the news-mode editorial display feel and applies to every body's question heading.
- **`frontend/src/app/shared/game-question/game-question.ts`** — switches the correct-answer particle-burst origin selector from a brittle 5-class list (`.so-bm__option--correct, .so-bc__input--correct, …`, of which `.so-bc__input--correct` was dead and only 2-of-7 bodies matched) to a universal `[data-correct="true"]` attribute. Bodies opt in by setting the attribute on the natural correct-state element; particle wiring no longer cares about per-body class names.
- **`frontend/src/app/shared/game-question/bodies/body-mc/body-mc.component.{ts,scss}`** — reveal chips now combine a CSS-drawn check / cross icon with the uppercase label (no unicode dependency; matches news `.news-answer-icon` vocabulary scaled down for option-pill inset). `--wrong` option animates with `wrong-shake-tight` 400ms via the shared `_animations.css` keyframe. Option state colors switch from ad-hoc `--color-win` / `--color-loss` to the new `--gq-state-*` tokens. Option-pill structure + chip-on-option mental model preserved (no collapse to news-style answer rows per the vocabulary-not-pixels brief).
- **`frontend/src/app/shared/game-question/bodies/body-{classic,logo,hol,player-id,guess-score,top-5}/*.ts`** — each body now sets `data-correct="true"` on its natural correct-state element (correct option button, answer card, logo hero, HOL direction button, score panel, win banner). All seven bodies now fire the celebratory particle burst on correct — previously logo / HOL / top-5 / guess-score / player-id silently skipped it.

## [0.10.0.67] - 2026-05-11

### Fixed — Online 1v1 waiting screen + invite-code lifecycle

Three coupled fixes so the host-side invite flow no longer strands users.

- **`frontend/src/app/features/online-game/online-play.html`** — waiting state now renders the shared `<app-lobby-header>` instead of a hand-rolled fullscreen overlay with a `fixed top-4 left-4` back button. The screen scrolls inside the normal page chrome (safe-area inset honoured) so the top-nav region is respected, matching the ready-up and game screens.
- **`frontend/src/app/features/online-game/online-lobby.{html,ts,css}`** — each `online-active-game` row whose status is `waiting` + host-owned now ships with an X delete button. Clicking it abandons the game (stopPropagation guards the parent `resumeGame` click), optimistically removes the row, and shows a transient toast. The waiting card now shows `Code: ABC123` instead of a meaningless `Score: 0 – 0` while no opponent has joined.
- **`frontend/src/app/features/online-game/online-play.{ts,html}`** — waiting state gains its own "Delete code" affordance that calls `store.abandonGame()` and routes back to the lobby. Avoids the cul-de-sac where a user with a stale code wanted to generate a new one.
- **`backend/src/online-game/online-game.service.ts`** — `createGame()` now asserts no open invite via `assertNoActiveInviteCode()` (waiting + own + no guest). Returns `MAX_ACTIVE_INVITE_CODES` so the lobby surfaces a clear "delete it first" message instead of letting hosts spawn N orphan codes. Pro and free tiers both capped at one open invite — this is a UX rule, not a revenue gate.
- **`frontend/src/app/features/online-game/online-lobby.ts`** — `mapError()` translates the new `MAX_ACTIVE_INVITE_CODES` error code to a human-readable message.

## [0.10.0.66] - 2026-05-10

### Fixed — Apple IAP sandbox validation now succeeds end-to-end

Lifetime purchase flow validated against an Apple sandbox tester on a physical device. Three blockers fixed and the success modal now appears reliably after purchase or restore.

- **`backend/nest-cli.json`** — added `subscription/apple-certs/*.cer` to the asset copy list. Without this, `AppleRootCA-G3.cer` was never copied into `dist/`, so JWS signature verification crashed with `ENOENT` and `/api/subscription/validate-receipt` returned 400 for every purchase.
- **`backend/src/subscription/iap-validation.service.ts`** — added `validateAppleTransactionId()` that fetches the signed JWS server-side via `AppStoreServerAPIClient.getTransactionInfo(transactionId)`, then runs it through the existing JWS verifier. `cordova-plugin-purchase` v13 on iOS does not expose a StoreKit 2 JWS in any readable transaction field, so the canonical Apple-recommended pattern is to send `transactionId` and look up the signed transaction server-side. Config-shaped failures (missing `APPLE_IAP_*` env vars) are now logged at `error` distinct from API-shaped failures (`warn`) so on-call doesn't waste time chasing Apple when the env vars are wrong.
- **`backend/src/subscription/subscription.controller.ts`** — `/api/subscription/validate-receipt` now accepts either `receipt` (Android purchaseToken or iOS legacy receipt) or `transactionId` (iOS preferred path). Diagnostic log gated to `NODE_ENV !== 'production'`.
- **`frontend/src/app/core/iap.service.ts`** — for iOS, send `transactionId` instead of trying to extract a non-existent receipt from `transaction.nativePurchase` / `parentReceipt`. Fixed a race where `purchase()` resolved before the backend was even hit, leaving the upgrade modal stuck in `idle` because `pro.isPro()` was still `false`. Added a `pendingApproval` deferred keyed by productId that `purchase()` awaits until `onApproved`'s receipt validation completes. Sandbox edge case: re-buying an already-owned non-consumable does NOT re-fire `approved`, so we short-circuit on `pro.refreshStatus()` after `store.order()` resolves. Re-entrancy guard rejects a second concurrent `purchase()` for the same product. Timeout id is now stored on the deferred and `clearTimeout`'d on success/cancel/short-circuit so we don't leak closures for 60s.

### Removed — Monthly subscription IAP

Dropped the `stepovr_pro_monthly` recurring subscription. STEPOVR Pro is now a single one-time lifetime purchase at the IAP layer. Rationale: casual / episodic session app (2–10 min sessions, fixture-driven bursts) fights subscription retention; simpler paywall converts higher; no ongoing churn / refund / renewal-disclosure surface; no real subscribers to migrate (pre-launch).

- **`frontend/src/app/core/iap.service.ts`** — removed `PRODUCT_MONTHLY` constant, removed the monthly entry from `store.register([…])`, removed `purchaseMonthly()` method, removed the monthly mapping from `refreshProducts()`. Added a `TODO(pricing)` comment near `PRODUCT_LIFETIME` flagging the planned bump to $19.99 baseline with a $14.99 launch-window promo.
- **`frontend/src/app/shared/upgrade-modal/upgrade-modal.ts`** — removed the `selectedPlan` signal, `selectPlan()` method, `monthlyProduct` signal, and the `'monthly'` branch in `subscribe()` and the price/CTA getters. Analytics events now hard-code `plan: 'lifetime'`.
- **`frontend/src/app/shared/upgrade-modal/upgrade-modal.html`** — removed the dual-plan radio group; lifetime now renders as a single non-selectable "best value" card (`plan--solo`). Restore Purchase / Maybe later footer links preserved.
- **App Store Connect + Play Console:** the `stepovr_pro_monthly` product records are intentionally left **in place** (no real subscribers, no risk). Mark them as "Removed from Sale" (ASC) / "Inactive" (Play Console) **before App Store / Play Store submission** to avoid reviewer questions about a purchase path that no longer exists in the app.

### Changed — Compact local backend logs

Default `nestjs-pino` output was multi-line `{req: {...}, res: {...}}` per HTTP request, plus an empty "incoming request" line for every call — the terminal filled too fast to track recent activity during dev.

- **`backend/src/app.module.ts`** — `pino-pretty` dev transport now uses `singleLine: true`, `translateTime: 'HH:MM:ss'`, and ignores `pid,hostname,context,req,res,responseTime,reqId`. HTTP completion lines formatted via nestjs-pino's `customSuccessMessage` / `customErrorMessage` (`POST /api/foo 200 (43ms)`). Production default `LOG_LEVEL` raised from `error` to `info` so boot-state lines stay visible without the level-hack workaround below.
- **`backend/src/push/push.service.ts`** — Firebase Admin SDK init no longer logs at `error` level (was a deliberate hack to bypass the prod `LOG_LEVEL=error` filter so the boot-state line was visible on Railway). Now logs at `log` level — clean output locally, and prod sees it because `LOG_LEVEL` is now `info`.

### Changed — Upgrade modal success state matches pre-purchase rail

Post-purchase "Welcome to the Arena" success state now renders the same `contextFeatures` rail as the pre-purchase view — same labels, same gold highlight, same SVG checkmark, same 2-column grid, same context-aware item count (4 in duel/battle-royale, 6 in default). Stagger-in animation preserved.

- **`frontend/src/app/shared/upgrade-modal/upgrade-modal.html`** — replaced the hardcoded 9-item `<ul class="success-features">` with a `@for` over `contextFeatures`.
- **`frontend/src/app/shared/upgrade-modal/upgrade-modal.css`** — replaced the `.success-features` / `.success-feature` rules with a `.feature-rail--success` modifier that applies the `check-in` animation to feature children.

## [0.10.0.65] - 2026-05-09

### Edited — Terms of Service and Privacy Policy copy pass

Editorial pass on the legal pages to fix stale dates, internal inconsistencies, and align the docs with what actually ships.

- **`frontend/src/app/features/legal/terms.html`** — bumped `Last updated` to May 2026; removed Battle Royale from the §2 game-modes list (out of scope per `CLAUDE.md` — the existing "Additional game modes may be added" catch-all already covers future expansion); fixed §2 wording from "ensure quality" to "ensure accuracy" so the sentence matches its subject; dropped redundant "GBP" from "£10 GBP" in §12. Added two TODO comments at the top of the content block flagging the personal Gmail contact (replace with domain-based address pre-submission) and the unusually low £10 liability cap for product/legal review.
- **`frontend/src/app/features/legal/privacy.html`** — bumped `Last updated` to May 2026; trimmed the §2 avatar line to "if provided by Google at sign-in" (removed the upload claim — feature isn't shipping); removed Battle Royale from §2 Game Data; clarified the §2 "Referring URL" line to call out that it only applies when accessing the companion website, not the native app; renamed §4 from "Local Storage and Tracking" to "On-Device Storage" (the listed items — auth session, theme, onboarding flag — aren't tracking); added Google Gemini disclosure to §6 third-party services for parity with Terms §10 (server-side, quiz topic prompts only, no PII). Added a TODO comment at the top of the content block flagging the personal Gmail contact for replacement pre-submission.
- No code/component changes — copy only.

## [0.10.0.64] - 2026-05-09

### Redesigned — Solo Ranked question screen (C1 · Strip chrome)

Wired the new shared `<so-question-chrome>` family from the StepOver design system into Solo Ranked. Three-column meta strip (ELO + session delta · TIME · CORRECT) sits under a slim header (close · `SOLO RANKED` eyebrow · report). Difficulty pill + streak badge live in a footer row beneath the strip.

- **`frontend/src/app/shared/question-chrome/`** — new shared family: `<so-question-chrome>`, `<so-meta-strip>`, `<so-elo-cell>`, `<so-correct-cell>`, `<so-score-cell>`, `<so-player-cell>`, `<so-avatar-score-cell>`, `<so-stat-cell>`, `<so-difficulty-pill>`, `<so-streak-badge>`. Mode-agnostic; modes compose by projecting cells into `[left]`/`[right]`/`[footerLeft]`/`[footerRight]` slots. EXPERT difficulty collapses to HARD (red treatment, matching legacy escalation). Project's `--font-display` is Alfa Slab One; design's display-font role mapped to `--font-numeric` (Space Grotesk) so timer/scores render with the intended typography.
- **`frontend/src/app/shared/game-question/game-question.ts` + `.html`** — added `[hostsChrome]` input that suppresses the internal chrome dispatcher (`chromeMode()` returns `'none'`) and the legacy `<gq-report-footer>`, letting hosts that wrap the shell with the new chrome avoid double-rendering.
- **`frontend/src/app/features/solo/solo.ts` + `.html`** — Solo's question phase now bypasses `<app-screen>` and renders `<so-question-chrome>` at the top level, projecting `<so-elo-cell>` (animated `displayElo()` with cumulative `eloChange()` session delta) and `<so-correct-cell>` (`correctAnswers()`) into the meta strip, plus `<so-streak-badge>` when streak ≥ 2. Close → `endSession()`, report → `reportQuestion()`. Loading and finished phases keep the existing padded screen wrapper. Added `chromeDifficulty` computed to map the API's `EASY|MEDIUM|HARD|EXPERT` onto the chrome's narrower `Difficulty` union.
- All required tokens (`--color-bg`, `--color-surface-low`, `--color-fg`, `--color-fg-muted`, `--color-accent`, `--color-success`, `--color-error`, `--color-warning`, `--font-body`, `--font-numeric`, `--radius-lg`) already exist in `styles/tokens.css` — no token changes.
- Duel, 2-Player, and the two Logo Quiz modes still use their existing chrome — they will be migrated in follow-up PRs per the design spec ship order.

## [0.10.0.63] - 2026-05-09

### Fixed — Soft keyboard overlap blocked scrolling on input-heavy screens

Tapping into a text input (e.g., 2-Player Local setup, login, online lobby name) inflated the native soft keyboard on top of the page content with no way to scroll it into view. The kickoff button, hint text, and anything in the bottom half of the form were trapped behind the keyboard.

- **`frontend/src/app/layout/shell/shell.css`** — extended `.shell-main`'s `padding-bottom` by `var(--app-kb-height, 0px)` so the actual scroll container (the element with `overflow-y: auto`) grows by the keyboard height when raised. The previous implementation wrote the same variable into `.app-container`'s padding (`app.css:10`), but `.app-container` is *outside* the scroll container — padding it had no effect on what the user could scroll. Same fix mirrored on the `.shell-main--no-bottom-pad` modifier so in-game phases (which hide the bottom-nav) still get keyboard room.
- `KeyboardLayoutService` already exposes `--app-kb-height` from the Capacitor Keyboard plugin (iOS `keyboardWillShow`, Android `keyboardDidShow`) with a VisualViewport fallback for mobile web. No service changes needed; this PR is the missing CSS consumer on the right element.
- Behavior: keyboard closed → `--app-kb-height: 0px`, padding unchanged, no visual diff. Keyboard open → scroll area grows by keyboard height, WebKit's auto-scroll-into-view has somewhere to put the focused input, and the user can manually scroll past any overlap.
- Scope is global (every shell-main route benefits), not just the 2-Player setup that surfaced the bug — the same overlap existed on every input-bearing screen.

## [0.10.0.62] - 2026-05-09

### Fixed — Logo Quiz cross-bucket duplicates (Santos FC, PSG, +9 others)

11 teams existed twice in `footy-logos.json` — once under their actual league bucket (e.g. `santos-fc` / brasileirao-serie-a) and once under a generic country-clubs bucket (e.g. `santos` / brazil-clubs) with a different slug. Both forms had been seeded into `question_pool`, producing 22 redundant rows and inflated logo-pack pools. Kept the league-bucket slug as canonical (preserves the real competition tag) and removed the country-clubs orphan.

- **`footy-logos.json`** — removed 11 orphan entries (1661 → 1650). Patched `team_name` casing on 7 kept entries so the canonical answer reads cleanly: `Santos FC`, `Paris Saint-Germain (PSG)`, `Amiens SC`, `Cesena FC`, `Le Mans FC`, `Pau FC`, `SC Bastia`. Already-clean kept slugs: `frosinone-calcio`, `hellas-verona`, `nancy-lorraine`, `o-higgins`.
- **DB (`question_pool`, prod)** — deleted 22 orphan logo-quiz rows for slugs `santos`, `paris-saint-germain`, `amiens`, `cesena`, `frosinone`, `verona`, `le-mans`, `nancy`, `ohiggins`, `pau`, `bastia` (3294 → 3272 rows; 1647 → 1636 distinct slugs). Updated `correct_answer` + `explanation` on the 14 retained rows (7 slugs × EASY/MEDIUM) to the cleaned name.
- **Storage (`logo-quiz` bucket)** — removed 33 orphaned `.webp` objects: 11 `originals/<slug>.webp` + 22 `erasures/<slug>/{easy,hard}.webp`.
- **`backend/scripts/delete-cross-bucket-orphan-logos.ts`** — one-shot cleanup script (kept for reference / re-runs if seed ever reintroduces the orphans).

Play stats impact: 2 plays total touched the orphan rows (1 wrong on `paris-saint-germain`); negligible.

## [0.10.0.61] - 2026-05-08

### Redesigned — Upgrade Modal: hero photo + stacked plans (Direction D)

Replaced the upgrade modal's template and stylesheet with the Direction D design from the StepOver design system.

- **`frontend/src/app/shared/upgrade-modal/upgrade-modal.html`** — hero photo header (`/logo-quiz.png` with floodlit gradient overlay), gold "STEPOVR PRO" eyebrow with neon dot, italic Space Grotesk title, 2×2 feature rail, stacked plan rows with **Lifetime first** (default-selected, BEST VALUE badge) and Monthly below, accent-blue radio dots, restore + dismiss footer.
- **`frontend/src/app/shared/upgrade-modal/upgrade-modal.css`** — single-accent `#007AFF` selection state, gold `#e6a800` for Pro/premium-only emphasis on the hero eyebrow + gold-flagged features, staggered reveal animation (`fade-scale-in`, `stagger-in`) gated by `prefers-reduced-motion`, success state preserved verbatim.
- **`upgrade-modal.ts`** — `contextFeatures` updated to surface concrete free-vs-pro limits ("100-match history vs 10", "Unlimited online games vs 2") that were previously absent from the buying moment. Quantitative framing makes the loss-aversion pitch sharper than vague "premium" claims. Default context expands from 4 → 6 items (2×3 rail); duel and battle-royale contexts swap one slot for "100-match history vs 10". All other public API (`pro.showUpgradeModal()`, `state()`, `selectedPlan()`, `selectPlan()`, `monthlyProduct()`, `lifetimeProduct()`, `modalTitle`, `selectedCtaLabel`, `subscribe()`, `restore()`, `close()`, `onBackdropClick()`, `onSuccessCta()`, `successCtaLabel`, `errorMessage()`) unchanged.
- **Success state** — added "Unlimited online games (vs 2)" between "100-match history" and "Post-match question review". CSS stagger extended with `nth-child(9) { animation-delay: 0.74s; }` to cover the new row.
- All design tokens (`--color-pro`, `--color-accent-light`, `--color-surface-low`, `--ease-out-quart`, `--font-body`, etc.) already exist in `styles/tokens.css` — no token changes.
- **Accessibility hardening (caught in /review)** — added `cdkTrapFocus [cdkTrapFocusAutoCapture]="true"` from `@angular/cdk/a11y` to the modal card so initial focus lands inside the modal and Tab stays trapped. Replaced the dead `(keydown.escape)` handler on the non-focusable backdrop div with `@HostListener('document:keydown.escape')` so Esc dismisses the modal regardless of where focus sits. Matches the pattern already used in `settings-sheet.ts`.
- **Token-only CSS (caught in /review)** — removed all literal-color fallbacks from `var(--token, fallback)` declarations. The fallbacks (`#131313`, `#fff`, `rgba(255,255,255,0.55)`, etc.) didn't match the canonical token values in `styles/tokens.css` (`--color-surface=#201f1f`, `--color-foreground=#e5e2e1`, `--color-muted-foreground=#a8b3c4`), so if the tokens ever failed to load the modal would render with subtly off-brand colors. Hero gradient overlay now uses `color-mix(in srgb, var(--color-surface) X%, transparent)` so the bottom edge fades cleanly into the actual surface color, not a hardcoded near-black.
- **Removed dead `modalHook` getter** — the redesign moved the brand moment into the hero photo + headline; the hook line is no longer rendered. Per repo coding-style "delete if certain unused".

## [0.10.0.60] - 2026-05-08

### Fixed — Logo Quiz: missing logo image during the question (regression from v0.10.0.59)

The v0.10.0.59 re-seed left every row with `image_url` NULL at the column level, so `<so-body-logo>` rendered an empty `<img>` during the question. The reveal still worked because it reads `original_image_url` from `question->meta`, not the column.

**Root cause:** Phase 2C (`20260615000006_phase2c_unify_question_ids.sql`) installed an `enforce_question_jsonb_shape` trigger that strips `id`/`category`/`difficulty`/`points`/`source_url`/`image_url`/`difficulty_factors` from the JSONB on every write — those keys live on top-level columns now. The seed script was still only writing `image_url` inside the `question` JSONB, so the trigger stripped it and the column stayed NULL.

- **`backend/scripts/seed-logo-composite-difficulty.ts`** — set `image_url` at the top level of the inserted row (`difficulty` was already top-level). Comment in the seed flags the Phase 2B convention so the next reader doesn't re-introduce the bug.
- **Production state** — re-seeded all 3,294 logo questions; every row now has a valid `supabase.co` `image_url`. A 500-ELO draw returns Real Madrid, Flamengo, Real Sociedad, Olympique Lyonnais, Scotland NT — same as before, but now with working images.
### Refactored — CSS architecture: single source of truth for design tokens

Two parallel token files (`styles/abstracts/_tokens.css` and `styles/tokens.css`) had diverged by 557 diff lines, both loaded via `angular.json`. Cascade order silently picked one winner per token, masking real value conflicts (e.g. `--color-win` was `#007AFF` in one file and `#22C55E` in the other; `--app-max-width` was 1200px vs 480px).

- Consolidated into `styles/tokens.css` as the single source of truth.
- Ported every actively-used token (verified by grep) — semantic foreground scale, accent shades, error/success/warning/purple semantics, disabled-state tokens, medal/tier colors, neutral palette, full tag palette, spacing extras (in px to match the existing scale), size-keyed font scale, duration tokens, z-index layers, glass blur scale, ghost borders, glow + shadow depths.
- Ported the `:root:not(.dark)` light-mode glass overrides — light mode is reachable via `ThemeService.toggle()` for local 2-player sessions.
- Dropped the `.dark` legacy theme block; its values conflicted with the canonical tokens.css definitions and were already losing the cascade.
- Removed `styles/abstracts/_tokens.css` and its import from `styles/index.css`.

Net -84 lines. No component CSS changes — all references continue to resolve.

## [0.10.0.59] - 2026-05-08

### Fixed — Logo Quiz difficulty calibration: data-driven popularity + lower ELO floor

Testers at the 500 ELO floor were seeing logos that were too hard. Two root causes — the team-popularity dictionary was hand-curated with only ~135 named slugs (everyone outside got a punishing default), and the formula intercept (600) sat above the player ELO floor (500), so the lookup window at 500 ELO was effectively empty.

- **Team popularity is now data-driven**, derived from trailing-12-month English Wikipedia pageviews per team via Wikidata Q-ID resolution. 1,441 of 1,661 teams (87%) have empirical scores; the remaining 220 fall back to a league-tier default. Pipeline lives in `backend/scripts/`:
  - `map-teams-to-wikidata.ts` — resolves each team's slug to a Wikidata Q-ID + EN Wikipedia article title with disambiguation against women's/youth/season variants.
  - `fetch-team-pageviews.ts` — pulls 12-month pageview totals via the Wikimedia REST API.
  - `compute-team-popularity.ts` — rank-percentile normalization to [0, 1] (0 = most popular).
  - `seed-logo-composite-difficulty.ts` — reads `team-popularity.json`, populates `question_pool.question_elo` for all logo questions.
- **Formula intercept dropped 600 → 400** so the most globally-iconic teams (Real Madrid, Barça, Man Utd) sit at ELO 400-500 — squarely inside the lookup window of a 500-ELO player.
- **Mapped vs unmapped formulas** — when a team has empirical popularity, league weight drops from 35% → 6% (popularity already encodes league fame; reduces noise from data quirks like Real Madrid living in `spain-clubs` instead of `laliga`). Unmapped teams keep the original 35/50 weighting as a fallback signal.
- **Production state** — re-seeded all 3,294 logo questions with `question_elo` populated (was 0). 343 questions now in the 500-ELO matchable window (was 0). A 500-ELO player draws Real Madrid, Flamengo, Real Sociedad, Olympique Lyonnais, RB Leipzig, Valencia CF, Scotland NT — all globally recognizable.
- **Forward seam** — when in-app accuracy data accumulates (≥20 attempts/team), it can replace the Wikipedia signal via Bayesian shrinkage, with Wikipedia remaining the cold-start prior. Documented inline in the seed script.

## [0.10.0.58] - 2026-05-08

### Refactor — Quarantine legacy modes (mayhem / blitz / battle-royale) under `frontend/src/app/_legacy/`

CLAUDE.md flags `/mayhem`, `/blitz`, and `/battle-royale` as "legacy design system, ships later" — but they were still co-mingled with active code in `features/` and `core/`. Moved their source folders into a dedicated `_legacy/` directory so any active-code coupling becomes visible at the import level (`from '../_legacy/…'`). No behavior changes, no route URL changes, no API surface changes.

- **`frontend/src/app/_legacy/mayhem-mode/`** — moved from `features/mayhem-mode/`. Co-located `mayhem-api.service.ts` (was `core/mayhem-api.service.ts`, no external consumers).
- **`frontend/src/app/_legacy/blitz/`** — moved from `features/blitz/`. Co-located `blitz-api.service.ts` (was `core/blitz-api.service.ts`).
- **`frontend/src/app/_legacy/battle-royale/`** — moved from `features/battle-royale/`. Includes `battle-royale-api.service.ts` and `battle-royale.store.ts`.
- **`frontend/src/app/_legacy/README.md`** (new) — documents the quarantine rules: don't propagate patterns out, mark new active→legacy imports with `// LEGACY-DEP:`, fold each mode back into `features/` once it's rebuilt under the current design system. Lists the 3 known active dependents as cleanup targets.
- **`frontend/src/app/app.routes.ts`** — updated 4 lazy-loaded paths to point at `_legacy/…`. Routes (`/mayhem`, `/blitz`, `/battle-royale`, `/battle-royale/:id`) unchanged from the user's perspective.
- **`frontend/src/app/core/profile-store.service.ts`** + **`frontend/src/app/core/leaderboard-api.service.ts`** — import path for `BlitzApiService` / `BlitzLeaderboardEntry` now points at `_legacy/blitz/blitz-api.service`.
- **`frontend/src/app/features/logo-quiz/logo-quiz.ts`** — `BattleRoyaleStore` import now from `_legacy/battle-royale/battle-royale.store` (logo-quiz Team mode reuses BR play infra).

### Added — Settings sheet build footer with auto-synced internal build number

Replaced the bare `v2.2.2` text at the bottom of `<app-settings-sheet>` with a compact, monospaced footer surfacing the public store version and the internal build at a glance — useful for support triage from a single screenshot.

- **`frontend/src/environments/environment.ts` + `environment.prod.ts`** — bumped `appVersion` from `'1.0.0-dev'` / `'1.0.0'` to `'2.2.2'` so the public store version has a single source of truth.
- **`frontend/scripts/sync-build-info.js`** (new) — reads the repo-root `VERSION` file and writes `frontend/src/app/core/build-info.ts` with a `BUILD_INFO.buildNumber` constant. Idempotent (skips the write when already in sync) so dev rebuilds don't dirty the working tree. Wired as `prestart` / `prebuild` / `prewatch` in `frontend/package.json`, and prepended to `cap:sync` so native iOS/Android builds always embed the current build number (npm script lifecycle hooks don't fire for the bare `ng build` invocation in `cap:sync`).
- **`frontend/src/app/shared/settings-sheet/settings-sheet.{ts,html,css}`** — imports `BUILD_INFO` and exposes `appVersion`, `buildNumber`, `isProduction` signals to the template. Footer renders `v{appVersion} · build {buildNumber}` in JetBrains Mono (DESIGN.md "debug" register), with an amber `DEV` chip when `environment.production` is `false` so TestFlight/dev builds are obvious from a screenshot.


## [0.10.0.56] - 2026-05-07

### Changed — Top-nav refactor: avatar XP progress ring, inline tier/XP, streak chip, primary Sign In CTA

Drop-in replacement for `frontend/src/app/shared/top-nav/`. Implements the V2 direction from the design canvas while keeping the same selector, `@Input() showBar`, and embedded `<app-settings-sheet />` so `shell.html` is untouched.

- **Avatar XP ring**: avatar is now wrapped in a 40×40 SVG progress ring (`stroke-dasharray="113.097"` = 2π·18); ring stroke is `tierColor()` with a tier-glow drop-shadow, animates `stroke-dashoffset` over 400ms as `xpProgressPct` climbs.
- **LV badge**: tucked at the bottom-right of the avatar (`.top-nav__lvl-badge`), border-color bound to tier — replaces the old vertical `LV / 12` stack.
- **Inline tier + XP progress**: right of the ring, an uppercased `tierName()` row plus `xp() / nextLevelXp() XP` (uses new `DecimalPipe`). `nextLevelXp` derived from `xpForLevel(level()+1)`.
- **Streak chip**: when `store.correctStreak() > 0`, a low-intensity amber chip appears in the right cluster with `local_fire_department` icon and the streak count; tapping routes to `/daily`. Amber is intentionally pulled back from the in-game timer's pure orange (reserved for the final 5s panic state).
- **Bell unread treatment**: 1 unread → 8px dot, >1 → numeric pill capped at `99+` (was: any unread → dot only).
- **Logged-out Sign In**: now a primary blue CTA with the reserved accent glow (was a ghost button) — converts more guests on the most important moment.

New computed signals on the component: `tierName`, `xp`, `nextLevelXp`, `ringOffset`, `streak`. New imports: `DecimalPipe`, `xpForLevel` from `core/elo-tier`. All other behaviour (Edit Profile modal, `SettingsSheetService`, `ProfileEditService` trigger effect, ESC-to-close) is unchanged. Tier display uses the existing `EloTier.label` field (e.g. "Starting XI" → "STARTING XI"); falls back to "ROOKIE" if missing.


## [0.10.0.55] - 2026-05-07

### Added — Duel end screen now shows session XP, leaderboard rank delta, and W/D/L change (issue #153)

The duel "Duel Over" screen previously showed only a result banner (Win/Loss/Draw + score) and a question breakdown. The user can't tell at a glance how the match affected their stats. Added a 3-column stats card between the result banner and the question breakdown, plus a Back button on the header (alongside the existing "Play Again"). Duel mode is win-ratio-based (no ELO), so the stats are tuned to that:

- **XP**: running total of per-answer `xp.xp_gained` accumulated by `DuelStore` across the match. Note this excludes the post-finalize duel-win bonus (awarded server-side fire-and-forget and not surfaced via the per-question response — comment in `duel.store.ts` documents the under-estimate).
- **Rank**: leaderboard position delta computed from a pre-game snapshot vs a post-game snapshot. `DuelPlayComponent.ngOnInit` snapshots the rank for the duel's mode (`duelMe` or `logoDuelMe`); the existing finished-effect re-fetches and the template renders the diff (climbed = green +N, dropped = red -N, equal = ±0). Falls back to `—` for logged-out users or when either snapshot fails.
- **Record**: +1 W / +1 D / +1 L derived from `gameWinner()` — color-coded to match the existing result banner palette.

Also extended `DuelAnswerResult` to include the optional `xp` shape the backend already returns (matches `DuelService.submitAnswer` response — additive type change, no breaking effect on existing consumers).

The Back button reuses the existing `goBack()` method which already handles all phases (forfeit during active, abandon during pre-game, navigate-to-lobby on finished).


## [0.10.0.54] - 2026-05-07

### Changed — Standard Duel queue now uses the floating queue widget (issue #152)

Tapping Find Duel in the standard-duel sheet was directly creating a duel and navigating into the in-page queue UI on `/duel/:id`. That diverged from Logo Duel, which already hands off to `QueueStateService.startQueue(...)` so the floating glass widget owns the searching/reserved state. `DuelLobbyComponent.joinQueue()` now delegates to the same service for both `'standard'` and `'logo'` game types: closes the play sheet, starts the queue, and lets the widget drive the rest of the flow (including the navigate-on-active step). The 429 cooldown path stays accurate because `startQueue` already calls `applyDuelQueueBlockFromError` internally; backend errors surface via toast (mirrors `logo-quiz.onFindDuel`) instead of the now-closed sheet's inline `error()` text.


## [0.10.0.53] - 2026-05-07

### Added — Bottom-nav Daily tab now shows a pending-questions dot (issue #154)

Each day at 1AM a fresh batch of Today-in-Football daily questions and a new News round are generated. There was no signal in the chrome that those were waiting to be played, so users had to remember to open the Daily tab. The bottom-nav Daily tab now shows the same 8×8 unread dot the top-nav bell already uses (`.top-nav__bell-dot` → `.bottom-nav__dot`), drawn whenever EITHER:

- today-in-football has questions (`daily.getMetadata().count > 0`) AND the local completion marker (`daily:completed:YYYY-MM-DD`, set by `DailyComponent`) is absent for today, OR
- the user has any news questions remaining for the day (`news.getMetadata().questions_remaining > 0`).

Implementation:

- **`frontend/src/app/core/daily-indicator.service.ts`** (new) — `providedIn: 'root'` service exposing a `hasPending` signal. Combines daily metadata (server-side count + local completion flag) with news metadata (server-side per-user remaining). Refreshes via the existing `DailyApiService` / `NewsApiService` shareReplay caches, so concurrent callers collapse to one network round-trip. `notifyLocalCompletionChanged()` lets a future caller drop the dot instantly without a network hit.
- **`shell.ts`** — injects the service. Calls `refresh()` once after `auth.sessionReady`, and again on every NavigationEnd to `/` or `/today` so the dot reflects fresh state when the user returns from playing.
- **`shell.html`** — wraps the tab icon in `.bottom-nav__icon-wrap` and renders a conditional `.bottom-nav__dot` only on the `/today` tab when `dailyIndicator.hasPending()`.
- **`shell.css`** — adds the two new classes; dot styling mirrors `.top-nav__bell-dot` for visual consistency.


## [0.10.0.52] - 2026-05-07

### Fixed — Online lobby play sheet no longer pops the soft keyboard on iOS (issue #155)

Tapping PLAY in the Online 1v1 lobby was opening the bottom sheet AND the iOS soft keyboard, with focus falling somewhere outside the dialog so a tap on the neutral sheet area didn't dismiss the keyboard either. The dialog used `cdkTrapFocusAutoCapture`, which auto-focuses the first tabbable element inside the trap; on the same user-gesture window as the PLAY tap, iOS WKWebView treated that as user-initiated focus on the invite-code `<input>` and inflated the keyboard. The auth-modal already solves the equivalent problem with explicit blur + tap-to-dismiss; the play sheet now mirrors that pattern.

- Removed `cdkTrapFocusAutoCapture` (kept plain `cdkTrapFocus` for tab cycling). The dialog container itself gets `tabindex="-1"` and is focused programmatically on open via `queueMicrotask` so the trap boundary applies without yanking focus into a text input.
- `openPlaySheet()` blurs any active `<input>` / `<textarea>` / `[contenteditable]` BEFORE rendering the sheet so a stale keyboard from a previous screen doesn't carry across.
- `closePlaySheet()` blurs the active input before restoring focus to the trigger button — backdrop tap and ESC both go through this path, so the keyboard collapses on close.
- Added `dismissKeyboardOnSheetTap($event)` bound to the sheet container: taps on non-interactive sheet space (anything that's not an input/button/link) blur the active input. Direct port of `auth-modal.dismissKeyboardOnTap`.


## [0.10.0.51] - 2026-05-03

### Fixed — iOS: double-tap below bottom-nav no longer zooms / displaces fixed chrome

Double-tapping the home-indicator strip just under the bottom-nav (or the safe-area band above the top-nav at the notch / Dynamic Island) was triggering WKWebView's double-tap-to-zoom. The page would scroll/zoom to "fit" the tapped chrome element, and the misalignment of the visual viewport against `position: fixed` ancestors persisted across route changes — the top-nav appeared lower and the bottom-nav slid below the visible viewport, while the routed content rendered correctly. The existing `html, body { touch-action: manipulation }` rule in `_reset.css` is shipped but WebKit doesn't reliably propagate ancestor `touch-action` to `position: fixed` descendants for double-tap-zoom suppression — the value must live on the touched element itself. Added `touch-action: manipulation` directly to `.bottom-nav`, `.bottom-nav__pill`, and `.top-nav`. Pinch-to-zoom remains enabled (per the deliberate accessibility choice documented in the existing reset comment).


## [0.10.0.50] - 2026-05-03

### Fixed — Today-in-Football generator gated by integrity verifier; pool prompt catches "Italian club" / Spanish-answer constraint mismatches

Two related bugs surfaced today: (1) pool question `7af257e6` ("Which Italian club did Steaua București defeat in the 1986 European Cup Final?" → `Barcelona`) — the answer is factually correct but Barcelona is Spanish, not Italian. The integrity verifier had run and approved it because each individual fact was true; the prompt never asked whether the answer satisfied the question's *constraints*. (2) Today's `daily_questions` row contained a circular "On May 3, 1961, which team won the UEFA Cup Winners' Cup, beating Fiorentina?" → `Fiorentina`, plus two date hallucinations — because `today.generator.ts` called the LLM without web-search grounding *and* skipped `QuestionIntegrityService.verify()` entirely (DailyModule never imported QuestionsModule).

Fixes:

- **`question-integrity.service.ts`** — Added a CONSTRAINT-MISMATCH CHECK to the system prompt. The verifier now flags adjective/nationality/era/role mismatches and either rewrites the question text (`correctedQuestionText`) or rejects when no minimal edit makes it coherent. Also explicitly rejects circular framings (correct_answer appearing as a constraint inside the question).
- **`today.generator.ts`** — Switched from `generateStructuredJson` to `generateStructuredJsonWithWebSearch` (Vertex AI Gemini + Google Search grounding) so the LLM looks up real "on this date" events instead of hallucinating from training memory. Then runs each generated question through `QuestionIntegrityService.verify()` and applies corrections or drops invalid ones. A cheap regex pre-flight catches the most obvious circular questions before paying for verifier tokens.
- **`daily.module.ts`** — Imports `QuestionsModule` so `TodayGenerator` can resolve `QuestionIntegrityService` via DI.
- **`daily.service.ts`** — `onModuleInit` now logs whether `ENABLE_INTEGRITY_VERIFICATION` is on at boot (not just during the 1AM cron). Makes post-deploy verification a one-grep operation in Railway logs.
- **`generation-version.config.ts`** — Bumped `GENERATION_VERSION` to `3.2.0` so questions vetted by the stricter prompt are distinguishable from the looser-prompt 3.0.x cohort.
- **`scripts/test-integrity-verifier.ts`** — New one-shot diagnostic. Loads any pool question by id and runs the live verifier against it. Empirically confirmed against `7af257e6`: the patched verifier returns `correctedQuestionText: "Which Spanish club did Steaua București defeat in the 1986 European Cup Final?"` — exactly the minimal-edit behaviour the prompt asks for.

Today's broken `daily_questions` row for 2026-05-03 is intentionally left untouched — tomorrow's 1AM cron will pre-generate a clean v3.2.0 row. Optional follow-up: run `pool:verify-integrity --version 3.0.1 --apply` to flush the 230 HISTORY questions at 3.0.1 through the patched verifier (~55min Vertex AI calls). Not in this PR.

## [0.10.0.49] - 2026-05-03

### Fixed — iOS launch splash: replace placeholder Capacitor glyph with branded "Floodlit Arena" image

The iOS LaunchScreen and Capacitor native splash were both rendering the default Capacitor scaffold placeholder (small cyan `✕` on white) — which read as "no splash, just the default icon" to users. Both layers reference `Splash.imageset/splash-2732x2732.png`, which was never replaced after the March 25 scaffold. Replaced all three @1x/@2x/@3x slots with a 2732×2732 PNG: a dark "Floodlit Arena" backdrop generated via Vertex Imagen (`imagen-3.0-generate-002`) — deep matte black with a soft floodlight glow from above and a subtle iOS-blue rim — composited with the canonical StepOver brand mark (`stepover-logo-master.png`) inverted to white at the 28% center. New re-runnable generator at `backend/scripts/generate-ios-splash.ts` uses the existing Vertex AI service-account auth pattern from `generate-app-logo.ts` (no Gemini API key path); preview output goes to a gitignored `_splash-output/` sibling of `_logo-output/`. No code changes needed — the launch storyboard already references `image="Splash"`. `npx cap sync ios` was run so Pods + project references are current.

## [0.10.0.48] - 2026-05-03

### Changed — Top-nav: Quiet Utility pill chrome (Variant C)

Redesigns the persistent top-nav chrome for logged-in users. Three-target identity cluster (avatar + username + Lv) collapses into one 44px avatar pill (left slot) — a single `<a routerLink="/profile">` containing a 36px avatar with 2px tier-color ring, stacked LV label + number, and a 12px solid gold Pro dot using `var(--color-pro)` (fixes previous hardcoded `#f59e0b` amber on the old crown badge). Persistent `STEPOVR.` watermark centered absolutely in the 60px chrome (Alfa Slab One 13px via `--font-display`, `--color-fg-muted`, accent period) — hidden below 360px to prevent pill collision. Bell notification badge replaced with an 8×8 dot (count moves to `/notifications`). Cog button adopts the same `.top-nav__icon-btn` shape as the bell. Avatar pill gets `:focus-visible` and hover styles. `ProService.statusLoading` signal added (first-load-only — foreground refreshes do not re-trigger) to drive a pending shimmer on the Pro dot. Chrome stays at 60px per the updated DESIGN.md mobile spec. Logged-out chrome and Edit Profile modal untouched.

## [0.10.0.47] - 2026-05-03

### Fixed — Online game now reuses `<app-board>` for board + spectate phases (#142)

`/online-game` rendered its own bespoke board grid instead of the Liquid-Glass `<app-board>` used by `/game` — same gameplay, two different UIs, ~100 lines of duplicate grid markup. `OnlinePlayComponent` now provides `GAME_STORE_TOKEN` aliased to its `OnlineGameStore` instance and renders `<app-board />` for both `board` and `spectate-board` phases. `OnlineGameStore` exposes the surface the shared `BoardComponent` expects (`boardState`, `players`, `currentPlayer`, `currentStreak`/`totalAnswered`/`accuracy` zeroed online, `disarmDouble`, `endGame`, `isLocalPlayer`); player order is normalized so the local user is always slot 0, preserving the "you on the left, opponent on the right" online convention. `GameStore.isLocalPlayer()` added (always `true` for hot-seat) so the same template gates uniformly. `BoardComponent` gates the 2× button (`isActivePlayer && isLocalPlayer`) and cell selection (`canPickCells()`) so spectators see a read-only board. The spectator "their turn" hint floats above the board's bottom edge with `bottom-0 + pb-safe` so it respects the iPhone home-indicator inset.

## [0.10.0.46] - 2026-05-03

### Changed — Bottom-nav: real Pro tab replaces "coffee" upgrade badge

The free-tier upgrade button rendered as a circular gold "coffee" badge with no label, sitting awkwardly between the bottom-nav tabs. It now renders as a proper bottom-nav tab — `workspace_premium` icon + "Pro" label, full tap-target, with a spinner replacing the icon while a purchase is in flight (`data-loading` attr + `aria-label` driven by translations). Aria-hidden state added on the nav itself when `shellUi.hideBottomNav()` is true so screen readers don't announce a hidden bar.

### Changed — Nav label rename: Casual → Daily, Rank → Board, Profile → Me

`navCasual` is now `navDaily` (matches the `/today` route purpose), `navRank` is now `navLeaderboard` rendered as "Board" (route + label aligned), `navProfile` shortens to "Me" for tap-target visual balance. New keys `navPro` and `navProUpgradeAria` added for the Pro tab. `today.html` H1 updated to consume `navDaily` so the page title and nav tab stay in sync. `ShellComponent.NavTab.labelKey` union narrowed to the surviving keys; `labelFor()` helper introduced because Angular's strict template type-checker rejects computed-key indexing into `as const`-typed `TRANSLATIONS` (TS7053) — moving the lookup into a TS method body lets the `keyof` check resolve.

### Docs — Top-nav Quiet Utility design spec + PRODUCT.md committed

The full top-nav Quiet Utility design spec (`docs/superpowers/specs/2026-05-02-top-nav-quiet-utility-design.md`), bottom-nav active-states mockup (`docs/mockups/bottom-nav-active-states.html`), and `PRODUCT.md` strategic doc are now tracked. The actual top-nav component refactor (avatar pill, STEPOVR. watermark, 56px height) is **not** in this PR — only the bottom-nav Pro tab + nav label rename. The top-nav refactor remains TBD on a follow-up branch. Two related TODOs captured in `TODOS.md`: H1 audit on detail routes (post top-nav refactor) and tier-promotion body-side celebration screen.

## [0.10.0.45] - 2026-05-02

### Fixed — Duel "Random Opponent" no longer leaves both players stuck on the searching screen (#144)

Two players hitting the random-opponent button within ~50ms of each other both saw an empty queue, both inserted `waiting` rows, and both got stranded on the "Searching for opponent" screen because `joinQueue` only pairs when one user finds an existing waiting row — there was no background sweep to merge two simultaneous hosts. Hitting back from that screen left scores at 0–0, which the frontend's `gameWinner` computed renders as `'draw'`, surfacing the "draw on a match that never happened" complaint in the bug report. Wrapped the search-then-create critical section in a Redis distributed lock keyed by `gameType` (`duel:queue:{type}`, 5s TTL, ~3s wait window with 50ms polling). Concurrent joiners now serialise: first one creates the waiting row, second one sees it and joins. Lock holds only for the candidate scan + insert, not the slow question-draw or push fan-out, so steady-state throughput is unaffected. Falls through gracefully if Redis is unavailable.

### Fixed — Server-side enforcement of the free-tier active-online-games cap (#51)

`MAX_ONLINE_GAMES_REACHED` was enforced only client-side. The frontend's `online-lobby.ts` mapped the error code, but a `grep` of `backend/src` for the string returned zero hits — a curl/Postman call to `POST /api/online-games`, `/queue`, or `/join` could create unlimited active games and bypass the Pro upsell entirely. Added `OnlineGameService.assertUnderCap(userId)` which calls the existing `getGameCount()` and throws `BadRequestException({ message: 'MAX_ONLINE_GAMES_REACHED' })` when a free user is at the cap. Wired into `createGame`, `joinByCode`, and `joinQueue` before the insert so all three entry points respect the same gate. The error code matches what the frontend already maps, so the existing "limit reached" toast surfaces unchanged. Race window between the count check and the insert is acceptable for a soft revenue gate; a unique partial index is the proper next step if the race surfaces in production.

### Changed — Logo Quiz Duel reuses the same crest hero + autocomplete input as solo logo quiz (#143)

Logo Quiz Duel rendered a bare `<input type="text" placeholder="Type your answer...">` with an arrow `→` submit button — no team-name dropdown, no crest hero, no parity with the solo logo quiz which uses the shared `<so-body-logo>` component (12.5rem crest with halo + "Club name" autocomplete that opens upward on mobile). When the active duel question has an `image_url` (the logo-quiz signal), `duel-play.html` now mounts `<so-body-logo>` with the same `[suggestions]` / `[showSuggestions]` wiring solo uses; non-logo duels keep the bare-input composer. Team-name dictionary is fetched lazily on the first logo question via `LogoQuizApiService.getTeamNames()` so non-logo duels skip the round trip. Status messages (timeout, wrong-answer shake, lost-race notice) move outside the question card so both branches render them.

### Deferred — Online-game `/online-game` board UI consistency with `/game` (#142)

The fix requires non-trivial work: `OnlineGameStore` is missing `boardState`, `doubleArmed`, `currentStreak`, `accuracy`, `totalAnswered`, and `currentPlayerIndex` signals that `BoardComponent` reads, and `OnlineBoardCell` and `BoardCell` shapes diverge (different category-label / difficulty fields). Either `BoardComponent` needs to render conditionally without per-player stats, or `OnlineGameStore` needs to grow the missing computed signals — both touch hot multiplayer paths and warrant a focused PR with manual cross-mode QA. Tracking in the issue.

## [0.10.0.44] - 2026-05-02

### Fixed — Pro entitlement no longer goes stale after a successful IAP purchase

After a user completed a monthly or lifetime purchase, `IapService.onApproved` POSTed the receipt to `/api/subscription/validate-receipt` (which flipped `is_pro = true` server-side) but never told `ProService` to re-fetch. The `effect()` in `ProService` only reloads when `auth.user()?.id` changes, which doesn't happen on purchase — so `proService.isPro()` stayed `false` until the next sign-in or app restart, and any UI gate reading the signal lied for that entire window. `IapService` now injects `ProService` and awaits `proService.refreshStatus()` after receipt validation; the new `refreshStatus()` clears the inflight cache so the reload actually fires even if a previous load already completed for the same user.

### Added — Foreground refresh for Pro state on Capacitor

`ProService` now binds a Capacitor `appStateChange` listener and calls `refreshStatus()` whenever the app returns to the foreground (native only — web reload already rehydrates state). Belt-and-suspenders for two scenarios: (1) a subscription expires while the app is backgrounded — UI catches up immediately on next foreground; (2) the post-IAP `refreshStatus()` failed transiently — foregrounding recovers entitlement on next activation.

### Changed — Extract `DuelQuotaService` from `ProService`

Duel-queue cooldown (`isDuelQueueBlocked`, `duelQueueRetryLabel`, `applyDuelQueueBlock`, `applyDuelQueueBlockFromError`) and daily-quota state (`dailyDuelsRemaining`) moved to a new `DuelQuotaService` at `frontend/src/app/core/duel-quota.service.ts`. They lived on `ProService` only because they shared the `/api/subscription/status` HTTP envelope — but the cooldown applies to free *and* pro users, so the colocation was a domain miscategorisation. `ProService.loadStatus()` still owns the single fetch and dispatches the duel fields to `DuelQuotaService.applyStatus(...)`. Consumers updated: `home.ts`, `duel-lobby.ts/html`, `logo-quiz.ts/html`, `queue-state.service.ts`, plus the duel-lobby spec mocks split across both providers. ProService's surface shrinks to entitlement-only (`isPro`, `purchaseType`, `subscriptionExpiresAt`, `triggerContext`, `showUpgradeModal`).

### Removed — Manual `Authorization: Bearer` headers in ProService and IapService

`auth-token.interceptor.ts` already overwrites the `Authorization` header on every request to `environment.apiUrl` with a freshly-resolved JWT (via `auth.freshToken()`). The manual `headers()` helpers in `pro.service.ts` and `iap.service.ts` built a stale Bearer from the cached `accessToken` signal that the interceptor immediately discarded — pure noise plus a real risk of confusing future maintainers. Both helpers and their `AuthService` field dependencies removed; the interceptor remains the single source of truth for outbound auth.

## [0.10.0.41] - 2026-05-02

### Fixed — Daily metadata count stuck at 0 (missing prod migration)

Migration `20260619000000_daily_questions_headline.sql` had been committed to repo but never applied to prod. The `getMetadata()` SELECT and `saveForDate()` UPSERT both reference the missing `headline` column, so every read errored back to `count: 0` and every write silently failed — meaning the row was never persisted even after a user generated and played 8 questions. Applied the migration; future generations will save and the metadata count will populate.

### Added — Server-side answer validation + XP for the Daily mode

Daily previously had no answer-submission endpoint at all — `daily.controller.ts` exposed only `GET /questions` and `GET /metadata`, and the Angular component graded answers locally. So even after a perfect run the user earned 0 XP, in violation of the "every question in every mode awards XP" rule. Added `POST /api/daily/answer` (auth-required) which validates against the saved `daily_questions` row, inserts a `user_daily_progress` row gated by a `(user_id, question_date, question_index)` primary key (so reload/replay can't double-claim), and awards XP via `XpService.awardForAnswer(..., 'daily')` plus a streak bonus computed from chronologically consecutive correct answers in `user_daily_progress`. New migration `20260620000000_user_daily_progress.sql` provisions the table with RLS `(select auth.uid()) = user_id`. Frontend `daily.ts` now flashes optimistically locally for instant feedback, then submits to the server; if the server disagrees, the verdict and score are reconciled, otherwise the optimistic verdict stands. Anonymous users keep playing locally with no XP (consistent with other anon-playable surfaces).

### Added — XP for the News mode

`news.service.ts:checkNewsAnswer` previously tracked progress, mode stats, and round-completion streaks but never invoked `XpService` — same "every mode awards XP" gap as daily. Wired `XpService.awardForAnswer(..., 'news')` to fire after the `user_news_progress` upsert succeeds (the existing `ON CONFLICT DO NOTHING` path already gates double-claim by returning null on duplicate). Added `getNewsAnswerStreak` which counts chronologically consecutive correct answers in the active round and feeds `awardStreakBonus`. `NewsAnswerResponse` extended with the same optional `xp` shape used by daily/solo. Frontend `news-mode.ts` flashes `lastXpGain` for ~1.5s and calls `profileStore.loadProfile()` so the top-nav level/XP bar reflects the award.

## [0.10.0.40] - 2026-05-02

### Fixed — `/api/daily/metadata` and `/api/news/metadata` no longer fire duplicate calls at boot

`TopNavComponent.ngOnInit` was calling `notificationsApi.refreshUnreadCount()` directly while `NotificationsApiService`'s constructor `effect()` on `auth.user()` was already firing the same call when the session resolved — two parallel paths into `buildFrontendNotifications()` meant both `dailyApi.getMetadata()` and `newsApi.getMetadata()` went out twice on every home-page entry. Removed the redundant top-nav call. Added in-flight request deduplication to both API services using `shareReplay({ bufferSize: 1, refCount: false })` plus `finalize()` for cache eviction — concurrent or near-concurrent subscribers (top-nav notifications + `/today`) now share one network request, and a fresh subscription after completion still triggers a fresh fetch. Pull-to-refresh continues to refetch outside the dedup window.

## [0.10.0.39] - 2026-05-01

### Fixed — Top-5 proximity matcher: "Inter Milan" no longer blocks "AC Milan"

Typing `milan` after Inter Milan is already filled now resolves to AC Milan instead of no-op'ing on the filled slot. `matchTop5Entry` accepts an optional `filledSlots` parameter and runs in two passes — Pass 1 considers only unfilled entries (so the second `milan` skips Inter and matches AC); Pass 2 falls back to filled entries so a re-typed already-found name still surfaces as a no-op signal instead of an incorrect wrong-guess penalty. Both `submitTop5Guess` call sites (`game.service.ts`, `online-game.service.ts`) wired through.

### Fixed — Top-5 proximity matcher: tier-based scoring beats first-acceptable-wins

Typing `ronaldo` no longer matches Ronald Koeman over Cristiano Ronaldo. The matcher now scores every entry across all match kinds (exact full / exact last / exact first / compound suffix / multi-word prefix / reverse-prefix qualifier / fuzzy variants) and returns the entry with the strongest tier instead of the first one to satisfy any tier. Exact-last-name match (tier 1) on Cristiano Ronaldo correctly beats fuzzy-first-name match (tier 9, Levenshtein 1) on Ronald Koeman.

### Changed — Unified proximity engine across single-answer and Top-5 questions

Extracted a single private `scoreCandidate` tier scorer that powers all three matchers: `validateFuzzy` (default-fuzzy categories like HISTORY, GEOGRAPHY), `validatePlayerName` (PLAYER_ID), and `matchTop5Entry` (TOP_5). Same correct answer + same submitted text now produce the same outcome regardless of category.

### Added — Reverse-prefix qualifier support in Top-5

Top-5 now accepts qualifier-word inputs the single-answer matcher always supported. Entries `[Roma, Lazio, ...]` plus submitted `"AS Roma"` resolves to Roma at tier 5 (was -1 before). Same for `"FC Bayern"` → Bayern, etc.

### Changed — Tightened PLAYER_ID fuzzy guard on short last names

The PLAYER_ID matcher previously matched fuzzy on last names of any length, so `"Lo"` matched `"Mo Li"`. The unified engine now requires last-name length > 4 for the fuzzy-last tier, eliminating a class of false positives. Existing fuzzy matches on real players (`"Mesdi"` → `"Lionel Messi"`, etc.) unaffected.
## [0.10.0.38] - 2026-05-01

### Added — Canvas-aligned `<app-game-question>` shell

The question screen is now a single component with a chrome dispatcher and per-category bodies. Mode-specific chrome (solo / duel / 2P) mounts based on `mode()` + presence of `currentPlayer` / `opponent`; legacy modes (mayhem / news / blitz) keep working through a fallback chrome. New per-category bodies — `body-mc`, `body-classic`, `body-logo`, `body-hol`, `body-player-id`, `body-guess-score`, `body-top-5` — own their own input state and reveal UI. Extras (`gq-armed-banner`, `gq-fifty-fifty-cta`, `gq-report-footer`, `gq-loading-body`) wire in independently. The `/game` 2P phase board now consumes the same shell.

### Added — `scoringMode` input on solo chrome

`<gq-chrome-solo>` accepts `[scoringMode]` ('elo' | 'points'). Suffix on the per-question delta now switches between `ELO +12` and `PTS +12`. The shell derives it from `mode()` automatically — `2p-*` and `mayhem` get `'points'`, everything else stays `'elo'`. Default preserves the historical "ELO" rendering for callers that don't pass it.

### Changed — Question-screen design tokens + No-Line Rule

Every body component now renders typography, mode tints, and surfaces from the unified `--gq-*` token set instead of inline hardcoded values. Applied DESIGN.md's No-Line Rule across the shell + bodies (no decorative dividers; hierarchy comes from spacing + scale). Question-text typography unified across categories so HIGHER_OR_LOWER, 50-50, and TOP_5 read with the same weight + scale. The 50-50 CTA copy and HOL fallback strings are now consistent.

### Changed — body-player-id + chrome-solo polish

`body-player-id` now renders `question.image_url` when present. Chrome-solo's EXPERT difficulty maps to the `--hard` tier so the visual escalation matches the difficulty band.

### Fixed — body-top-5 wrong-guess tracking

`@for` over `wrongGuesses` now tracks by `$index` instead of `w.name`. Duplicate wrong guesses no longer dedupe in the DOM, so the visible chip count matches `livesLeft`.

### Removed — Dead CSS + unused imports

Trimmed dead styles in `game-question.css` and dropped imports that the canvas-aligned refactor made unreachable.

### Documentation — Question screen tokens

Document the new `--gq-*` design tokens (typography, mode tints, surfaces) under a dedicated DESIGN.md section so every body component speaks the same vocabulary.

## [0.10.0.37] - 2026-04-28

### Changed — Capacitor 8 upgrade

Upgraded Capacitor to v8 across iOS and Android projects. Dropped unused `push-notifications` plugin patch (`@capacitor-community/admob` patch removed). iOS Podfile now ships an inline-commented `CapacitorFirebaseAnalytics/Analytics` subspec patch and a portable BSD/GNU `sed` invocation in `cap:sync` so syncs work on macOS and CI Linux runners alike.

### Added — Splash screen lifecycle hardening

Manual splash hide with an idempotent backstop timer that survives multiple invocations and is cleared on app destroy. Analytics dynamic import errors are caught so a missing native module can't keep the splash alive.

### Performance — Lazy Capacitor plugin loading

Heavy Capacitor plugins (push notifications, AdMob, Firebase Analytics, etc.) are now dynamic-imported on first use instead of pulled in at boot, reducing initial JS execution and time-to-interactive.

### Changed — Pre-production UX polish

- **Onboarding:** restyled flow with new copy, behavior, and CSS hierarchy.
- **Auth modal & upgrade modal:** redesigned layouts, refined glass treatment, expanded interaction logic.
- **Home / Login / Profile / News mode / Logo Quiz / Game question / Join-invite:** spacing, hierarchy and micro-interaction tweaks aligned with the Apple Liquid Glass direction.
- **Push notifications, particle burst, achievement unlock, error interceptor:** smaller refinements for reliability and feel.
- New `SoKeyboardAwareDirective` for native-feeling input handling and a dedicated `auth-token.interceptor` separating token attachment from error handling.

### Changed — Online game backend

Updates to `online-game` controller and service supporting the refreshed join/invite UX.

## [0.10.0.36] - 2026-04-28

### Changed — Auth modal redesign

Full redesign of the auth modal: new layout, expanded interaction logic, and a refined glass / CSS treatment that matches the Apple Liquid Glass direction in `DESIGN.md`. New methods on `AuthService` and `AuthModalService` back the redesigned flows.

### Changed — Top-nav simplification

Stripped the top nav of in-component clutter — template and TS shrunk substantially and CSS reduced by ~80%. Hierarchy now leans on the shell layout instead of duplicating navigation chrome inside the component.

### Changed — Profile + Logo Quiz polish

- **Profile:** new sections in the template/CSS and expanded component state.
- **Logo Quiz:** reworked component logic and template for a cleaner round flow.

### Changed — Duels + Analytics

- Small flow and state fixes across `duel-play`, `duel-lobby`, and `duel.store`.
- New event tracking added to the analytics feature.

### Chore

- Bumped Android `build.gradle` and iOS `project.pbxproj` for the native shells.
- Added `.github/copilot-instructions.md` (Codacy + design context for GitHub Copilot).

## [0.10.0.35] - 2026-04-27

### Fixed — Queue: can't rejoin after browser refresh

User report: after refreshing the page while in queue, clicking Find Duel again did nothing visible (or silently navigated to a stale duel).

**Root cause**

The boot probe in `QueueStateService.init()` filtered `listMyGames()` to `waiting`/`reserved` only — it skipped `active`. But the backend's singleton guard in `duel.service.joinQueue()` includes `active`. After a refresh:
- An in-flight `active` duel would render the widget hidden, then trap the next Find-Duel tap (server returns the active row → frontend silently navigates).
- A `reserved` row whose 10s acceptance window had expired would also block new joins until cron eventually swept it.

**The fix**
- `init()` now detects `active` games and navigates to `/duel/:id` immediately with a "Resuming your active duel…" toast (no more silent yank).
- `hydrateFromGameId()` proactively calls `abandonGame` on stale `reserved` rows (`secondsRemaining <= 0`) so the singleton guard clears. Toasts a recoverable error if abandon fails for non-already-handled reasons.

### Changed — Queue widget: collapse-to-pill, iOS-style drag handle, warning-orange match-found semantics

Redesign pass on the floating queue widget:
- **Color semantics fixed.** Match-found state no longer reuses `--color-destructive` (#ef4444 red) — that token's job is errors and losses. Now uses `--color-warning` (#FF9500 orange) so red elsewhere in the app keeps meaning what it means.
- **Countdown is now the dominant element.** Bumped from 12px (`--text-label-md`) to 28px (`--text-headline-md`) with `Space Grotesk` tabular-nums. Urgent ≤5s state pulses via `drop-shadow` glow + opacity instead of red-on-red text (which was unreadable against the warning bg).
- **Collapse-to-pill mode.** Tap the new `–` button to collapse the strip into a 56×56 round badge anchored top-right. Tap to expand. Persists across refreshes; uses an independent drag position from expanded mode.
- **iOS sheet-style drag handle.** Top-edge bar makes draggability discoverable on touch (where `cursor: grab` is invisible). One-time onboarding hint appears 1.5s after first show, auto-dismisses after 4s.
- **Floating state visual polish.** When dragged off the docked default, the widget rounds to `--radius-lg` and gains a `--floodlit-glow` halo so it reads as a card instead of a broken nav strip.
- **`Waiting for opponent` is now a status pill, not a disabled button.** Semantically correct (it's a status, not an interaction) and includes a subtle blue dot pulse so users know the system is alive.
- **Position bounds-clamping.** Loaded drag positions outside the viewport reset to the docked default — prevents stuck-off-screen state from cross-device localStorage carry-over.

### Changed — Native app version bumped to 2.0.7 (Android versionCode 25, iOS MARKETING_VERSION 2.0.7)

Pre-existing native build version bump bundled in for upcoming TestFlight / Play Store release.

## [0.10.0.34] - 2026-04-26

### Fixed — Push notifications: duplicate services + opaque error logging (UNIMPLEMENTED on TestFlight/Android)

User report: every TestFlight install + Android release build logged `{"code":"UNIMPLEMENTED"}` twice at boot. Xcode-direct dev installs were fine.

**Root cause**

Two parallel push notification services existed and both fired at boot:
- `PushNotificationService` (singular, `push-notification.service.ts`, wired in `app.ts:53` via `effect(() => user)`)
- `PushNotificationsService` (plural, `push-notifications.service.ts`, wired in `shell.ts:47` via `ngOnInit`)

Both called `FirebaseMessaging.requestPermissions()`, `getToken()`, and `addListener()` — exactly the duplicated UNIMPLEMENTED log lines the user observed. The catch-all `try/catch` swallowed everything as a single "init failed" line, so we couldn't tell WHICH FirebaseMessaging method was actually throwing.

**The fix**
- Deleted `frontend/src/app/core/push-notification.service.ts` (the older, redundant copy).
- Removed its import + injection + `effect`-driven init from `app.ts`.
- Kept the newer `PushNotificationsService` as the single source of truth (already wired in `shell.ts`).
- Wrapped each `FirebaseMessaging.*` call in `push-notifications.service.ts` in its own try/catch with structured method-name logging via `logCapacitorError(method, err)`. The next failure will tell us exactly which call broke (e.g. `[PushNotifications] {"method":"getToken","code":"UNIMPLEMENTED",...}`) instead of an opaque "init failed".

**The deeper issue (user must address)**

The Xcode-dev-works / TestFlight-+-Android-release-broken pattern is the classic symptom of a native bridge that's out-of-sync with the JS bundle. The new `@capacitor-firebase/messaging` calls landed in JS but the native shell shipped to TestFlight is from an older `npx cap sync` run that doesn't have the corresponding plugin registrations. Required local steps before the next TestFlight upload:

```bash
cd frontend
npx cap sync
cd ios/App && pod install && cd ../..
# Then re-archive in Xcode and re-upload
```

For Android:
```bash
cd frontend/android && ./gradlew clean && ./gradlew assembleRelease
```

After running these, the `{"code":"UNIMPLEMENTED"}` should disappear in the next build.

**Not the cause**: the in-flight telemetry feature (`backend/src/telemetry/`, `frontend/src/app/core/telemetry.service.ts`, modifications to `global-error-handler.ts`) is stashed locally on the dev machine and is NOT in any deployed build. Verified via `git show HEAD:frontend/src/app/core/telemetry.service.ts` → does not exist in HEAD.

## [0.10.0.33] - 2026-04-26

### Fixed — Backend CI: sync `package-lock.json` with new Apple IAP deps

`v0.10.0.32` added `@apple/app-store-server-library` to `backend/package.json` but the lockfile wasn't regenerated, so `npm ci` on GitHub Actions failed with "Missing: @apple/app-store-server-library@3.0.0 from lock file" (and the chain of transitives: `jsrsasign`, `base64url`, `node-fetch`, `@types/jsrsasign`, etc.). Backend build job stayed red and PR #133 couldn't merge. Ran `npm install --package-lock-only` in `backend/` to record the resolved tree without touching `node_modules`.

## [0.10.0.32] - 2026-04-26

### Fixed — B2/B3: Apple IAP JWS verification was using the wrong JWKS (App Store reject blocker)

**The bug**

Both `IapValidationService.verifyAppleJWS` and `SubscriptionService.handleAppleNotification` fetched their JWKS from `https://appleid.apple.com/auth/keys`. That endpoint serves the OIDC keys for **Sign-in-with-Apple**, NOT the App Store. App Store JWS payloads are signed by per-app intermediate certs whose chain terminates at one of three Apple root CAs (G2, G3, or the legacy classic root) and the chain is delivered in the JWS `x5c` header. The wrong-JWKS lookup never matched the signing key, so:

- Every real production receipt failed signature verification → `validateAppleReceipt` returned `invalidResult` → users couldn't activate Pro.
- Every App Store Server Notification V2 (REFUND, EXPIRED, DID_RENEW, GRACE_PERIOD_EXPIRED, etc.) failed verification → the handler `return`ed early → **refunds never revoked Pro, expirations never cleared status, renewals never extended subscriptions.**

This was a guaranteed App Store reject — Apple specifically tests that refunds revoke entitlement on submission.

**The fix**

- New dependency: `@apple/app-store-server-library@^3` — Apple's official Node.js library that handles cert-chain verification correctly via its `SignedDataVerifier`.
- New file: `backend/src/subscription/apple-jws-verifier.service.ts` — single shared verifier reused by IAP receipt validation and the ASN v2 webhook. Lazy + cached. Fail-loud when `NODE_ENV=production` but `APPLE_APP_ID` is unset (Apple's lib requires it for prod).
- New directory: `backend/src/subscription/apple-certs/` containing the three Apple root CA `.cer` files (G2, G3, classic) bundled into the repo. Bundled rather than fetched at runtime so a CDN outage can never silently disable IAP verification. README documents how/when to refresh.
- `IapValidationService.validateAppleReceipt` — replaced the bad `jose.createRemoteJWKSet` call with `appleJws.verifyTransaction()`. Bundle ID + product ID + environment checks kept as defense-in-depth even though Apple's lib also enforces them.
- `SubscriptionService.handleAppleNotification` — replaced the bad outer-JWS verify with `appleJws.verifyNotification()`. Also replaced the previous `jose.decodeJwt(signedTransactionInfo)` (decode-without-verify) with `appleJws.verifyTransaction()` so a tampered notification can no longer spoof `originalTransactionId` and revoke the wrong user's Pro.
- OCSP online revocation checks enabled — small latency cost on each verify, but catches Apple-revoked certs.

**Tests**

8 new specs in `apple-jws-verifier.service.spec.ts` covering: PRODUCTION-without-APPLE_APP_ID throws fail-loud (no SignedDataVerifier built), SANDBOX without APPLE_APP_ID is allowed, PRODUCTION with APPLE_APP_ID passes the numeric ID through, lazy + cached single-construction across calls, error propagation on transaction + notification verify, decoded-payload pass-through on success.

87/87 backend jest specs pass across `subscription | apple | iap | duel | logo | solo`. Backend tsc clean on touched dirs.

**New env var**

- `APPLE_APP_ID` — your numeric App Apple ID from App Store Connect (App Information page). REQUIRED when `NODE_ENV=production`. Apple's library enforces this so a sandbox-built verifier can't accidentally serve production.

**Out of scope (filed for follow-up)**

- `signedRenewalInfo` is still consumed via decode-without-verify in the original code (we did NOT introduce this; subscription auto-renew status doesn't currently drive any Pro logic). When it does, that path needs `verifyAndDecodeRenewalInfo` too.

## [0.10.0.31] - 2026-04-26

### Fixed — C3: server-side per-question timeout for logo-quiz (security)

A tampered client could win every logo-quiz question forever. The 30s timer lived only in the browser. Open devtools, `Promise.race` the timer against your `submit` call, send `timed_out=false` whenever you wanted, and the server happily scored your answer as correct. With every correct answer worth +ELO, that's an unlimited-ELO exploit on a free-to-play mode.

**The fix**
- New `LogoQuizService.MAX_THINK_MS = 32_000` constant (30s client UX + 2s network slack).
- After the binding check passes, the server computes `elapsedMs = Date.now() - servedAt` from the Redis served-at timestamp the binding check already reads. If `elapsedMs > MAX_THINK_MS` AND the client claimed `timed_out=false`, the server sets `effectiveTimedOut = true` — overriding the client's lie.
- `effectiveTimedOut` is threaded through ELO calculation, the `commit_logo_quiz_answer` / `commit_logo_quiz_hardcore_answer` RPC, the `recordAnswerOutcome` analytics row, and the response payload. Every downstream consumer sees the truth.
- A structured warn log (`event: 'logo_answer_server_timeout'`, includes elapsedMs + maxMs + clientClaimedTimedOut) fires whenever the server overrides a client lie, so we have observability on how often this is exploited in the wild.
- Trust kept where it should be: when the client says `timed_out=true`, we honor it without second-guessing (network drop / user gave up — they already lost the round).

**Why 2s of slack**
Client UX shows a 30s timer (`logo-quiz.ts:415`). A legitimate user submitting at t=29.5s with 600ms RTT arrives on the server at t=30.1s. We don't want to incorrectly force-timeout a real user. 32s is unambiguously late.

**Tests** — 4 new spec cases in `logo-quiz-binding.service.spec.ts`:
- `forces timed_out=true when client says false but elapsed > MAX_THINK_MS`
- `honors client timed_out=true regardless of elapsed time`
- `accepts a normal in-window submission (elapsed < MAX_THINK_MS)`
- `grants 2s slack past the 30s client timer (submission at 31s still scores)`

15/15 logo-quiz jest specs green. No DB migrations. No frontend changes.

## [0.10.0.30] - 2026-04-26

### Fixed — Tier 1 ship-blockers from /review (C1, C2, C8, C10)

**C1 — bot duel matches bypassed daily quota + no-show streak reset**
- `BotMatchmakerService.matchBotForDuel` flipped the row to `status='active'` directly without ever calling `consumeDuelTrial`. A free user could play unlimited bot duels (their `daily_duels_played` counter never advanced) and a user mid-cooldown-streak (2 consecutive no-shows) never had it reset by a bot match. Both gates were bypassable.
- After a successful bot fill, fire-and-forget `supabaseService.consumeDuelTrial(hostId)` — same contract as `DuelService.consumeTrialFor` for human-vs-human accepts.

**C2 — logo-quiz binding check fail-open on Redis outage (security)**
- `LogoQuizService.submitAnswer` had a try/catch around the Redis served-key lookup that set `redisAvailable = false` on throw, then conditioned the binding rejection on `if (redisAvailable && servedAt === null)`. Net effect: any Redis instability (or attacker-induced outage) opened a window where any authenticated user could submit any `question_id` and read `correct_answer + original_image_url + team_metadata` off the reveal path — defeating the v0.8.12.0 leak-strip hardening.
- Switched to fail-CLOSED: Redis throw → `ServiceUnavailableException` (HTTP 503), client retries once Redis recovers. Logo-quiz downtime during a Redis outage is acceptable; answer-reveal forgery is not.
- Updated `logo-quiz-binding.service.spec.ts` to pin the new fail-closed contract.

**C8 — `commit_solo_answer` silent CAS losses corrupted elo_history**
- The RPC did `UPDATE profiles SET elo = ? WHERE id = ? AND elo = p_elo_before` then `INSERT INTO elo_history (...)`. When the CAS predicate failed (concurrent solo writes for the same user), the UPDATE silently affected 0 rows BUT the INSERT still ran — leaving orphan `elo_history` rows claiming an ELO change that never happened. The caller saw `error: null` and had no signal anything was wrong.
- New migration `20260617000002_commit_solo_answer_cas_raise.sql` adds `IF NOT FOUND THEN RAISE EXCEPTION 'ELO conflict — retry'` between the UPDATE and INSERT — matches the pattern already used by `commit_logo_quiz_answer`. Skips the orphan insert AND surfaces the conflict.
- `SupabaseService.commitSoloAnswer` now detects the `ELO conflict` error message and emits a structured WARN (`event: 'solo_cas_conflict'` with user_id, elo_before/after, difficulty, correct) so we have observability on how often this fires in production.

**C10 — `incrementLogoQuizCorrect` read-modify-write race**
- Two correct answers from the same user landing close together both read `logo_quiz_correct = N` and both wrote `N + 1` — losing one of the increments. Counter slowly drifted below truth, breaking achievement triggers and profile stats.
- New migration `20260617000003_increment_logo_quiz_correct_atomic.sql` adds a `increment_logo_quiz_correct(uuid)` PL/pgSQL function: single atomic `UPDATE ... = COALESCE(col, 0) + 1 WHERE id = ? RETURNING col`. Pattern mirrors `increment_question_stats`.
- `SupabaseService.incrementLogoQuizCorrect` now calls the RPC; falls back to the old read-modify-write only if the RPC errors (defensive — same shape as `incrementQuestionStats`). Logs a warn if the fallback path is hit so we can spot a partial-deploy regression.

**Skipped this round**
- C9 (logo-quiz TS fallback discriminated-union return) — couldn't reproduce. `tsc --strict` is clean across `logo-quiz/*`. Will re-check on next /review run.

**Tests**: 75/75 pass across `duel | logo | solo`. Backend tsc clean on touched dirs.

## [0.10.0.29] - 2026-04-26

### Added — No-show cooldown surface, modal scroll-lock, duel-lobby polish

**Backend — no-show cooldown system wiring**
- `DuelProGuard` (`backend/src/auth/duel-pro.guard.ts`) — daily duel quota probe + 24h queue-block check via `check_duel_quota` RPC. Free users get 1 duel/day; 3 consecutive reservation no-shows trigger a 24h block. Pro users bypass.
- `SubscriptionController.getStatus` returns `duel_queue_blocked_until` so the frontend can render the cooldown banner and disable the queue CTA.
- `SupabaseService` gains `getDuelQueueBlockedUntil`, `consumeDuelTrial`, `recordDuelNoShow` helpers wrapping the SQL functions added in `20260617000000_duel_no_show_cooldown.sql`.

**Frontend — pro service + queue-state cooldown awareness**
- `pro.service.ts` — `applyDuelQueueBlockFromError(err)` parses 429 responses from the queue endpoints, surfaces a typed `DuelQueueBlock` signal so any consumer can render the cooldown badge consistently.
- `queue-state.service.ts` — wires the 429 handler so a server-side block cleanly unwinds the optimistic queue state and shows the user the unblock time.
- `duel-lobby.{ts,html,spec}` — surfaces the cooldown banner with countdown, disables the queue CTA while blocked, regression tests for the gated state.
- `duel-api.service.ts` — typed error path for 429 cooldown responses.

**Frontend — global modal scroll-lock**
- New `core/scroll-lock.service.ts` — body scroll-lock with refcount so nested modals nest cleanly. Used by `auth-modal`, `username-modal`, `donate-modal`, `achievement-unlock-modal`.
- `styles.scss` — `.modal-scroll-lock` utility + safe-area padding. Fixes background scroll bleed on iOS Safari + Capacitor WebView.

**Native config**
- `frontend/ios/App/App.xcodeproj/project.pbxproj` + `frontend/android/app/build.gradle` + `AndroidManifest.xml` — version code bump + permission tweaks for FCM background delivery.

**Misc**
- `logo-quiz.{ts,html}` — minor copy/style tweaks.

## [0.10.0.28] - 2026-04-26

### Fixed — 5 ship-blockers from /review (B1, B4, B5, C4, C5, C6)

**B1 — every duel question auto-timed-out (CRITICAL)**
- `DuelService.toPublicView` declared `questionStartedAt` / `questionTimeMs` / `serverNow` as required on `DuelPublicView` but never returned them. Frontend `timeLeft` computed `0` from question 1 → fired `timeoutQuestion` immediately on every question → no answer window. Every active duel was broken in production.
- Added `QUESTION_TIME_MS = 30_000` constant; `toPublicView` now returns `questionStartedAt: row.question_started_at`, `questionTimeMs: QUESTION_TIME_MS`, `serverNow: new Date().toISOString()` so the frontend's deadline-derived countdown actually works.

**B4 — `mode='duel_forfeit'` ELO inserts silently rejected**
- `elo_history.mode` CHECK constraint whitelisted only (`solo`, `logo_quiz`, `logo_quiz_hardcore`). The duel reservation forfeit path (`applyForfeitPenalty`) writes `mode='duel_forfeit'` rows; every insert hit Postgres 23514 and was swallowed by the fire-and-forget `.catch()`. No ELO ever deducted, no analytics row written.
- New migration `20260617000001_elo_history_mode_duel_forfeit.sql` drops the unnamed inline check and re-adds an explicitly named `elo_history_mode_check` allowing `'duel_forfeit'` (plus `NULL` for legacy rows). Applied to prod via MCP.

**B5 — out-of-order migration timestamp**
- `20260426210000_duel_no_show_cooldown.sql` had a timestamp earlier than the prod head (`20260616000001`). `supabase db push` would either skip it or apply it after newer migrations on a fresh environment, breaking ordering.
- Renamed to `20260617000000_duel_no_show_cooldown.sql`. Applied to prod via MCP and `schema_migrations.version` updated to match the file timestamp so file ↔ DB stays in sync.

**C4 — `submitAnswer` CAS race with abandon**
- The claim-the-question CAS update only filtered on `id` + `current_question_index` + `current_question_answered_by IS NULL`. A concurrent `abandonGame` that flipped status to `'abandoned'` could still let a winning answer write through, double-finalizing the game.
- Added `.eq('status', 'active')` to the CAS — the update aborts if status has already moved.

**C5 — `advanceTimedOutQuestion` CAS race with abandon**
- Same shape: timeout advance CAS lacked `.eq('status', 'active')`. A concurrent abandon could leave the game in `'abandoned'` AND the timeout advance could still write `status='finished'` if it was the last question.
- Added `.eq('status', 'active')` to the CAS.

**C6 — `abandonGame` reserved-state penalty doubled by cron**
- The reserved-state branch called `applyForfeitPenalty(userId)` and `recordNoShowFor(userId, 'abandon:reserved')` BEFORE flipping the row status. The `cleanupStaleReservations` cron (every 30s) and the in-memory reservation timer also call `applyForfeitPenalty` for the same user when they win the CAS race. Result: two −5 ELO writes (−10 total) and two no-show counter increments.
- Restructured the reserved branch to do the `status='abandoned'` flip FIRST as a CAS update (`.eq('status', 'reserved')`), and only fire `applyForfeitPenalty` + `recordNoShowFor` if WE won the CAS. Mirrors the active-state branch already in place.

## [0.10.0.27] - 2026-04-26

### Fixed — Duels stuck forever when both players go AFK mid-question

Active duels rely on the per-question 30s deadline to advance. Previously this deadline was enforced **only** by a client-side `setInterval` that called `POST /duel/:id/timeout/:qIndex` on expiry. Two failure modes left duels stuck in `status='active'` indefinitely:
1. Both players background the app or lose connectivity → no client fires the timeout endpoint → no advance.
2. Mobile background tabs throttle/pause `setInterval` → the displayed countdown effectively stops.

The duel cron we already had (`cleanupStaleReservations`) only covers the pre-game `reserved` status, not active questions.

**Backend (`backend/src/duel/duel.service.ts`)**
- New constant `DUEL_QUESTION_TIME_MS = 30_000` — single source of truth, also exposed to clients via `DuelPublicView.questionTimeMs`.
- **In-memory per-question forfeit timer** (`questionTimers` Map). Scheduled whenever `question_started_at` is set (`acceptGame` two-player flip, `markReady` activation, `submitAnswer` correct-answer claim). Bound to `(gameId, expectedQuestionIndex, expectedStartedAt)` — when the timer fires, `fireQuestionTimeoutIfStillCurrent` re-fetches the row and only proceeds if the question version still matches, so a stale q1 timer cannot incorrectly advance q2. Per-process — a Railway redeploy mid-question loses the timer; the foreground client's deadline-derived countdown will fire the `timeoutQuestion` endpoint as a fast-path to recover.
- `advanceTimedOutQuestion` refactored to return `{ advanced, updatedRow }` (uses `.select('*').single()` after the CAS update). On a successful advance it now schedules the **next** question's timer from the persisted `question_started_at` — same path used by the endpoint and the in-memory timer.
- `abandonGame` now uses a CAS-guarded status flip (`.eq('status', row.status)`) and only calls `finalizeDuelGame` when the CAS wins, preventing double-finalization races against `submitAnswer` / `advanceTimedOutQuestion` that may concurrently transition the game to `finished` between the abandon fetch and write.
- `abandonGame` cancels any pending question timer.
- **Leaving an active duel is now a forfeit** — opponent declared winner via the standard `finalizeDuelGame` pipeline (writes `match_history`, increments opponent's win counter, awards XP, fires achievements). The leaving player gets a recorded loss instead of a clean exit. Pre-game states (waiting / ready-up / reserved) keep their existing cleanup-only behavior since no scores have been counted. `finalizeDuelGame` source type extended to `'submit' | 'timeout' | 'abandon'` so analytics can distinguish the three end-of-game paths.

**Frontend — `duel-play.ts` leave handling**
- `goBack()` split into two paths based on phase: `forfeitAndStay()` for `active` / `answered` / `opponent-answered` (calls `abandonGame`, stays on the duel page so the user sees the "Duel Over — You Lost" finished screen), and `abandonAndLeave()` for pre-game `waiting` / `ready-up` (cleanup + navigate to lobby — no forfeit since no scores counted).
- Previously: leaving an active duel just navigated to the lobby with no consequences. Now: the opponent gets the win they earned by sticking around.
- `toPublicView` now includes `questionStartedAt`, `questionTimeMs`, and `serverNow` (for client clock-skew correction).

**Frontend (`frontend/src/app/features/duel/duel-play.ts`, `duel-api.service.ts`)**
- `DuelPublicView` interface gains the three new server fields.
- The local-counter-based `createGameTimer` is **removed** for duels. `timeLeft` is now a derived `computed` signal:
  ```
  deadline = questionStartedAt + questionTimeMs
  remaining = deadline - (Date.now() + serverClockOffsetMs)
  ```
  A 250ms `setInterval` only updates `nowTick` to force re-evaluation — it does not "drive" the countdown. When the app is backgrounded and the interval is throttled or paused, the moment it next ticks (or the user returns), the displayed value reflects the **true** remaining server time, not paused-counter time.
- `serverClockOffsetMs = serverNow - clientNow` recomputed on every fresh `gameView` payload, so device clock drift across long sessions stays corrected.
- `visibilitychange` / `focus` / `online` listeners trigger `loadGame` on resume so backgrounded clients immediately reconcile any missed Realtime events instead of waiting for the next poll.
- `timeoutQuestion` endpoint call retained as a **fast-path** (once-per-qIndex guard) — the server cron + in-memory timer still authoritatively advance, but the foreground client's call minimizes lag in the common case.

**Specs**: All 375 backend tests still pass.

## [0.10.0.26] - 2026-04-26

### Added — Queue widget: draggable + max z-index + symmetric-accept CTA swap

Three improvements to the floating duel queue widget driven by user feedback after the v0.10.0.25 overlap fix.

**Draggable (Angular CDK `cdkDrag`)**:
- Widget is now draggable anywhere within the viewport via `@angular/cdk/drag-drop`'s `cdkDrag` directive (boundary: `body`).
- Position persists in `localStorage` per device under key `so-queue-widget:position`. Survives state transitions, route changes, and reloads.
- `cdkDragFreeDragPosition` binds to the persisted position so re-mounts respect it.
- Built-in click-vs-drag threshold (5px) prevents accidental drags from a tap on Leave / Tap to Play.
- Drag UX: `cursor: grab` idle, `cursor: grabbing` while dragging, lifted `box-shadow` for tactile feedback, slide-in animation suppressed during drag so re-mounts mid-drag don't snap.

**Max z-index**:
- `z-index: 9999` (was 49). Widget now sits above top-nav (50), bottom-nav (40), modals, toasts, splash overlay. The user can park it anywhere on screen including over other chrome — it stays the most important transient state in the app while a queue is active.

**Symmetric-accept CTA swap (matches plan decision OV2=A)**:
- `QueueStateService.iAccepted` signal — tracks whether THIS player has tapped Accept on the current reservation. Set optimistically on `acceptMatch()` for zero-latency UI swap; cleared on accept failure (race with forfeit) and on widget state transitions.
- Server-state sync: `applyServerState` derives `iAccepted` from `game.reservation.hostAccepted` / `guestAccepted` based on `myRole`, so a hard-refresh during the reserved state lands on the correct CTA.
- Template: when `iAccepted=true`, the "TAP TO PLAY" primary button swaps to a disabled "WAITING FOR OPPONENT" ghost button. Countdown still ticks (the server still enforces the 10s window).
- Visual: new `.so-queue-widget--accepted` class softens the red-glass tint from `rgba(239,68,68,0.18)` to `rgba(239,68,68,0.10)` — signals "the urgency is now on the opponent, your job is done."

**Build verified**: tsc clean, ng build clean (only pre-existing warnings).

## [0.10.0.25] - 2026-04-26

### Fixed — Queue widget overlapped by top-nav

The floating queue widget was rendering at viewport top in normal flow, but `<app-top-nav>` is `position: fixed; top: 0; z-index: 50` so it floated over the widget — the widget's "In queue" label and Leave button were partially or fully obscured by the nav glass.

- **`so-queue-widget.{ts,html,css}`** — widget switched to `position: fixed; left: 50%; transform: translateX(-50%); z-index: 49` (sits one z-index below the top-nav so glass blur smears the widget edge into the nav above when both are visible).
- Top offset bound dynamically via `[style.top]` in template:
  - When top-nav is visible (home + any route that opts into `shellUi.showTopNavBar()`): widget anchors at `var(--top-nav-reserve)` (3.75rem + safe-area inset)
  - When top-nav is hidden (active gameplay screens): widget anchors at `env(safe-area-inset-top, 0px)` directly
- Dynamic offset uses the same `isHome() || shellUi.showTopNavBar()` logic as `shell.html`, so widget placement always tracks whatever chrome is actually rendered.
- Slide-in animation updated to combine the centering `translateX(-50%)` with the entrance `translateY` so the widget doesn't drift off-center during the 300ms reveal.
- Page content scrolls underneath the widget (transient overlay; ~56px occlusion at top is acceptable since widget only shows while a queue is active).

## [0.10.0.24] - 2026-04-26

### Docs — Pre-production push notification setup steps

Added items 36-38 to `pre-production.md`:
- **#36** Switch `aps-environment` entitlement from `development` to `production` before App Store submission. Notes the dependency on having a non-Sandbox-only APNs Auth Key in Firebase.
- **#37** Verify `FIREBASE_SERVICE_ACCOUNT_JSON` Railway env var's `project_id` matches `gen-lang-client-0272230126` (where iOS/Android apps are registered, NOT `stepovr-cb448`).
- **#38** Confirm Firebase Cloud Messaging API (V1) is enabled in the `gen-lang-client-0272230126` project.

Captures the production-readiness state from the `/review` push reconcile session so we don't lose it before App Store submission.

## [0.10.0.23] - 2026-04-26

### Added — Real FCM push delivery + queue widget review fixes

`/review` pre-landing pass on `feat/queue-widget` found three issues. Two auto-fixed, one (P0) prompted real infrastructure work per user decision R1=A.

**P0 — Push notifications were non-functional:** Pre-review, `NotificationsService.create()` only wrote to a DB table. There was no FCM/APNs sending mechanism in the codebase — no `firebase-admin`, no edge function, no DB trigger. The reservation push code from v0.10.0.19 created an in-app notification record but did not push to backgrounded devices. With the -5 ELO forfeit penalty (OV1=B) in place, this would have unfairly punished every backgrounded player.

**Backend — Firebase Admin SDK push delivery** (`backend/src/push/push.service.ts`):
- Installed `firebase-admin` v13.8.0
- `PushService` lazy-initializes Firebase Admin from `FIREBASE_SERVICE_ACCOUNT_JSON` env var. Fail-open: if env is missing, logs warn-once on boot and `sendPush` becomes a silent no-op (DB notifications still work; only background delivery degrades).
- `sendPush(userId, payload)` reads tokens via `getTokensForUser`, builds an FCM `MulticastMessage` with iOS APNs `contentAvailable=true` for background delivery + Android `priority=high`, sends via `admin.messaging().sendEachForMulticast()`.
- Invalid token cleanup: parses per-token failures from the response. Tokens with `messaging/registration-token-not-registered` or `messaging/invalid-registration-token` errors are deleted from `device_tokens` so the next send doesn't waste quota.
- `NotificationsService.create()` (`backend/src/notifications/notifications.service.ts`) now calls `pushService.sendPush()` after the DB insert succeeds. Fire-and-forget — push failures don't roll back the in-app notification.
- `NotificationsModule` imports `PushModule`. `notifications.service.spec.ts` updated to mock `PushService` (20 instantiations patched).

**Frontend — Capacitor + FCM token registration** (`frontend/src/app/core/push-notifications.service.ts`):
- New `PushNotificationsService`. On app boot (after `auth.sessionReady`):
  1. Skip on web (`Capacitor.isNativePlatform() === false`)
  2. Request permissions via `@capacitor-firebase/messaging`
  3. Get FCM token, POST to `/api/push/register`
  4. Subscribe to `tokenReceived` for token rotation (Firebase rotates periodically; re-register on each)
  5. Subscribe to `notificationActionPerformed` for tap deep-linking — reads `data.route` from the push payload and navigates via Angular Router. Reservation pushes carry `route: /duel/{gameId}`, so the user lands directly on the duel page ready to accept.
- Idempotent `init()` — safe to call multiple times. `unregister()` for logout flow.
- Wired into `ShellComponent.ngOnInit` alongside `queueState.init()`.

**P1 — `derivePhase` missing 'reserved'** (`frontend/src/app/features/duel/duel.store.ts:41-49`): Function fell through to `'active'`, so a hard-refresh on `/duel/:reservedGameId` during the 10s window rendered "Loading question..." indefinitely. Auto-fixed: added `if (view.status === 'reserved') return 'waiting';` so users see the existing waiting UI until status flips to `'active'` or `'abandoned'`.

**P3 — `applyForfeitPenalty` invariant comment** (`backend/src/duel/duel.service.ts`): Added documentation block explaining that the read-modify-write on `profiles.elo` is safe because S0b global queue exclusivity guarantees one forfeit per user at a time. If S0b is ever relaxed, wrap in `BEGIN; SELECT FOR UPDATE; UPDATE; COMMIT;`.

**Setup required before push works in production**: `FIREBASE_SERVICE_ACCOUNT_JSON` env var must be set in Railway. Download from Firebase Console → Project Settings → Service accounts → Generate new private key. iOS Xcode capability + Android `google-services.json` setup also required. Tracked in `TODOS.md` → "Configure Firebase service account for production push delivery."

**Verification**: backend `tsc --noEmit` clean. Backend `jest --testPathPatterns="notifications|duel.reservation|push"` passes 30/30. Frontend `tsc --noEmit -p tsconfig.app.json` clean. Frontend `ng build --configuration development` succeeds.

## [0.10.0.22] - 2026-04-26

### Added — Queue widget Day 5: Playwright + visual-contract E2E tests + smoke checklist

Day 5 closes the queue widget feature (`feat/queue-widget`). Branch is now ship-ready.

**Playwright** (per eng review decision 3A=A):
- Installed `@playwright/test` v1.59.1 + Chromium browser.
- `frontend/playwright.config.ts` — iPhone 14 mobile viewport (the app is mobile-first; most edge cases only manifest at small widths). Auto-spins up `npm run start` for local runs; CI defers to a separate build step.
- `frontend/e2e/queue-widget.spec.ts` — 4 visual-contract tests using the dev `window.__queueDebug` API. They cover the part most likely to regress on design-system refactors:
  1. **Searching state** — glass background, pulse dot, label format, Leave button, ARIA polite
  2. **Reserved state** — red-tinted background, opponent username "vs X", countdown format, Tap to Play CTA, ARIA assertive
  3. **Hidden state** — widget removed from DOM
  4. **Cycle** — searching → reserved → hidden via `__queueDebug.cycle()`
- 7 multi-player flows are documented as `test.skip` skeletons in the same file. Each skeleton lists what it would assert. Enabling them needs Supabase test users + auth/duel fixtures (see TODOS.md → "Playwright multi-player E2E fixtures").

**npm scripts** (`frontend/package.json`):
- `npm run test:e2e` — runs the full Playwright suite
- `npm run test:e2e:ui` — opens the Playwright UI for interactive debugging

**Manual smoke checklist artifact** (`~/.gstack/projects/mnkprs-football-quizball/instashop-feat-queue-widget-smoke-checklist-20260426-135237.md`):
- Covers the 7 multi-player flows that aren't yet automated
- Plus reservation cleanup cron, CAS guard, build verification, migration apply step
- Run before `/ship`. Each item is a checkbox; document fails inline.

**TODOS.md** — added "Playwright multi-player E2E fixtures" item with the fixture pattern needed to flip the 7 `test.skip` cases to live tests.

**Build verification**: `tsc --noEmit -p tsconfig.app.json` clean. `ng build --configuration development` succeeds (pre-existing warnings only). 4 Playwright tests structurally complete; runnable via `npm run test:e2e` once `npm start` is up.

**Branch state**: `feat/queue-widget` is ship-ready pending the manual smoke checklist + Supabase migration apply (`supabase db push`). Run `/ship` next.

## [0.10.0.21] - 2026-04-26

### Added — Queue widget Day 4: route-aware hide + 3 toasts + lonely-hours hint

Day 4 polish layer on the queue widget. Closes the four explicit Day 4 plan items.

**Route-aware hide**:
- `QueueStateService` now subscribes to `Router` `NavigationEnd` and tracks the current URL path. New `displayState()` computed signal returns `'hidden'` when the current route equals `/duel/{activeQueue.gameId}` — the widget gracefully disappears when the player arrives at the duel they just accepted, instead of stacking on top of the duel screen.
- `<so-queue-widget>` template + ARIA wiring now read `displayState()` instead of `widgetState()` so the route hide takes effect everywhere.

**Three toast variants** (using existing `ToastService.show()` — text-only for v1):
- **Match expired** (8s, error) — fires when widget transitions from `reserved` → server `abandoned`. Tells the user about the -5 ELO penalty and prompts to re-queue. Also fires on accept-race (409) where the forfeit cron beat us to the row.
- **Standard-duel rejection** — already shipped Day 3 via the backend ConflictException → toast in `logo-quiz.onFindDuel()`. No new code needed.
- **Lonely-hours hint** (6s, info) — fires once per queue session at 60s elapsed if widget is still in `searching` state. Copy: "Quiet hours? Try Solo Logo Quiz while you wait." Plan decision D4=A.

**User-initiated leave is silent**: tapping Leave during reserved state still applies the -5 ELO penalty server-side (per OV1=B), but the client doesn't surface a toast — the user explicitly chose to leave, so reminding them feels hostile.

**TODOS.md** — added "Action-button toasts" item. The design spec called for `[Queue again]` and `[Try Solo]` action buttons inside the toasts; shipping text-only for v1 since extending `ToastService` to support actions touches a global component used app-wide. Deferred to a dedicated follow-up.

**Build verification**: `tsc --noEmit` clean. `ng build --configuration development` succeeds (pre-existing warnings only).

**Day 5 next**: install Playwright, write the 8 E2E flows from the test plan, run /qa, prep merge.

## [0.10.0.20] - 2026-04-26

### Added — Queue widget Day 3: real backend wiring + boot probe

Day 3 of the floating duel queue widget. Replaces the Day 1 mock with real `DuelApiService` calls. The widget now responds to actual server state.

**`DuelApiService`** (`frontend/src/app/features/duel/duel-api.service.ts`):
- `acceptGame(gameId)` — POST /api/duel/:id/accept (Day 2 endpoint).
- `DuelPublicView.status` extended with `'reserved'`.
- `DuelReservationInfo` interface + optional `reservation` field on `DuelPublicView`.

**`QueueStateService`** (`frontend/src/app/core/queue-state.service.ts`) rewritten end-to-end:
- `init()` — boot probe. Awaits `auth.sessionReady`, queries `listMyGames()`, finds any open `waiting`/`reserved` game without an invite code, hydrates the widget. Filters out reservations with `secondsRemaining <= 0` so widget doesn't rehydrate into a doomed state if cron sweep is briefly behind. Plan decision 1C=A.
- `startQueue(gameType)` — calls real `joinQueue()`, applies returned state, kicks off poll loop. If matchmaking returns instantly (status='reserved'), widget jumps straight to match-found state.
- `acceptMatch()` — calls real `acceptGame()`. If both players have accepted server-side, returned status='active' triggers `applyServerState` → navigate to `/duel/:gameId`.
- `leaveQueue()` — calls real `abandonGame()`. Clears state regardless of server response (defensive — backend may have already abandoned via timeout).
- Poll loop — `setInterval(2s)` while `activeQueue !== null`. Each tick calls `getGame(id)` and threads through `applyServerState`. Network blips don't kill the loop; only an unrecoverable response clears state.
- Elapsed ticker — separate 1s interval drives the searching-state countdown. Reserved-state countdown sourced from server `reservation.secondsRemaining` to avoid clock drift.
- `applyServerState(game)` — single transition function. Status routing: `waiting` → searching widget; `reserved` → reserved widget with countdown; `active` → navigate + clear; `finished`/`abandoned` → clear.

**Shell** (`frontend/src/app/layout/shell/shell.ts`):
- Injects `QueueStateService`. `ngOnInit` calls `queueState.init()` once at app boot. Method internally awaits `sessionReady`, so safe to call early.

**Logo Quiz** (`frontend/src/app/features/logo-quiz/logo-quiz.{ts,html}`):
- Find Duel button replaced with `(pressed)="onFindDuel()"` handler. No more direct `routerLink="/duel"` — the widget owns the matchmaking experience.
- `onFindDuel()` calls `queueState.startQueue('logo')`. On error (cross-mode rejection, cooldown, etc.), surfaces the backend message via `ToastService.show(msg, 'error')`. Local `findingDuel` signal disables the button + swaps label to "Finding…" while in flight.
- Widget takes over visible state from there — user stays on `/logo-quiz?tab=duel` while queueing, can browse anywhere, sees match-found via the floating widget.

**Build verification**: `tsc --noEmit -p tsconfig.app.json` clean. `ng build --configuration development` succeeds (pre-existing warnings only).

**Day 4 next**: hide-on-duel route logic, three toast variants (Match expired / Std-duel rejection / Lonely-hours hint at 60s), polish.

## [0.10.0.19] - 2026-04-26

### Added — Queue widget Day 2: backend reservation state + ELO forfeit

Day 2 of the floating duel queue widget. Pure backend — no frontend changes. Adds the `reserved` state to `duel_games` so the matchmaker can hold a 10s tap-to-enter window between matchmaking and active gameplay. Day 3 wires the frontend.

**Migration** (`supabase/migrations/20260426133304_duel_reservation_state.sql`):
- `status` CHECK extended with `'reserved'`
- `host_accepted_at`, `guest_accepted_at`, `reserved_at` TIMESTAMPTZ columns
- `idx_duel_games_queue` partial index broadened from `WHERE status='waiting'` to `WHERE status IN ('waiting','reserved')` (plan 4A=B) so the cron sweep doesn't seq-scan
- Two partial UNIQUE indexes (`idx_duel_games_host_one_active`, `idx_duel_games_guest_one_active`) enforce S0b global queue exclusivity at the DB layer (defense-in-depth beyond the app-level singleton guard). Invite-code games excluded.

**Backend (`backend/src/duel/duel.service.ts`)**:
- `joinQueue()`: tightened singleton guard from per-game-type to global (S0b=A). Cross-mode join requests get a clear `ConflictException` with a "Leave that first to switch modes" message that the Day 4 standard-duel rejection toast will surface. Match path now transitions to `reserved` (not directly setting guest_id), stamps `reserved_at`, schedules the in-memory forfeit timer, and fires push notifications to both players.
- `acceptGame(userId, gameId)` — POST /api/duel/:id/accept handler. CAS-guarded on `status='reserved'` so concurrent accept/forfeit can't race. Idempotent for the calling user. When BOTH players accept, flips `status='active'` AND sets `host_ready=true`/`guest_ready=true`/`question_started_at=NOW()` in one update — acceptance acts as the ready-up for queue-matched games (no separate markReady call needed).
- `forfeitOnReservationTimeout(gameId)` — fired by both `setTimeout(10s)` (in-memory, fast path) and `@Cron('*/30 * * * * *')` (durable, survives Railway redeploys). CAS-idempotent on `status='reserved'` — only the first invocation flips state. Applies `-5 ELO` to whichever player(s) didn't accept (plan OV1=B), returns drawn questions to the pool.
- `cleanupStaleReservations()` — cron sweep, hard-cap 50 stale reservations per pass.
- `applyForfeitPenalty(userId)` — writes `elo_history` row with `mode='duel_forfeit'`, decrements `profiles.elo` (floor 500). Mirrors solo timeout extra -5 pattern conceptually but keeps duel forfeits distinguishable in analytics.
- `sendReservationPush(row)` — push to both players via existing `NotificationsService` so backgrounded users get the 10s window prompt (plan OV3=A).
- `abandonGame()` extended: if status is `'reserved'`, the abandoning player gets the `-5 ELO` penalty and the in-memory timer is cancelled.
- `toPublicView()`: includes optional `reservation` block (secondsRemaining, hostAccepted, guestAccepted) when status is `'reserved'`. Frontend reads this to render the match-found state countdown.

**Backend (`backend/src/duel/duel.controller.ts`)**:
- `POST /api/duel/:id/accept` — throttled 3 req/s per user.

**Schema types (`backend/src/duel/duel.types.ts`)**:
- `DuelPublicView.status` and `DuelGameRow.status` extended with `'reserved'`.
- `DuelGameRow` adds `reserved_at`, `host_accepted_at`, `guest_accepted_at` (all nullable).
- `DuelReservationInfo` interface and optional `reservation` field on `DuelPublicView`.

**ELO interface (`backend/src/common/interfaces/elo.interface.ts`)**:
- `EloMode` extended with `'duel_forfeit'`.

**Tests (`backend/src/duel/duel.reservation.spec.ts`)** — 10 new tests covering acceptGame status guard / idempotency / first-vs-second-accept, forfeitOnReservationTimeout no-op cases, applyForfeitPenalty -5 + ELO floor + missing profile fallback, joinQueue cross-mode rejection regression. All passing. Existing 13 finalizeDuelGame tests still passing — no regressions.

**Build verification**: `tsc --noEmit` clean (only pre-existing unrelated errors in scripts/ and one match-history test). `jest --testPathPatterns="duel"` passes 23/23.

## [0.10.0.18] - 2026-04-26

### Changed — Queue widget Day 1 polish: design system primitives

Refactored `<so-queue-widget>` to use design-system primitives instead of hardcoded values. Functional behavior unchanged — same three states, same animations, same ARIA — but the implementation now leans on shared tokens and utility classes the rest of the codebase already uses.

- **`.so-glass` mixin** replaces hardcoded `rgba(58, 57, 57, 0.4) + backdrop-filter: blur(20px)`. The widget container composes the glassmorphism mixin (`var(--glass-bg)` + `var(--glass-blur)` + `var(--glass-border)`).
- **`.type-label-md` utility class** on the searching label replaces the hand-rolled font-family + font-size + letter-spacing block. `--text-label-md` (12px Lexend 500/0.04em) comes through the canonical typography scale.
- **`.type-title-md` utility class** on the opponent name (16px Inter 500). Same canonical scale.
- **`.so-text-numeric` utility class** on the countdown gives tabular-nums + Space Grotesk in one class. Avoids width-jitter as 9s → 8s → 7s tick down.
- **Reserved-state red glass** now overrides `--glass-bg` locally (instead of replacing the entire background rule), so `.so-glass` keeps providing blur + border consistently — only the tint changes.

Build: tsc clean, ng build clean.

## [0.10.0.17] - 2026-04-26

### Added — Floating duel queue widget (Day 1 scaffold, mocked)

Day 1 of the queue widget feature (`feat/queue-widget` branch, NOT merging to main yet — bundled merge after Day 5 per eng review decision OV4=B). Pure frontend scaffold with mocked state. No backend changes.

**`QueueStateService`** (`frontend/src/app/core/queue-state.service.ts`) — singleton signal-driven service for the floating queue widget. Three widget states: `searching` (counts up elapsed time), `reserved` (counts down 10s match-found window), `hidden`. Public API `startQueue()` / `acceptMatch()` / `leaveQueue()` is mocked Day 1; Day 3 wires real `DuelApiService.joinQueue()` / `acceptGame()` / `abandonGame()`. Dev-only debug controls exposed on `window.__queueDebug` for visual review (`showSearching()`, `showReserved('Sarah_K')`, `hide()`, `cycle()`).

**`<so-queue-widget>`** (`frontend/src/app/shared/ui/so-queue-widget/`) — three-state widget per design spec. Searching: glassmorphism background (--color-surface-bright @ 40% + backdrop-blur), pulsing iOS-Blue dot, label-md typography ("In queue · Logo Duel · 0:23"), `<so-button variant="ghost">Leave</so-button>`. Reserved: red-glass background (rgba(239,68,68,0.18) @ blur), opponent username + countdown (urgent red when ≤5s), `<so-button variant="primary">TAP TO PLAY</so-button>`. Hidden: not rendered. ARIA: `role="status"` with assertive live region during reserved (interrupts), polite during searching. Notch-safe top inset. `prefers-reduced-motion` respected (animations stripped).

**Shell mount** — widget mounted in `frontend/src/app/layout/shell/shell.html` between `<app-top-nav>` and `<main>`, sibling to the existing pull-to-refresh chrome. `SoQueueWidgetComponent` added to ShellComponent imports.

**Build verified green** — `tsc --noEmit -p tsconfig.app.json` passes. `ng build --configuration development` succeeds. Only pre-existing warnings remain (mayhem-mode template, profile-achievements unused import — both unrelated to this feature).

**Plan source of truth:** `~/.gstack/projects/mnkprs-football-quizball/instashop-main-design-20260426-114852.md` (eng + design reviews CLEARED, 16 decisions locked).

## [0.10.0.16] - 2026-04-25

### Changed — Profile analytics preview, hardcore visual identity, and 2-player lobby chrome

Six related design/UX moves on top of the v0.10.0.9 chrome refactor. Theme: replace bespoke per-feature implementations with shared design-system patterns, and give Hardcore mode its own visual identity instead of borrowing the destructive-action red.

**Profile — Analytics preview replaces orphan "View full analytics" link**

The standalone purple link below the Ratings grid read as a stranded boomer button. Wrapped it in a proper section that mirrors the achievements pattern: `so-section-header` + head-extras row + 3 stat tiles in a CSS grid (Questions / Accuracy / Games). Pro users see the existing "View full analytics ›" navigation link; free users see "Unlock with Pro →" that fires the global upgrade modal via `pro.showUpgradeModal.set(true)`. The same lifetime stats are visible to both gates — the difference is what the CTA does.

- **`profile.ts`** — added `accuracy = computed(...)` (whole-percent from `correct_answers / questions_answered`, 0 when no questions). Added `openUpgrade()` that sets `triggerContext: 'general'` and shows the modal. Imported `DecimalPipe` from `@angular/common` for the `| number:'1.0-0'` thousands separator on Questions/Games (CommonModule wholesale would have pulled in 10+ unused directives).
- **`profile.html`** — section now gated by `isOwnProfile()` only (was `isOwnProfile() && pro.isPro()`); the Pro/non-Pro split lives inside the head-extras row.
- **`profile.css`** — `.analytics-preview` (3-col grid), `.analytics-preview__tile` (purple-tinted cards), `.analytics-preview__pill` ("All-time"), `.analytics-preview__upgrade` (purple link-style CTA). Deleted `.analytics-link*` rules. Tile values use `font-variant-numeric: tabular-nums` so digit-width changes don't cause layout shift as the counter ticks.

**Profile — ELO Progression sparkline removed**

Redundant + misleading. Current ELO already showed in 5 surfaces above (hero badge, tier progress card, 3 ratings grid cards). The "Progression" label framed a metric that *can decrease* as if it only goes up — a loss streak rendered as a downward line under that label reads as "the app is showing me my failure."

- **`profile.{html,ts,css}`** — deleted `<!-- ELO PROGRESSION -->` section, `eloHistory` signal, `sparklineData` computed, `eloHistory.set(profileRes?.history ?? [])` line, and `.sparkline-card / .sparkline__labels / .sparkline__svg` rules + tablet media query line. Net delete: ~66 lines. The backend's `history` field still travels over the wire but lands nowhere on this page now (other consumers untouched).

**so-toggle — New `'hardcore'` variant (white spotlight pulse)**

The Hardcore toggle on `/logo-quiz` was using `variant="danger"` (pulsing red border + red label). After the emblem PNG swap landed (see below), the visual language for hardcore became "desaturated dark backdrop with bright white stadium lights cutting through" — but the toggle was still screaming red, breaking the section's visual consistency.

- **`so-toggle.ts`** — added `'hardcore'` to `SoToggleVariant` union.
- **`so-toggle.css`** — new `.variant-hardcore.so-toggle--checked` block: white background tint (rgba(255,255,255,0.06)), white label (#fff), white switch when on, white pulse animation (`so-toggle-pulse-hardcore` at 2.4s — slower than the 2s danger pulse, max box-shadow 28px white-55% — softer than danger's 20px red-60% so it reads as ambient stadium-light wash rather than alarm). Reduced-motion guard updated to cover both pulsing variants.
- **`logo-quiz.html`** — toggle changed from `variant="danger"` to `variant="hardcore"`. `'danger'` reserved for actually destructive actions (delete account, sign out).

**logo-quiz — Hero swapped from inline SVG to color-coded PNG emblems**

The geometric SVG crest (shield + band + star + "FC" text) was a placeholder that didn't match the rich pre-rendered emblems sitting in `/public`. Switched to the four full-bleed PNG assets the user already had: `emblem_blue.png` (solo), `emblem_red.png` (duel), `emblem_gold.png` (royale), `emblem-hardcore.png` (solo + hardcore — desaturated B&W variant of the blue shield). Stadium lights, leather texture, beveled metallic edges, and the dark backdrop are all baked into each PNG, so the older `solid + radial + crest` layered approach became unnecessary.

- **`logo-quiz.ts`** — added `emblemSrc = computed(...)` that returns the appropriate PNG path based on `activeSubMode()` + `hardcoreMode()`.
- **`logo-quiz.html`** — replaced `<svg class="hero-bg__crest">` (~28 lines of inline shield path + gradient + star + text) with `<img class="hero-bg__img" [src]="emblemSrc()" alt="" aria-hidden="true">`. Dropped `.hero-bg__solid` and `.hero-bg__radial` divs (the PNGs include their own atmosphere). Dropped `[attr.data-hardcore]` since hardcore is now just a different image source.
- **`logo-quiz.css`** — deleted ~55 lines: per-mode CSS variable palettes (`--crest-a` / `--crest-b` / `--hero-solid` / `--hero-radial`), all 4 mode-specific `[data-mode]` blocks, `.hero-bg__solid / .hero-bg__radial / .hero-bg__crest` rules, dead `.lq-crest-monogram`, and several iterations of CSS `filter` experimentation (grayscale → high-contrast → giallo) that's now obsolete because the desaturation lives in the PNG itself. Kept a 5-line `.hero-bg__img { opacity: 1 }` override since the shared `_hero.css` defaults to opacity 0.5 (designed for *background* photos, not focal-point emblems).

**Emblem PNG compression (pngquant in place)**

The new color-coded emblems shipped at 2048×2048 / 6 MB each — 17 MB across the 4 active assets. Ran `pngquant --quality=80-95 --speed=1` in place (resolution preserved per user direction): emblem_blue 6.0 MB → 2.0 MB, emblem_red 5.6 MB → 1.8 MB, emblem_gold 5.5 MB → 1.7 MB, emblem-hardcore 215 KB → 82 KB. Active bundle: 17.3 MB → 5.6 MB (~67% reduction). Resolution stays at 2048×2048 for crispness on iPhone Pro 3× DPR; further wins available later via resize + WebP.

**game (2-player) — Lobby joins shell-chrome opt-in pattern**

`/game` is a single-component phase-based mode (setup → loading → board → question → result → finished) but never wired into the v0.10.0.9 shell-chrome pattern that logo-quiz / solo / blitz use. Same fix as those: phase-based effect that toggles both nav bars based on whether we're in the `setup` lobby or active gameplay.

- **`game.ts`** — injects `ShellUiService`. Constructor adds an `effect()` that reads `this.store.phase()`, computes `inLobby = phase === 'setup'`, then calls `hideBottomNav.set(!inLobby)` and `showTopNavBar.set(inLobby)`. `ngOnDestroy` resets both signals to `false` so navigating away to `/leaderboard` doesn't leak gameplay-mode chrome. `effect()` lives in the constructor (Angular requires injection context for `effect()` outside of `runInInjectionContext`).

Net behavior: top-nav + bottom-nav visible on the 2-player setup screen, both hidden once `loading` fires and the board takes over.

## [0.10.0.15] - 2026-04-25

### Changed — Cut Upstash Redis command volume (dev throttler + cron purge + throttler collapse)

Mitigation for the 2026-04-23 Upstash quota exhaustion incident. Four changes to bring monthly write volume back under the free-tier ceiling:

- **Throttler storage is in-memory in dev.** `app.module.ts` now only wires `ThrottlerStorageRedisService` when `NODE_ENV === 'production'`. Dev runs a single backend instance, so the in-memory default is correct and avoids an `INCR + PEXPIRE` per request — the dominant Redis write source on the free tier.
- **Collapsed to a single named throttler.** Removed `answer` and `fetch` from the throttler config. Every named throttler fires on every request (each one is `INCR + PEXPIRE`), so 3 throttlers meant 6 Redis writes per request. No route in the codebase had a `@Throttle({ answer })` or `@Throttle({ fetch })` decorator — the stricter caps were dead config. Cuts prod Redis writes by ~66%; the 120 req/min `default` throttler still protects every endpoint.
- **Removed `lock:cron:pool-refill` cron.** `pool-seed.service.ts` no longer schedules `scheduledRefill` every 2 hours. `refillIfNeeded()` is still triggered organically on game creation (`game.service.ts`, `online-game.service.ts`), so the pool stays warm via gameplay traffic instead of a background timer. Also dropped the `ConfigService` + `RedisService` injections (no other callers in the file) and the `DISABLE_POOL_CRON` env hatch.
- **Removed `DuelTimeoutService` entirely.** The 2-minute cron that auto-advanced AFK duel questions is gone. `duel-timeout.service.ts` deleted; `duel.module.ts` no longer imports `ScheduleModule`. Trade-off: stuck duels won't auto-advance if both clients fail to call the timeout endpoint — acceptable in the current dev phase.

Combined effect: in dev, throttler writes go to zero (~250K/day saved). In prod, the throttler collapse alone removes ~2/3 of throttler writes; cron lock removal drops another ~2K/day. `FailOpenThrottlerStorage` is intentionally retained for prod — it protects against all Upstash failure modes, not just quota.

## [0.10.0.14] - 2026-04-25

### Changed — Top-nav consistent across all bottom-nav tabs

Followup to v0.10.0.13. Extended the leaderboard pattern (showTopNavBar opt-in + `--top-nav-reserve` token) to the remaining bottom-nav destinations so the four primary tabs share the same chrome:

| Tab | Route | Top-nav |
|-----|-------|---------|
| Home | `/` | Visible (shell — `isHome()`) |
| Casual | `/today` | Visible ← **new** |
| Rank | `/leaderboard` | Visible (v0.10.0.13) |
| Profile | `/profile` | Visible ← **new** |

- **`today.ts`** — injects `ShellUiService`, `ngOnInit` sets `showTopNavBar(true)`, `ngOnDestroy` resets.
- **`today.css`** — `.today-page` `padding-top: calc(var(--top-nav-reserve) + 1rem)` (+ tablet+ media query mirror).
- **`profile.ts`** — implements `OnDestroy`, injects `ShellUiService`, same opt-in pattern.
- **`profile.css`** — `.profile-page` `padding-top: var(--top-nav-reserve)` (existing `padding-bottom` preserved).

In-game and detail screens (game/duel/play, profile sub-routes) still hide the top-nav as before. The `.top-nav.top-nav--hidden` specificity bump from v0.10.0.13 is what makes the hide path actually work for them.

## [0.10.0.13] - 2026-04-25

### Fixed — Top-nav source-order bug + leaderboard top-nav respect

Two bugs uncovered while fixing the leaderboard layout:

**1. `.top-nav--hidden` never actually hid anything.**

In `top-nav.css` the rule order was:
```
.top-nav--hidden { display: none; }   /* line 1 */
.top-nav { display: flex; ... }       /* line 3 */
```
Same specificity (single class), source order wins → `display: flex` always won. Every screen that set `showTopNavBar(false)` (game, solo play, blitz play, profile, today, etc.) was silently still rendering the top-nav header. Fix: bumped the hide rule's specificity to `.top-nav.top-nav--hidden` (0,2,0) so it wins regardless of source order.

**2. `/leaderboard` now opts into the top-nav and reserves space for it.**

User reported "leaderboard doesn't respect the top-nav header." With bug #1 the top-nav was visibly there but leaderboard content (title + refresh/info buttons) hid behind it. Made the visibility intentional via the existing `showTopNavBar` opt-in pattern, and added a dedicated reserve token mirroring `--bottom-nav-reserve`.

- **`tokens.css`** — added `--top-nav-reserve: calc(3.75rem + env(safe-area-inset-top))`. Top-anchored screens that opt into `showTopNavBar(true)` clear the fixed nav via this token. Lobbies bottom-anchor with flex-end so they don't need it.
- **`top-nav.css`** — `.top-nav.top-nav--hidden` (specificity bump). Restores the hide path for non-lobby/non-home screens.
- **`leaderboard.ts`** — implements `OnDestroy`; `ngOnInit` sets `shellUi.showTopNavBar(true)`, `ngOnDestroy` resets to false. Matches the lobby pattern.
- **`leaderboard.css`** — `.leaderboard-page` `padding-top: calc(var(--top-nav-reserve) + 1rem)` so the title clears the fixed nav.

## [0.10.0.12] - 2026-04-25

### Fixed — Logo-quiz lobby flex chain break (the real fix)

v0.10.0.10/11 attempted to fix lobby phantom-scroll + dead-band by tweaking `_lobby.css`, but missed the actual chain break. Verified live in browser: `.lq-container` was rendering at 609px while its parent `.logo-quiz-root` was 756px (full available height). Root cause: `.logo-quiz-root` had `flex: 1` and `min-height: 100%` but **no `display: flex`**, so children's `flex: 1` didn't apply and the box collapsed to content-height. Title clipped by top-nav, dead band below CTA — both symptoms of the same chain break. The other 4 lobbies (solo, blitz, online-lobby, duel-lobby) all had `display: flex; flex-direction: column;` on their roots; logo-quiz was the odd one out.

- **`logo-quiz.css`** — added `display: flex; flex-direction: column;` to `.logo-quiz-root`. Lobby chain now fills the full 756px shell-main content area, `justify-content: flex-end` correctly bottom-anchors the content stack, title clears the top-nav, no dead band below the CTA.

The `_lobby.css` defensive `flex: 1` from v0.10.0.11 is kept (matches proven `.screen__bleed` pattern, harmless in working chains).

## [0.10.0.11] - 2026-04-25

### Fixed — Lobby content stacking from top instead of bottom

v0.10.0.10 swapped `.lobby-screen` from `min-height: 100dvh` → `100%` to kill phantom scroll, but didn't add `flex: 1`. With viewport-relative `100dvh` removed, the percentage `min-height` could resolve to content-height when the parent's height wasn't strictly definite — the box collapsed, `justify-content: flex-end` on `.lobby-content` had nothing to push against, and content stacked from the top. Symptoms: title clipped by the fixed top-nav; large dead band below the CTA above the bottom-nav.

- **`_lobby.css`** — added `flex: 1` to `.lobby-screen`. Now mirrors the proven `screen.css .screen__bleed` pattern (`flex: 1` + `min-height: 100%` together). `flex: 1` is the load-bearing piece; the `min-height: 100%` is a fallback for non-flex contexts.

## [0.10.0.10] - 2026-04-25

### Fixed — Phantom scroll + redundant nav-reserve padding on shared lobbies

The v0.10.0.1 phantom-scroll fix only patched the outer feature roots (`.logo-quiz-root`, `.daily`, etc). The shared `.lobby-screen` class in `_lobby.css` still declared `min-height: 100dvh` — so blitz, logo-quiz, online-lobby, solo, and duel-lobby kept overflowing `.shell-main` by ~88px (the nav reserve), forcing scroll. Additionally, `.lobby-content` was reserving `calc(safe-area + 7.5rem)` of bottom padding on top of `--bottom-nav-reserve` already applied by `shell.css` — double-reservation that created an extra dead band below the CTA.

- **`_lobby.css`** — `.lobby-screen` now uses `min-height: 100%` (matches `screen.css .screen__bleed` pattern). `.lobby-content` `padding-bottom` set to `0`; the shell owns nav-reserve via `--bottom-nav-reserve` (single source of truth, per `shell.css:18`). Lobby content pins to `flex-end` and the shell's 5.5rem reserve gives natural ~24px breath above the nav pill.

Affects 5 shared lobbies in one fix.

## [0.10.0.9] - 2026-04-25

### Changed — Shell chrome architecture: tokenized bottom-nav reservation, top-nav always-mounted, edit-profile single source of truth

Tackled three structural drift issues that surfaced while reviewing the refactored screens. Each one had a specific symptom (extra dead-zone above the bottom-nav, two competing Edit Profile flows, top-nav unable to render outside `/`), but the root cause in each was the same: a piece of shell chrome had been re-implemented per-feature instead of treated as global.

**Bottom-nav reservation tokenized**

`shell.css` reserves the floating-nav-pill space via `padding-bottom: calc(5.5rem + safe-area)` on `.shell-main`. But `home.css` was adding *another* `7.5rem` and `logo-quiz.css` was adding *another* `calc(safe-area + 7rem)` — doubling the dead zone below content on those screens. The fix is one token of truth.

- **`tokens.css`** — added `--bottom-nav-reserve: calc(5.5rem + env(safe-area-inset-bottom))` with a comment warning future authors not to re-apply it.
- **`shell.css`** — `.shell-main` consumes `var(--bottom-nav-reserve)`.
- **`home.css`** — removed redundant `7.5rem` bottom from `.home-page` (mobile + tablet media query).
- **`logo-quiz.css`** — removed redundant `calc(safe-area + 7rem)` from `.lq-container` and the now-dead `:has(.lobby-screen)` workaround.

Profile (intentional `2rem`) and leaderboard (already clean) unchanged.

**Edit Profile + Delete Account deduplicated**

`/profile` had `Edit Profile` in two places (hero pencil + big button at the bottom) and `Delete Account` reachable from both `/profile` AND the top-nav settings panel. Two surfaces for one action; destructive admin reachable from a high-traffic screen. Convention from every modern mobile app says: profile = read-only identity surface, settings = admin actions.

- **`profile.html`** — removed the entire bottom `account-actions` section (Edit + Delete buttons) and the orphaned delete-confirm modal block. Hero pencil is now the only Edit entry on this screen.
- **`profile.ts`** — removed `showDeleteConfirm` / `deleting` signals, `confirmDeleteAccount` method, and unused `ConfirmModalComponent` / `SoButtonComponent` / `HttpClient` / `FormsModule` / `firstValueFrom` / `environment` imports.
- **`profile.css`** — removed `.account-actions` block.

Delete Account now lives only in the top-nav settings panel (where Sign Out already lives), reached intentionally rather than accidentally.

**Top-nav lifted from home-only to always-mounted**

`shell.html` previously rendered `<app-top-nav>` only when `isHome()` was true. Two consequences: (a) settings/edit modals defined inside top-nav were unreachable from any non-home screen, blocking the dedup work above; (b) the component was destroyed/recreated on every route change, re-running every initializer (avatar fetch, XP signals, focus) and flickering visibly.

- **`top-nav.ts`** — added `@Input() showBar = true` to control just the visual `<header>` bar visibility while keeping the component mounted.
- **`top-nav.html`** — wrapped the `<header>` in a `[class.top-nav--hidden]="!showBar"` toggle (CSS-only, no `@if` re-mount). Settings panel + edit modal live outside the `<header>`, so they render whenever their own state opens regardless of bar visibility. Edit panel `@if` no longer requires `settingsOpen()` so it can be triggered standalone.
- **`top-nav.css`** — added `.top-nav--hidden { display: none }`.
- **`shell.html`** — `<app-top-nav [showBar]="isHome() || shellUi.showTopNavBar()" />`.

**Single edit-profile component, two entry points**

Two separate Edit Profile implementations existed: profile's hero pencil opened a slim sheet (username + country) and top-nav's settings panel opened a richer panel (username + email + country + password reset). Same logical action, different field sets, two parallel save paths. Now there's one component (top-nav owns the UI) and one service routing entry points to it.

- **`core/profile-edit.service.ts`** (new) — counter-signal pattern with `open()` and `notifySaved()`. Increments-only — fires effect *on change*, never re-fires when other tracked signals re-emit (initial implementation used `if (t > 0)` and reopened the modal on every `auth.isLoggedIn()` re-emit during navigation; fixed to `if (t !== lastSeen)`).
- **`top-nav.ts`** — injects the service. Effect on `openTrigger` opens the existing edit panel; `saveProfile()` calls `notifySaved()` so other screens can refresh.
- **`profile.ts`** — pencil click delegates to `profileEdit.open()`. Effect on `savedTrigger` reloads the profile data after a save elsewhere triggers it. Removed the bespoke edit-sheet state, methods, and ~95 LOC of `.edit-sheet*` / `.edit-field*` styles from `profile.css`.

**Top-nav now visible on Pro Arena lobbies**

Mode lobbies need the avatar/XP/level header for context but currently lose it on navigation. Mirrored the existing `hideBottomNav` opt-in pattern.

- **`shell-ui.service.ts`** — added `showTopNavBar = signal(false)` alongside the existing `hideBottomNav`.
- **`logo-quiz.ts`, `solo.ts`, `blitz.ts`** — extended the existing `phase`-based effect to set both `hideBottomNav(!inLobby)` and `showTopNavBar(inLobby)`. `ngOnDestroy` resets both.
- **`duel-lobby.ts`, `battle-royale-lobby.ts`** — set `showTopNavBar(true)` in `ngOnInit`, reset in `ngOnDestroy`. (Lobby and play are split components for these modes; play screens leave the flag at default `false`.)

Net behavior: top-nav visible on `/`, all five lobby screens, and the in-route lobby state of single-component modes. Hidden during active gameplay and on `/profile`/`/leaderboard`/etc.

**Cleanup**

- **`shared/settings-menu/`** — deleted. Orphan dead code (~22KB across `.ts`/`.html`/`.css`); the component was never rendered anywhere. The active settings panel is the inline `tsp-*` block in `top-nav.html`. The orphan was a misleading parallel implementation that confused an audit.

**Polish on `so-multiplayer-card`**

The Local/Online split CTAs on the home page had bare-metal styling on the projected `[sub]` slot and uncolored leading icons.

- **`so-multiplayer-card.html`** — subtitle `<p>` composes `.type-body-md`.
- **`so-multiplayer-card.css`** — stripped redundant font-size/line-height from `.so-mp-card__sub` (now owned by the type utility); added `.so-mp-card__actions [sub]` typography (Lexend, 11px, 0.04em, opacity 0.55) to match `.type-label-sm`; added `.so-mp-card__actions .material-icons { color: var(--color-accent) }`.
- **`so-button.css`** — replaced the (silently-non-applying) `.so-btn:has([sub]) [sub]` rule with a comment explaining why projected-content typography lives in the consumer's stylesheet (Angular emulated view encapsulation tags projected nodes with the parent component's `_ngcontent` attribute, so child-component selectors miss them).

## [0.10.0.8] - 2026-04-25

### Changed — Typography migration: home / profile / leaderboard / logo-quiz now compose `.type-*` utilities

Followup to the v0.10.0.5 design-system typography work. The `.type-*` utilities have existed since 0.10.0.5 but most call sites were never refactored to use them, so the same semantic role (subtitle / hero title / hero name) was reimplemented per-feature with subtly different font sizes, weights, and families. The user spotted the worst case — `.lq-subtitle.lobby-subtitle` overriding `.lobby-subtitle` via specificity to win the cascade, which is *always* the smell of a missing modifier on the base class.

Audit found 6 categories of inconsistency across the codebase. This commit migrates the 4 currently-active screens (home, profile, leaderboard, logo-quiz) and the shared component used by home; the remaining screens (mayhem, battle-royale, today, online-lobby, duel-lobby, solo, blitz) are left untouched and will be addressed when refactored.

**Migrations applied** (pattern: HTML composes bespoke + `.type-*` utility, CSS strips duplicated typography from bespoke layer, leaving only color/margin/layout):

- **logo-quiz** — Title: dropped redundant `lobby-title` class (already had `.type-hero-title`); subtitle: replaced `lobby-subtitle` with `.type-body-md`. Deleted both `.lq-title.lobby-title` and `.lq-subtitle.lobby-subtitle` chained-selector overrides; replaced with plain `.lq-title` and `.lq-subtitle` rules carrying only color + max-width. The `text-align: left` override is no longer needed because `.lq-hero-head` is already `align-items: flex-start` and `<h1>`/`<p>` default to left.
- **leaderboard** — `.leaderboard-title` + `.type-headline-md` (font-weight 700→600 per design system); `.legend-subtitle` + `.type-body-md` (also tokenized hardcoded `#6b7a8d` to `var(--color-fg-muted)`). Bespoke CSS now contains only color and margin.
- **profile** — `.hero__name` + `.type-headline-md` (drops hardcoded `'Space Grotesk'` family declaration; weight 700→600 per design system); `.hero__subtitle` + `.type-label-md` (drops hardcoded `'Lexend'` family + 0.7813rem font-size; ~0.5px size delta). Bespoke CSS keeps color + flex layout only.
- **home (via shared component)** — `so-mode-card` `.so-sub` + `.type-body-md`; bespoke CSS keeps color + margin-top only. (The other shared component used by home, `so-mode-row`, was *not* migrated — its 11px subtitle and 14px title don't have clean `.type-*` matches; design system is missing a `body-sm` token.)

**Override smell eliminated**: `.lq-title.lobby-title` and `.lq-subtitle.lobby-subtitle` were the only chained-selector specificity overrides in the audited files. Both deleted.

**Skipped intentionally** (no clean type-* match — would require adding new tokens):
- `so-mode-row` `.so-title` (14px Space Grotesk wt 700 — no 14px sans heading in scale)
- `so-mode-row` `.so-sub` (11px Inter — no body-sm token; closest is type-label-sm at 11px Lexend, but that's a label-feel not a body-feel)
- `.legend-title` (18.4px), `.profile-guest-title` (22px Space Grotesk wt 800)

**Visual deltas to verify in browser** (all small, all in the direction of design-system alignment):
- Logo quiz subtitle: 13px → 14px (+1px)
- Leaderboard title weight: 700 → 600
- Leaderboard legend subtitle: 12.8px → 14px (+1.2px), color from `#6b7a8d` to `--color-fg-muted`
- Profile hero name weight: 700 → 600
- Profile hero subtitle: 12.5px → 12px (-0.5px)
- Home mode-card subtitle: 13px → 14px (+1px)

## [0.10.0.7] - 2026-04-25

### Changed — `so-button` extended with `[sub]` slot + `accent` input; `so-multiplayer-card` migrated

Followed up on the v0.10.0.6 token alignment with the structural fix: the bespoke `<button class="so-mp-card__btn">` inside `so-multiplayer-card` was deleted entirely and replaced with `<so-button variant="secondary">`, and `so-button` itself was extended to support the previously-bespoke pattern (icon + label + sub-label) so any future card or sheet can use it without redeclaring.

**`so-button` additions** (backward compatible — all 31 existing call sites unaffected):

- **`[sub]` content slot** — when present, the button auto-switches via CSS `:has([sub])` to a compact two-line layout: leading icon on the left, label and sub-label stacked on the right. Replaces the previous vertical icon→label→sub stack which read as a tall pillar (the user's complaint: "now icon and label and sub are vertically aligned and take much space"). Min-height bumped to 56px to accommodate the second line while staying within touch-target spec.
- **`accent` input** — optional CSS color string (e.g. `'var(--color-purple)'`). Drives a per-instance press-glow via the new `--so-btn-accent` CSS custom property; layered on top of the variant's existing shadow on `:active` so the variant's inset border survives. Also drives the `[leading]` icon color when `[sub]` is in use, giving each card its own identity (purple Logo Quiz vs accent Multiplayer).

**`so-multiplayer-card` migration**:

- Imports `SoButtonComponent`. The two `<button class="so-mp-card__btn">` elements deleted from the template, replaced with `<so-button>` projecting `[leading]`, label, and `[sub]`.
- `.so-mp-card__btn`, `.so-mp-card__btn-icon`, `.so-mp-card__btn-label`, `.so-mp-card__btn-sub`, `.so-mp-card__btn:hover`, `.so-mp-card__btn:active`, `.so-mp-card__btn:focus-visible` rules deleted from `so-multiplayer-card.css`. Net delete: ~30 LOC of bespoke button styling.
- New `.so-mp-card__cta { flex: 1; min-width: 0 }` rule lets the two `<so-button>` hosts split the action row evenly inside the existing flex container.

**Discoverability**: `ui-gallery.html` got a new "Compact split-CTA (icon + label + sub)" example under the so-button section so other devs find the pattern.

Net: one less custom button family in the codebase. Any future component needing a "two-action card" (Pro Arena promo, settings sheet, mode picker) gets the same compact CTA for free.

## [0.10.0.6] - 2026-04-25

### Changed — `so-multiplayer-card` buttons now share `so-button` design tokens

The split-CTA buttons inside `so-multiplayer-card` were styled bespoke and drifted from the new design system: `--glass-bg-subtle` instead of `--glass-bg`, hardcoded `#fff` text instead of `--color-foreground`, no `backdrop-filter`, a real 1px `border` instead of an inset shadow, and a `scale(0.95)` press vs `so-button`'s `scale(0.98)`. They also carried a hover-background lift that `so-button` (touch-first, no hover) doesn't.

Replacing them outright with `<so-button variant="secondary">` would have either bloated the button API (it has no stacked icon/label/sub layout) or stripped the "Same device / Play ranked" sub-label copy. So instead — Option B from the design discussion — kept the bespoke `.so-mp-card__btn` composition but rebuilt it on the same tokens `so-button` consumes:

- **`so-multiplayer-card.css`** — `background` → `var(--glass-bg)`, `color` → `var(--color-foreground)`, added `backdrop-filter: blur(10px)`, swapped `border` for `box-shadow: inset 0 0 0 1px`, dropped the hover state, aligned press to `scale(0.98)` and transition to `transform/box-shadow 150ms ease-out`. Label now `uppercase` with `0.08em` tracking to match `so-button`'s `font-bold uppercase tracking-[0.08em]`. Sub-label stays sentence-case (it's prose, not a label).
- **Preserved** — the per-card `--mp-accent` press-glow stays, since it's the only thing making each card visually distinct (purple Logo Quiz vs accent Multiplayer) and `so-button` has no equivalent.

Net effect: visually, the multiplayer card buttons now read as the same family as every other secondary button in the app, without losing their stacked-with-sub-label affordance or per-card accent identity.

## [0.10.0.5] - 2026-04-25

### Changed — Design typography system: font-token flip + `.type-*` utility classes

Brought the implementation in line with the design system's typography spec. The fonts assigned to `--font-display` / `--font-headline` / `--font-numeric` were inverted relative to the design — every component pulling `var(--font-headline)` was rendering Lexend instead of the intended Space Grotesk, and numeric stat values were rendering Space Grotesk instead of Lexend. Multiple components also duplicated the same italic-uppercase hero-title CSS in their own files instead of composing a shared utility.

- **`tokens.css`** — flipped: `--font-display`/`--font-headline` → Space Grotesk, `--font-numeric` → Lexend. Added the design's role-based size tokens (`--text-display-lg/md`, `--text-headline-lg/md`, `--text-title-lg/md`, `--text-body-lg/md`, `--text-label-lg/md/sm`) and matching `.type-*` utility class system. Added `.type-hero-title` composite for shared italic-uppercase hero treatment.
- **`index.html`** — Space Grotesk import now includes weight 800 + italic axis (was 400-700 only) so `.type-hero-title`'s `weight: 700; font-style: italic` and `.so-mp-card__title`'s `weight: 800` render with the real face instead of synthesized italic / faux-bold.
- **`styles.scss`** — dropped orphaned Alfa Slab One `@font-face` block (no token referenced it after the flip).
- **Shared components** — `so-mode-card.html` swapped dead `.font-headline` Tailwind class for `.type-hero-title`; `so-mode-card.css` dropped duplicated typography. `so-mode-row.css` got correct title size 14px / weight 700 + explicit family + sub 11px + row padding 12/14. `so-multiplayer-card.css` family fixed to `--font-headline`, weight bumped to 800, line-height 0.95. `so-section-header.ts` label now Lexend / weight 700 / 0.14em (was Space Grotesk / 500 / 0.18em). `so-leaderboard-row.css` rank/elo-label/delta now use `--font-numeric`, elo-label trimmed to 9px / 0.1em.
- **Per-flow** — `_lobby.css` `.lobby-stat-card__value` now uses `--font-numeric` (Lexend) for ELO digits. `profile.css` `.hero__name` reset to 1.75rem / weight 700 / -0.02em / line-height 1.15 per design; `.hero__subtitle` got `--font-numeric` family + 0.7813rem + 0.04em. `leaderboard.css` `.your-rank-value` got explicit `--font-headline`; `.your-rank-score-value` shrunk to 9px Lexend uppercase. `lb-section.css` `.lb-separator__text` shrunk to 9px Lexend / 0.2em. `logo-quiz.html` lq-title now composes `.type-hero-title`; `logo-quiz.css` dropped duplicated typography in `.lq-title.lobby-title`, fixed `.lq-versus-card__me-label` family to `--font-numeric`, fixed `.lq-finished__title` family to `--font-headline`.

Net effect: home hero "Logo Quiz" title and lobby "LOGO QUIZ." title now render identically (Space Grotesk italic uppercase 36–44px) and pull from one source of truth. All 61 specs pass.

## [0.10.0.4] - 2026-04-25

### Changed — Collapsed `so-tier-progress` + `so-xp-card` into `so-progress-card`

The two components were structurally identical: same container, same head/foot layout, same embedded `<so-progress-track>`, same `pct`/`remaining` math. The only differences were label strings ("Path to {tier}" vs "Path to Level {N}") and the trailing " XP" suffix on values. Collapsed into a single `so-progress-card` driven by a `mode: 'tier' | 'level'` input that owns the formatting rules.

- **API**: `mode`, `currentName` (string: "Elite" or "7"), `nextName`, `current`, `next`, `start`, `color`. Component derives `headLabel`, `currentLabel`, `nextLabel`, and `valueSuffix` from `mode` so call sites no longer pre-format.
- **Migrated call sites**: `profile.html` (tier strip + XP card), `profile-tier.html` (rank ladder strip).
- **Deleted**: `shared/ui/so-tier-progress/`, `shared/ui/so-xp-card/`. Barrel updated.
- **Net**: ~165 LOC across two files → ~115 LOC in one. Adding a third progression domain (e.g. mastery, season pass) is now a single `mode` branch.

## [0.10.0.3] - 2026-04-25

### Changed — `so-xp-card` now mirrors `so-tier-progress`

The XP card on the profile screen was a stylistic outlier: hardcoded purple bg + border + radius, hand-rolled gradient track with baked-in glow, single-line right-aligned foot copy. Refactored to share the exact structure of `so-tier-progress`:

- **Container**: `var(--color-surface-low)` + `var(--radius-lg, 12px)` + `0.875rem` padding (was hardcoded purple `rgba(139,92,246,0.08)` / `10px`).
- **Head**: uppercase letterspaced micro-caps label ("Path to Level N+1") + headline-font numeric values ("X / Y XP"), matching the tier-progress treatment exactly.
- **Track**: now uses the shared `<so-progress-track>` primitive instead of a hand-rolled `.so-xp-card__fill`. Drops 12 lines of duplicated track CSS.
- **Foot**: two-span layout with current level on the left and next level on the right, `+remaining` colored by the `color` input — same shape as `LEVEL X · +Δ` on the tier strip.
- **Inputs aligned**: `level / xp / nextLevelXp / levelStart / color` — 1:1 mapping to `tier / elo / nextElo / tierStart / color`. `pct` and `remaining` are now computed inside the component (was passed in pre-computed). `color` defaults to `var(--color-accent)` so future callers integrate with the design system; profile.html passes `#a78bfa` to keep the XP-purple identity.

`profile.ts`: replaced `xpPct` / `xpRemaining` with `xpLevelStart`. Dropped now-unused `xpProgressPct` / `xpToNextLevel` imports. `profile.html` updated to the new input shape.

## [0.10.0.2] - 2026-04-25

### Fixed
- Username modal no longer pops up at random for users who already have a username. The auth profile lookup now surfaces transient Supabase errors (network blips, mid-flight token refresh, RLS hiccups) instead of silently treating them as "no username," and the root component only re-checks username setup when the signed-in user id actually changes — not on every token refresh or metadata write.
- Top-nav settings panel now respects the mobile safe area on iOS. The slide-out panel pads against `env(safe-area-inset-right)` and `env(safe-area-inset-bottom)`, and the panel header clears the notch via `env(safe-area-inset-top)`.

### Changed
- Edit Profile is now a centered modal instead of a slide-in sub-panel. The settings sheet stays mounted underneath; the edit dialog renders as a sibling overlay with its own backdrop, fade/scale animation, and dynamic-viewport-aware sizing. Escape now closes the edit modal first, then the settings sheet. The settings sheet's focus trap is fully disabled (both `cdkTrapFocusEnabled` and `cdkTrapFocusAutoCapture`) while the edit modal is open, preventing two concurrent traps from fighting over focus.

## [0.10.0.1] - 2026-04-25

### Fixed — Phantom scrollbar on shell-nested lobbies

Feature pages rendered inside the shell were forcing `min-height: 100dvh` on their root, which overran the shell's scroll area by the ~88px the shell reserves for the fixed bottom-nav (`padding-bottom: calc(5.5rem + env(safe-area-inset-bottom))` on `.shell-main`). Result: lobbies whose content fit above the fold still scrolled, with an empty band of nothing beneath the CTA. Switched the shared `<app-screen mode="bleed">` primitive and six feature roots (`logo-quiz`, `daily`, `news`, `mayhem`, `notifications`, `battle-royale` lobby) from `min-height: 100dvh` to `min-height: 100%` so they inherit the shell's usable area. In-game phases still render correctly because those components toggle `shellUi.hideBottomNav` on enter, which removes the shell padding and lets the flex parent claim the full viewport. `/solo` and `/blitz` inherit the fix automatically through the shared primitive. Top-level routes outside the shell (`/game`, `/online-game`, `/duel/:id`, `/battle-royale/:id`, `/match/:id`, `/login`, `/admin`, `/onboarding`, `/legal`) are unchanged — they have no bottom-nav reserve so `100dvh` is correct there.

## [0.10.0.0] - 2026-04-24

### Changed — Profile screen recomposition

**Tier-progress swap.** The hand-rolled `.tier-progress--link` strip inside the profile hero is replaced by the DS `so-tier-progress` primitive wrapped in the same tap-to-`/profile/tier` `<a>`. Tier color is passed through so the fill matches the hero tint. Dead `tierProgressPct` computed and `tierProgress` import removed from profile.ts.

**Ratings card + XP.** The previous "This Season" 4-stat grid is replaced by a Ratings grid that surfaces every rating the user has — Solo Ranked, Logo Quiz, Logo Quiz Hardcore (ELO variants) and Duel, Logo Duel (record variants). XP card is factored into a new `so-xp-card` primitive and stuck directly below the Ratings grid. New `so-rating-card` primitive supports both `elo` (value + tier pill) and `record` (wins — losses) variants. Solo Ranked card links to `/profile/tier`; the other four are static tiles. Material Symbols icon subset extended with `extension`, `local_fire_department`, `sports_mma` so the new icons ship.

**Achievements → `/profile/achievements`.** The bulky categorized grid is lifted off the main profile screen onto its own route (guarded by `authGuard`, mirrors the `/profile/tier` drilldown pattern). Profile page keeps a compact preview of the 5 most-recently-earned icons plus a "View all ›" link and an empty-state CTA for new users. All `.achievements-group*`, `.achievement-tile*`, and `.achv-popup*` CSS rulesets removed from profile.css.

### Added — Pinch zoom everywhere

Viewport meta now declares `user-scalable=yes, maximum-scale=5`; iOS WKWebView picks this up automatically. Android `MainActivity.onCreate` is overridden to call `setSupportZoom(true)` + `setBuiltInZoomControls(true)` + `setDisplayZoomControls(false)` on the Capacitor bridge WebView. `npx cap sync android` ran clean.

### Changed — Leaderboard top-10 cap

`lb-section.listRows` is capped at 7 post-podium rows (10 total visible). `showMeBelow` now checks against the visible subset instead of the raw backend payload, so users at rank 11+ correctly get a pinned "me" row below the separator. Backend `LIMIT` bumped from 5 to 10. New Karma/Jasmine spec file exercises both edge cases.

### Changed — Duel / Logo Duel stat separation

`profiles.logo_duel_wins` column added, backfilled from `duel_games` where `game_type = 'logo'`. Existing `profiles.duel_wins` also recomputed from `game_type = 'standard'` — users whose counts were previously conflated see their displayed number reset to the true standard-only count. `SupabaseService.incrementDuelWins` now takes a `'standard' | 'logo'` argument; `DuelService` passes `row.game_type` through. `getDuelWinCount` / `getDuelGameCount` accept an optional `gameType` filter, and both the achievement award path (DuelService) and the progress display path (AchievementsService) now scope to standard duels. Existing duel achievements (`duel_5/50/100_wins`) continue to trigger on standard duels only.

### Added — Logo duel leaderboard

New `get_logo_duel_{leaderboard,rank,user_stats}` RPCs (mirror the standard duel ones with `game_type = 'logo'`). Leaderboard controller exposes `logoDuel` + `logoDuelMe` alongside existing duel channels. Frontend adds a Standard / Logo sub-tab under the Duel mode tab and a Logo Duel card in the "Your Rankings" strip.

### Fixed — Profile `.catch()` fallback shape

`ProfileComponent.loadProfile`'s `.catch()` fallback was missing the newly added `duel_stats` / `logo_duel_stats` fields, which silently narrowed the happy-path type through destructuring. Patched as a follow-up to keep the Ratings card rendering correctly when the profile fetch fails.

### Changed — Design polish (post-audit)

Six targeted polish fixes from the post-implementation `/design-review` audit. **Tap scale on `so-rating-card`** — adds `transform: scale(0.98)` on `:active` with a `prefers-reduced-motion` fallback so native mobile taps feel tactile. **Tier-progress min-fill** — `so-progress-track` fill now has a 10px minimum width when value > 0, so early-tier users see a visible "Path to Pro" bar instead of a 1-2px sliver. **Featured Logo Duel card** — exposed `--so-rating-card-value-size` CSS custom property; the full-width 5th tile on the profile Ratings grid reads as a headline (1.5rem) instead of an orphan. **Record-card win-rate line** — record variants now render "40% WIN RATE" under the W—L value, matching the visual density of ELO cards and showing "No games yet" for empty states. **Mode Stats removed** — the redundant Solo-only "Mode Stats" section (duplicated the Solo Ranked rating card) is gone; dead `.mode-card*` / `.mode-grid` CSS and unused `blitzStats` / `mayhemStats` / `accuracy` / `mayhemAccuracy` signals deleted. **Last 10 games now differentiates Duel vs Logo Duel** — F6 migration (`20260424130000_match_history_logo_duel_backfill.sql`) retags 16 historical rows where `match_history.game_ref_id` matches a logo `duel_games` row; DuelService now saves new matches with `match_mode = 'logo_duel'` when `row.game_type === 'logo'`; frontend mappers render "Logo Duel" label.

### Fixed — Pre-landing review hardening

Six additional fixes from the pre-landing `/review` pass. **Losses visible for 0W users** — `getDuelLeaderboardEntryForUser` / `getLogoDuelLeaderboardEntryForUser` stopped short-circuiting on `wins === 0`; a losses-only player now sees "0W — 5L · 0% WIN RATE" on their profile Ratings card instead of a null-masked zero. The leaderboard "Your Rankings" strip still hides unranked users via a frontend `meToRow.duel` `wins > 0` gate. **Duel lobby H2H reflects current mode** — `loadWinStats` + `loadRank` branch on `isLogoMode()`; `/duel?mode=logo` shows logo-duel W/L and logo-duel rank. **Atomic `incrementDuelWins`** — replaced read-modify-write with a `SECURITY DEFINER` `increment_duel_wins(user_id, game_type)` RPC (migration `20260424140000`) so concurrent duel finalizes can't lose a win to a race. **SECURITY DEFINER hardening** — pinned `SET search_path = public, pg_temp` on the 3 logo-duel RPCs (migration `20260424150000`). **Timeout-finalize pipeline** — extracted `finalizeDuelGame(row, scores, winnerId, source)` helper called from both `submitAnswer` and `advanceTimedOutQuestion`; timeout-won duels now correctly increment wins + award XP + trigger achievements + send notifications (pre-existing bug, surfaced by the new Ratings card prominently showing `duel_wins`).

### Added — Test coverage

38 new test cases across 4 new spec files locking in the behaviors above. **`so-rating-card.spec.ts`** (8) — displayValue variants + winRateLabel edge cases. **`duel-lobby.spec.ts`** (5) — mode-aware H2H filter + rank entry selection. **`supabase.service.spec.ts`** (12) — first spec for this service; covers `getDuelLeaderboardEntryForUser` null-vs-0W semantics, `getLogoDuelLeaderboardEntryForUser` symmetry, and the atomic `incrementDuelWins` RPC dispatch. **`duel.service.spec.ts`** (13) — `finalizeDuelGame` asserts the pipeline fires identically from both `submit` and `timeout` sources (match_history save, win increment, XP, achievements, game_type routing).

## [0.9.6.0] - 2026-04-24

### Changed — Role-based typography tokens + codebase-wide migration

Added 5 role-based font-family CSS custom properties to `frontend/src/styles/tokens.css` (`--font-display`, `--font-headline`, `--font-numeric`, `--font-body`, `--font-mono`) and migrated every hardcoded font-family string in the app to reference them. 55 files swept via sed; 4 edge cases (Alfa Slab usage in `styles.scss`, unquoted `monospace` in admin `error-logs.ts`, dead text-treatment mixins in `mixins.css`, and an SVG presentation attribute in `logo-quiz.html`) handled with targeted edits. Zero hardcoded font-family strings remain outside the `@font-face` declaration.

**Role mapping.** `display` = Alfa Slab One (hero / brand), `headline` = Lexend (titles / labels), `numeric` = Space Grotesk (scores / counters / ELO), `body` = Inter (copy), `mono` = JetBrains Mono (debug / code). Each role's fallback chain uses real platform fonts (`Georgia`, `ui-sans-serif`, `system-ui`, `ui-monospace`) rather than the generic `sans-serif` / `serif` so degraded states look intentional, not broken.

**Dead tokens file consolidated.** `frontend/src/styles/abstracts/_tokens.css` had duplicate font defs with `--font-headline` and `--font-numeric` mapped to the **opposite** fonts (headline = Space Grotesk, numeric = Lexend) — these were silently overridden at runtime only because `tokens.css` loaded after `index.css` in `angular.json`. A future reshuffle of the style load order would have flipped every screen's typography. Duplicates removed; `--font-brand` (3 call sites, mapped to Alfa Slab) migrated to the canonical `--font-display`.

**SVG crest monogram.** The "FC" text inside the `logo-quiz.html` hero shield used `font-family="Space Grotesk, sans-serif"` as an SVG presentation attribute, which doesn't resolve CSS custom properties. Replaced with a `.lq-crest-monogram` class in `logo-quiz.css` — class-based CSS wins the cascade over the presentation attribute. While tokenizing, also corrected `font-weight="900"` → `font-weight: 700`: Space Grotesk on Google Fonts only loads up to weight 700, so the old value was browser-synthesized fake bold (doubled strokes, poor letter-fit at display size).

**Dead mixins aligned.** `mixins.css` defined `.so-text-display`, `.so-text-numeric`, `.so-text-label` utility classes that are unused anywhere in the codebase but referenced old hardcoded font strings. Re-pointed to the new tokens; `.so-text-display` weight corrected to 400 to match what Alfa Slab One actually loads.

**Claude-design handoff.** `tokens.css` is now the single source of truth for font tokens. The next feature generation round should reference `var(--font-*)` directly — a short preamble pointing to the file prevents the shadow-tokens problem this commit cleaned up.

## [0.9.5.1] - 2026-04-24

### Fixed — Profile "Last 10 games" now actually caps at 10

The `historyRows` computed in `ProfileComponent` was mapping the full `matchHistory()` signal, so the section labeled "Last 10 games" was rendering every match the user had ever played. Sliced to the first 10 entries inside the computed; the full list remains available via "See all matches ›" on `/profile/history`. Total-games and W/L/D chips are unaffected — they read `matchHistory()` directly, not the paged view.

## [0.9.5.0] - 2026-04-24

### Changed — Profile main screen now uses the so-* design system

The main profile screen is re-composed against the 2026-04-24 profile-flow bundle's Artboard A design language. **Every existing feature is preserved** — this is a visual refactor using the shared DS components, not a product redesign.

**Hero.** Photo background (reuses `/header-banner-bg.jpg`) with a dark scrim + tier-colored glow wash replaces the inline `hero__pitch` SVG. Top chrome reorganised as a single row: back button (when viewing another user), pro chip (when Pro), edit icon (own profile), tier chip. The existing bottom "Edit Profile" button stays too — the icon is a supplementary entry point, not a replacement. Avatar now renders via `so-avatar` (wrapped in the upload zone so click-to-change still works). Tier-colored ring kept via `outline` on the avatar container — `so-avatar`'s internal `[tier]` input was aligned to the 7-tier system in 0.9.4.0, so we could also use it directly; keeping the outline ring as a lightweight alternative that doesn't require passing a tier into the component.

**Sections now use `so-section-header`.** Every eyebrow label ("This Season", "ELO Progression", "Mode Stats", "Last 10 games", achievements) uses the DS component. Consistent vertical rhythm across the screen.

**"This Season" 4-stat grid.** The old absolute-positioned stat row is now a 2×2 grid of `so-stat-card` components: Peak ELO, Accuracy, Questions, Achievements (count). Cleaner, tighter, uses the same visual language as the `/profile/tier` hero.

**Last 10 games.** Custom `.match-row` markup replaced by `so-history-row` (with `[hideElo]=true` because `MatchHistoryEntry` doesn't carry per-match deltas yet — same reason as `/profile/history`). The W/L/D record chips and new "See all matches ›" link (when viewing your own profile) sit in a new `.section__head-extras` row under the section header. Added a `historyRows` computed to `profile.ts` that mirrors the mapper in `/profile/history`, flipping scores to the viewer's perspective and treating BR/TLB matches as neutral stripes (those modes don't have a per-viewer W/L/D notion).

**Account actions use `so-button`.** "Edit Profile" (secondary variant) and "Delete Account" (danger variant) replace the bespoke `.account-action-btn` markup. They stack vertically now instead of side-by-side for better touch targets.

**Preserved verbatim:** tier-progress strip link to `/profile/tier` (new in 0.9.3.0), XP/Level card (renamed `.xp-progress*` → `.xp-card*`, visual unchanged), ELO progression sparkline (SVG), Pro-only "View full analytics →" link, Mode Stats solo card, achievements grid with groups + progress + tap-to-popup, edit profile sheet, achievement detail popup, delete-account confirm modal, guest state, per-user-mode `isOwnProfile()` gating.

**CSS footprint:** `profile.css` shrank from 1,248 lines to 817 (-35%) — the custom `.match-row*`, `.match-badge*`, `.hero__pitch*`, `.hero__stat*`, `.account-action-btn*`, `.xp-progress*` rulesets are all gone, replaced by DS component styles or a handful of fresh selectors (`.hero__bg`, `.hero__top`, `.hero__top-btn`, `.stat-grid`, `.xp-card*`, `.section__head-extras`). Added reduced-motion fallback for all new transitions.

**Not included from the bundle.** Artboard A's "Top Categories" section (no data source), `@handle` and "location" meta line (no fields in the data model), "Share Profile" button (routes to the deferred `/profile/share` screen). The bundle's favourite-team feature (from Artboard E — Edit Profile) also omitted. These are follow-ups, not regressions.

---

## [0.9.4.0] - 2026-04-24

### Changed — Leaderboard-flow refactor + shared tier-promotion overlay

Two coordinated pieces from the 2026-04-24 leaderboard-flow design bundle land together. The leaderboard screen is overhauled onto the shared DS (−1,149 lines net), and a new app-shell celebration overlay replaces three inconsistent per-mode tier-up signals with one. Profile-tier/profile-history routes that landed in v0.9.3.0 are unaffected.

---

**1. Leaderboard screen refactor.** `LeaderboardComponent` collapsed from 729 HTML lines + 989 CSS lines down to 176 + 373 by extracting a single `<lb-section>` subcomponent that renders podium + ranked list + "me below" + empty state from a normalized `LeaderboardRow[]`. The four near-identical blocks (Solo / Logo Quiz / Logo Hardcore / Duel) — each with its own podium markup, list markup, and me-below markup — all now route through the same template.

New `features/leaderboard/leaderboard-row.ts` adapter. Introduces a `LeaderboardRow` shape (`id / rank / username / score / scoreLabel / meta / tier / isMe`) plus `toRows.*` and `meToRow.*` adapters that flatten the four backend entry shapes. Each adapter owns its meta-line format: solo shows `"N questions · X% accuracy"`, logo shows `"N games played"`, duel shows `"NW · ML · X% win rate"`. Duel deliberately leaves `tier` undefined because `DuelLeaderboardEntry` has no ELO field — the DS row falls back to a neutral accent and the avatar ring skips the tier color.

`so-tab-strip` replaces the hand-rolled mode/sub-mode tab buttons. The old `.mode-tabs` + `.mode-tab--active` CSS and the two `<button role="tab">` blocks for Solo/Logo/Duel (and Normal/Hardcore) are gone — one `<so-tab-strip>` each, keyed off `activeTab()` and `logoQuizSubTab()`. WAI-ARIA tablist + arrow-key roving focus come for free from the primitive.

`SoTier` aligned with the game's real 7-tier ELO system. The DS primitives (`so-avatar`, `so-rank-badge`, `so-leaderboard-row`) previously used a speculative 5-tier union (`Legend / Elite / Challenger / Contender / Grassroots`) that didn't exist anywhere in the game — only in the dev UI gallery. `SoTier` now aliases `EloTierId` from `core/elo-tier.ts` (`sunday_league / academy / substitute / pro / starting_xi / ballon_dor / goat`), and `elo-tier.ts` exports a new `getTierMeta(tier)` helper that is the single source of truth for tier label + color + icon. DS primitives import the helper instead of hardcoding their own 5-color map. Ring color on the avatar, stripe color on the rank badge, and border-left + label on the leaderboard row all now render the correct seven colors.

`so-leaderboard-row` gained `meta` and `scoreLabel` inputs. Now renders `{tier icon} {tier label} · {meta}` inline (matching the design's inline format), with `scoreLabel` defaulting to "ELO" and switching to "Wins" for the duel leaderboard. Ring also lights up when `me` is true, so the "you" row gets a visually anchored accent without relying on a separate avatar-you treatment.

`ui-gallery` updated to exercise all seven tiers instead of the phantom five, plus one example of the new `meta`/`scoreLabel` inputs on `so-leaderboard-row`.

---

**2. Shared tier-promotion overlay.** New `TierPromotionService` + `TierPromotionOverlayComponent` mounted at the app shell alongside the existing `LevelUpOverlayComponent`. Consumers call `tierPromotion.show(newTier, eloGained)`; the overlay renders the tier-colored ring, tier icon (pulled from the new `EloTier.icon` field), "You reached *Ballon d'Or*" headline, `+ELO` pill, and a 24-piece confetti burst tinted from `tier.color`/`tier.glow`. Auto-dismisses after 3.5s or on tap; respects `prefers-reduced-motion` by dropping confetti and the ring pulse but keeping the scale-in so the moment still registers.

Replaces three inconsistent in-mode signals with one:

- `solo.ts` — deleted the `tierUpMessage` signal, the 3-second `tierUpTimeout` toast, the `.solo-tier-toast*` CSS (28 lines), and the `<div class="solo-tier-toast">` in `solo.html`. The existing tier-up detection at line 253 now calls `this.tierPromotion.show(newTier, result.elo_change)` and nothing else.
- `logo-quiz.ts` — deleted the `tierPromoted` signal, the `[class.lq-session-elo__tier--promoted]` binding in `logo-quiz.html`, and the `.lq-session-elo__tier--promoted` animation rule (+ its reduced-motion sibling) in `logo-quiz.css`. The promotion branch now fires the overlay while still setting `borderGlow = 'glow-strong'` so the session header also reacts. Non-promotion ELO ticks keep the subtle `glow` border — unchanged. `previousTier` storage shape unchanged (still a tier-id string); the call site now passes the full `EloTier` object to the service instead of just the id.
- `mayhem-mode.ts` — **net-new**. Mayhem had no tier-crossing signal at all. Added detection at the ELO-update site in `submitSessionAnswer`: computes `getEloTier(currentElo - eloChange)` vs `getEloTier(currentElo)` and fires the overlay when they differ and `elo_change > 0`. Stateless-answer path is unaffected (no ELO = no promotion to celebrate).

Why a shell-mounted overlay. Tier promotion is a *player* event, not a *game-mode* event — every mode that touches ELO should celebrate identically. Living in `app.html` means the celebration survives route changes (a player who crosses Starting XI on the final duel question still sees the moment even if they navigate home before it fires). Mirrors `LevelUpService` 1:1 so the pattern is already familiar in the codebase.

`EloTier.icon` added. The seven emoji mascots (🐐 / 🥇 / 🎽 / ⚽ / 🪑 / 🎒 / 🥾) live on `EloTier` now, so every surface that shows a tier — overlay hero, leaderboard row, ranking-legend modal — reads from the same field instead of each re-defining its own lookup. The legend modal in `leaderboard.ts` still carries its own literal table because the ranges/gradient-from colors live there and aren't on `EloTier`; worth unifying in a later pass.

Left as follow-ups (intentional): No demotion celebration — different visual language (sober, not confetti). No promotion queue — if a player somehow gains two tiers in one answer, the service shows the final tier only. The orphaned `@keyframes tier-promote` in `styles/base/_animations.css` is harmless and kept for a future dead-CSS sweep. Screen G (`LBJumpCelebration` post-match results screen) from the design bundle is deferred — needs a routing + data-flow decision before shipping.

**Net diff: +330 insertions / −1,465 deletions** across 22 files. Production build clean; only pre-existing NG8107/NG8102 warnings in unrelated daily/mayhem templates remain. No unit tests for `TierPromotionService`/`TierPromotionOverlayComponent` or the new `lb-section`/`leaderboard-row` adapters — project has no Angular component test infrastructure; acceptable coverage gap for a display-layer refactor.

---

`LeaderboardComponent` collapsed from 729 HTML lines + 989 CSS lines down to 176 + 373 by extracting a single `<lb-section>` subcomponent that renders podium + ranked list + "me below" + empty state from a normalized `LeaderboardRow[]`. The four near-identical blocks (Solo / Logo Quiz / Logo Hardcore / Duel) — each with its own podium markup, list markup, and me-below markup — all now route through the same template.

**New `features/leaderboard/leaderboard-row.ts` adapter.** Introduces a `LeaderboardRow` shape (`id / rank / username / score / scoreLabel / meta / tier / isMe`) plus `toRows.*` and `meToRow.*` adapters that flatten the four backend entry shapes. Each adapter owns its meta-line format: solo shows `"N questions · X% accuracy"`, logo shows `"N games played"`, duel shows `"NW · ML · X% win rate"`. Duel deliberately leaves `tier` undefined because `DuelLeaderboardEntry` has no ELO field — the DS row falls back to a neutral accent and the avatar ring skips the tier color.

**`so-tab-strip` replaces the hand-rolled mode/sub-mode tab buttons.** The old `.mode-tabs` + `.mode-tab--active` CSS and the two `<button role="tab">` blocks for Solo/Logo/Duel (and Normal/Hardcore) are gone — one `<so-tab-strip>` each, keyed off `activeTab()` and `logoQuizSubTab()`. WAI-ARIA tablist + arrow-key roving focus come for free from the primitive.

**`SoTier` aligned with the game's real 7-tier ELO system.** The DS primitives (`so-avatar`, `so-rank-badge`, `so-leaderboard-row`) previously used a speculative 5-tier union (`Legend / Elite / Challenger / Contender / Grassroots`) that didn't exist anywhere in the game — only in the dev UI gallery. `SoTier` now aliases `EloTierId` from `core/elo-tier.ts` (`sunday_league / academy / substitute / pro / starting_xi / ballon_dor / goat`), and `elo-tier.ts` exports a new `getTierMeta(tier)` helper that is the single source of truth for tier label + color. DS primitives import the helper instead of hardcoding their own 5-color map. Ring color on the avatar, stripe color on the rank badge, and border-left + label on the leaderboard row all now render the correct seven colors.

**`so-leaderboard-row` gained `meta` and `scoreLabel` inputs.** Previously only rendered the tier label under the name and hardcoded "ELO" under the score. Now renders `{tier icon} {tier label} · {meta}` inline (matching the design's inline format), with `scoreLabel` defaulting to "ELO" and switching to "Wins" for the duel leaderboard. Ring now also lights up when `me` is true, so the "you" row gets a visually anchored accent without relying on a separate avatar-you treatment.

**`ui-gallery` updated** to exercise all seven tiers instead of the phantom five, plus one example of the new `meta`/`scoreLabel` inputs on `so-leaderboard-row`.

**Net diff: −1,149 lines** across `leaderboard.{ts,html,css}`, `so-avatar.ts`, `so-leaderboard-row.{ts,html,css}`, `so-rank-badge.{ts,html}`, `elo-tier.ts`, and `ui-gallery.html`. Production build clean; only pre-existing NG8107/NG8102 warnings in unrelated daily/mayhem templates remain.

## [0.9.3.0] - 2026-04-24

### Added — Two new profile drilldown routes: `/profile/tier` and `/profile/history`

Ships the two low-risk, display-only drilldown routes from the 2026-04-24 profile-flow design bundle as new standalone feature folders. The main profile screen is untouched apart from two surgical CTAs that reach the new routes. The product-sensitive routes (`/profile/edit`, `/profile/share`) are explicitly deferred.

**`/profile/tier` — Rank Ladder.** New `ProfileTierComponent` at `frontend/src/app/features/profile-tier/`. Shows the user's current tier as a hero (badge + ELO + rank #, background tinted with tier colour + glow), the "path to next tier" strip via the new `so-tier-progress` primitive, all 7 tiers in descending order with current highlighted, and a short ELO explainer. Reads tier boundaries from the single source of truth (`core/elo-tier.ts#getEloTier`) — no hardcoded duplicates. Entry point: tap the tier-progress strip on the main profile hero.

**`/profile/history` — Full Match History.** New `ProfileHistoryComponent` at `frontend/src/app/features/profile-history/`. Fetches the server-side match list via `MatchHistoryApiService.getHistory()` (backend caps: 10 for free / 100 for Pro — exposed as a cap hint in the header). Client-side filter chips via `so-tab-strip` (ALL / WINS / LOSSES / DRAWS), each row rendered via the new `so-history-row` primitive. Battle-royale and team-logo-battle matches are flagged as "draw" for the stripe colour since those modes don't have a W/L/D notion per viewer. Tapping a row navigates to `/match/:id` (existing match-detail route). Loading, error-with-retry, empty, and filter-yields-no-results states all covered. Auth-guarded. Entry point: "See all matches ›" link in the Last 10 games section header on the main profile (shown only on own profile).

**Route ordering.** `profile/tier` and `profile/history` registered BEFORE `profile/:userId` in `app.routes.ts`, otherwise the `:userId` wildcard would swallow the word "tier"/"history" and the new routes would never match. Inline comment documents the gotcha.

**Current profile touched in exactly two places.**
- The `tier-progress` div → `<a>` with `routerLink="/profile/tier"` (same layout; adds hover/active affordance via new `.tier-progress--link` variant). No other behavioral change.
- New `.section__see-all` link "See all matches ›" added to the Last 10 games section header, only when `isOwnProfile()` is true. No other rows or sections changed.

**Shared primitive extensions (both land with this PR; both backwards-compatible).**
- `so-history-row` gains a `[hideElo]` input. MatchHistoryEntry (from the backend) doesn't carry per-match ELO deltas — only `elo_history` does. Setting `hideElo=true` on `/profile/history` hides the right-side "+0 ELO" column entirely rather than showing a misleading zero on every row. Default stays `false` so the existing (future) consumers see no change. When a backend join with `elo_history` lands, flip to `false` and pass real deltas.
- `so-tier-progress` gains an optional `[color]` input (defaults to `--color-accent`). `/profile/tier` passes `currentTier().color` so the progress bar fill and the "next-tier" highlight match the tier-tinted hero above (green for Pro, gold for Ballon d'Or, etc.) instead of always being blue.

**GOAT edge case.** At the top tier, `nextTierThreshold()` returns null. `/profile/tier` now renders a "Top of the ladder" note instead of a nonsensical "Path to GOAT / GOAT · GOAT · +0" strip.

**Pro cap hint accuracy.** `/profile/history` now calls `ProService.ensureLoaded()` on load, so deep-links (push notifications, bookmarks) don't briefly show "upgrade to Pro for 100" to actual Pro users.

**What's NOT in this PR.** The main `profile.html` rewrite from the bundle remains deferred — it would delete achievements, XP progress, ELO sparkline, avatar upload, inline edit sheet, delete-account flow, guest state, per-match-mode badges, and all `lang.t()` i18n. Those are product decisions. The bundle's `/profile/edit` route is also deferred pending a product call on whether to replace the existing inline edit sheet, and `/profile/share` needs image generation + Capacitor share-plugin wiring. And the backend join to surface real per-match ELO deltas (which would let us un-hide the ELO column on history rows) is a separate task.

## [0.9.2.0] - 2026-04-24

### Added — Three new design-system primitives from the profile-flow design brief

Ported the reusable components from the 2026-04-24 profile-flow design bundle (`uHEs6HsVQL_7mqTbRPDWxQ`) into `frontend/src/app/shared/ui/`. Zero consumer changes this release — the existing `profile.html` is untouched. These primitives unblock the upcoming `/profile/tier`, `/profile/history`, `/profile/edit`, and `/profile/share` routes, and will also be consumed by the planned Leaderboards refactor.

**`so-history-row`** — match history list row. Left-stripe color-coded outcome (win=success, loss=error, draw=muted), optional thumbnail (team crest or opponent avatar) with initials fallback, mode label + result chip, opponent/score/time meta line, signed ELO delta on the right. Takes a typed `SoHistoryRowData` object and emits `rowClicked` with the whole row. Deliberately presentation-only — mode-specific rendering (BR score vs 1v1 score, match-mode badges) is the caller's responsibility. Reuses the existing `so-chip` component.

**`so-tier-progress`** — ELO-to-next-tier progression strip. Inputs are plain primitives (`tier`, `nextTier`, `elo`, `nextElo`, `tierStart`) so callers can derive them from any ranking source — ProfileStore, EloService, the new profile-tier route's own data layer. Calculates fill percent and remaining-ELO-to-next-tier internally. Reuses the existing `so-progress-track` component.

**`so-toggle-row`** — settings-list toggle variant. Label + switch, tight vertical padding suitable for stacked settings rows. Uses Angular's `model()` for two-way `[(checked)]` binding. Intentionally distinct from the existing `so-toggle`, which is the richer card variant (supports `label` + `description` + four variants + disabled state) used for high-prominence toggles like the Hardcore mode switch in the Logo Quiz lobby. Both components have a place; the README for each makes the choice obvious.

**Import-path corrections vs the bundle.** The design bundle referenced `ChipComponent` from `'../chip/chip.component'` and `ProgressComponent` from `'../progress/progress.component'` — neither exists in this project. Rewired to `SoChipComponent` from `'../so-chip/so-chip'` and `SoProgressTrackComponent` from `'../so-progress-track/so-progress-track'` (with updated selector `<so-progress-track>` and matching input names). Same final visual, same behavior.

**Not in this release.** The bundle's `profile.html.new` drop-in was a product-level simplification (removes achievements, XP progress, ELO sparkline, avatar upload, inline edit sheet, delete-account, guest state, per-match-mode badges, and all `lang.t()` i18n), not a faithful refactor — and its patch assumed a `ProfileService` surface that doesn't match the real `ProfileComponent`. Keeping the existing `profile.html` untouched until those trade-offs are product-reviewed; the 3 primitives land first so subsequent routes (`/profile/tier` etc.) can compose them when they're scaffolded.

## [0.9.1.2] - 2026-04-24

### Fixed — Redis outage no longer takes down every API route

On 2026-04-23 at 23:29 UTC, Upstash Redis hit its 500,000 request/day cap. Every API route that went through the global `UserThrottlerGuard` (which is all of them) started returning HTTP 500, including anonymous routes like `/api/config/ads`, `/api/config/feature-flags`, and `/api/onboarding/questions`. First-time users opening the app saw the onboarding screen hang until the daily quota reset at midnight UTC.

**Root cause:** The `ThrottlerStorageRedisService` does not fail open. When Redis's `INCR` throws, the exception propagates out of the guard and `AllExceptionsFilter` turns it into a generic 500 for every route. The handler never executes — which is why even trivially-defensive endpoints (`getSetting` wrapped in try/catch, defaults for missing keys) still 500'd.

**Fix:** New `FailOpenThrottlerStorage` decorator in `backend/src/common/throttler/fail-open-throttler-storage.ts` wraps `ThrottlerStorageRedisService`. When the delegate throws, the decorator logs a warn, increments an observable failure counter, and returns a synthetic `ThrottlerStorageRecord` that reads as "under the limit, not blocked". The guard then lets the request through. Rate limiting degrades to **disabled** while Redis is unhealthy; the API stays up.

**Security tradeoff:** During a Redis outage, rate limits are not enforced. A determined attacker could burst during the outage window. Given the alternative is a total API outage for every user, this is the right call — and the first failure is logged at `warn` per request (plus the Redis client's own error handler logs at error level), so the outage is visible in monitoring rather than silent. The synthetic "under-limit" record never marks a request as blocked, so legitimate 429s (from successful-but-over-limit Redis calls) still fire normally.

**Test coverage:** 8 regression tests in `fail-open-throttler-storage.spec.ts` cover: healthy delegation, blocked-record pass-through (ensures legitimate 429s still fire), synthetic response shape, ttl echo, failure counter, warn logging, and the exact outage stack trace from 2026-04-23.

## [0.9.1.1] - 2026-04-24

### Fixed — Duel-timeout cron frequency dropped from 30s to 2min to cut Upstash Redis load

The `DuelTimeoutService.advanceTimedOutQuestions` cron in `backend/src/duel/duel-timeout.service.ts` ran every 30 seconds, calling `acquireLock` + `releaseLock` on every tick (2 Redis commands × 2 runs/min × 60 × 24 × 30 ≈ **173k commands/month**, just from this one idle cron on Railway with zero user traffic). That single cron was responsible for the 50k/month Upstash threshold being crossed in pure dev.

Lowered the schedule from `*/30 * * * * *` to `0 */2 * * * *` — ~4× fewer runs per hour, dropping this cron to ~43k commands/month. AFK duels now auto-advance within 2 minutes instead of 30 seconds, which is acceptable because the client already calls the timeout endpoint on question expiry; this cron only catches the rare case where neither player's browser is active.

## [0.9.1.0] - 2026-04-23

### Changed — Home-flow refactor: Logo Quiz surfaced once, 2 new DS primitives

Home page information architecture simplified from three tiers to three sections: Featured → Multiplayer → Pro Arena. Logo Quiz now appears **once** (as the Featured hero) instead of four times — the three sub-mode rows (Solo Quiz / Logo Duel / Team Logo) are gone because the v0.9.0.0 lobby already surfaces Solo / Duel / Royale tabs. The "Team Logo" surface is no longer a home-level entry; it's reached via the lobby's Royale tab.

**`so-multiplayer-card`** — new shared DS component. Generalises the inlined `.two-player-card` pattern from `home.html` into a hero-image card with a split-CTA footer (`primary` / `secondary` inputs typed as `{label, sub?, icon?}`, outputs `primaryPressed` / `secondaryPressed`). Accepts an `accent` CSS color that drives the button press-glow via `--mp-accent`. Reusable for future friend-challenge and private-room invite surfaces. Visuals are the lifted `.two-player-card` rules; outer is a `<div role="group">` (was a `<div>`), no more nested-button anti-pattern.

**`so-section-header`** — new shared DS component. Eyebrow label above a group of mode rows / cards, with an optional right-side `action` string (e.g. "See all") that emits `actionClicked`. Replaces the ad-hoc `<div class="so-section-header">` in `home.html`. `tight` input removes the top margin for cases where the header sits flush under another element.

**Logo sub-mode rows removed, ~40 lines gone from `home.html`.** `goLogoDuel()` and `goTeamLogoQuiz()` handlers deleted from `home.ts`. Routes `/duel?mode=logo` and `/battle-royale?mode=team_logo` still work — the lobby's tab strip is the new entry point.

**`home.css` shrinks from 217 → 116 lines (-46%).** Removed: `.two-player-card*` (now in the DS component), `.logo-modes-tier` (surface deleted), `.so-section-header` (now in the DS component). Layout rules, stagger reveal, Pro Arena breathing ambient, and reduced-motion fallbacks all preserved.

**Analytics continuity in `logo-quiz.ts#setSubMode`.** Every sub-mode tab selection now fires the same `select_content` event the old home-page rows fired: `item_id: 'logo_duel'` for the Duel tab and `'team_logo_quiz'` for the Royale tab. Same event name, same `content_type`, same item_id strings, so existing dashboards keep working with zero migration. Solo tab deliberately fires no event (the hero card already fires `'logo_quiz'` and Solo is its default landing tab; an additional event here would double-count). Dedup on `next === previous` prevents tab-fidgeting noise. Deep-links (e.g. `/logo-quiz?tab=duel`) bypass this path via the URL→activeSubMode effect, matching the pre-refactor behavior where deep-links to `/duel?mode=logo` also never fired `'logo_duel'` from home.

**Small UX fixes from `/review`.** Removed a misleading `cursor: pointer` + active-scale from the `so-multiplayer-card` outer container (only the inner CTAs are clickable; the pointer cursor on the dead zone between title and buttons was a carry-over from the old `.two-player-card` that fooled the hover state). Moved the Logo Quiz hero subtitle through `LanguageService.t().logoQuizHeroSubtitle` so the one string unique to this refactor isn't adding to the i18n backlog.

## [0.9.0.2] - 2026-04-23

### Changed — Native app icon + splash refresh, version bump to v1.1.7

Regenerated the Android and iOS launcher icons and splash screens from a new source-asset set (`frontend/assets/icon.png`, `icon-foreground.png`, `icon-background.png`) via `@capacitor/assets`.

**Android — v1.1.6 → v1.1.7:**
- `versionCode 16 → 17`, `versionName "1.1.6" → "1.1.7"` in `build.gradle`.
- Adaptive icon background switched from the color drawable `@color/ic_launcher_background` to a full-raster `@mipmap/ic_launcher_background` (new `ic_launcher_background.png` per DPI bucket). Gives the icon proper contrast and depth on Android 8+ launchers that render adaptive-icon background layers independently of the foreground.
- Added `ldpi` DPI bucket coverage (both mipmap and drawable) — earlier releases omitted it, which left very low-DPI devices scaling from larger buckets.
- Full night-mode splash coverage (`drawable-land-night-*` and `drawable-port-night-*` across every DPI bucket, plus a `drawable-night` default). Prevents the splash from looking out of place on devices with system dark theme active during cold launch.
- Minor `AndroidManifest.xml` formatting cleanup (no behavior change).

**iOS — v1.5 → v1.6:**
- `CURRENT_PROJECT_VERSION 6 → 8`, `MARKETING_VERSION 1.5 → 1.6` in `project.pbxproj`.
- `IPHONEOS_DEPLOYMENT_TARGET 15.0 → 15` (Xcode auto-normalization; no effective deployment-target change).

### Changed — Shell bottom-nav inner padding bump

Bumped `.bottom-nav` inner padding from `0.5rem + safe-area-inset-bottom` to `1rem + safe-area-inset-bottom`. Gives nav items more breathing room above the home indicator / safe-area zone and matches the density used elsewhere in the shell. Removed an unused `gap` and `padding` declaration on `.bottom-nav__item` that was being overridden in practice.

### Added — Flagship redesign brief doc

Captured the brief used during the 2026-04-23 design-system session at `docs/superpowers/specs/2026-04-23-design-system-flagship-brief.md`. Intended as a handoff target for the claude-design agent or any future design-focused redesign pass: forge the reusable `so-*` primitive set against one real consumer (`/blitz`) before fanning out to all features.

## [0.9.0.1] - 2026-04-23

### Fixed — CI npm ci failure after adding @capacitor/assets

`frontend/package-lock.json` was out of sync with `frontend/package.json` because v0.9.0.0 added `@capacitor/assets@^3.0.5` to devDependencies without regenerating the lockfile. GitHub Actions (`npm ci`) failed with ~260 "Missing from lock file" entries covering the `@capacitor/assets` → `@trapezedev/project` → `sharp` transitive tree. Regenerated the lockfile with `npm install --package-lock-only`; `npm ci --dry-run` now installs cleanly. Railway was unaffected — its build uses the forgiving `npm install` rather than strict `npm ci`.

## [0.9.0.0] - 2026-04-23

### Added — Logo Quiz lobby overhaul with 3 sub-mode tabs

Logo Quiz now has a full-featured lobby that lets players pick their game mode without leaving the page. Tapping the Logo Quiz card reveals three sub-mode tabs — Solo, Duel, and Royale — each with its own color identity, hero treatment, and primary action. The whole experience is redesigned around the new StepOver design system spec.

**Three sub-mode tabs in the lobby.** Solo keeps the existing climb-the-ladder flow. Duel surfaces your duel win rate and leaderboard rank in a versus card, then routes to `/duel?mode=logo` on tap. Royale opens a bottom drawer with Create Private Room + Join With Code options — no more navigating away to the battle-royale lobby just to tap another button. The active tab is synced to the URL as `?tab=duel|royale`, so deep-links and browser back/forward work.

**Per-mode visual identity.** The hero background is now a color-matched shield-and-star SVG crest with a radial glow — blue for Solo, red for Duel, gold for Royale (and red when Hardcore is on). Replaced ~1.2MB of PNG backgrounds with a ~2KB inline SVG that switches instantly on tab change. Each sub-mode's primary CTA inherits its tab color: Find Duel is red, Enter Royale is gold, Start Quiz stays StepOver blue.

**Logo-prominent question template.** The in-game question screen for LOGO_QUIZ category now centers a large crest (72vw, up to 18rem) with a mode-colored glow halo, an "ORIGINAL" pill on reveal, and a centered input below. The searchable team-name autocomplete, 30s timer, and fuzzy-match backend are unchanged — only the visual treatment changed.

**Redesigned Session Complete screen.** ELO delta is now the hero stat in a 3rem display, with a color-coded up/down border stripe. Three supporting stat tiles (Answered / Correct / Accuracy) replace the old list-of-pairs layout. Primary CTA is full-width Play Again; secondary is ghost Back to Home.

**Duel compact stats in versus card.** Shows win rate percent, rank, and W/L/games-played sub-line. Falls back to a "NEW CHALLENGER" empty state when the player has no duel history. Stats come from the existing backend `duelMe` endpoint which aggregates all duel game_types — a future backend split by `game_type='logo'` will make these logo-duel-specific.

### Added — Two new design-system primitives

**`so-tab-strip`** — segmented tablist with full WAI-ARIA support (roving tabindex, ArrowLeft/Right/Home/End key navigation, `aria-controls`/`aria-labelledby` bidirectional linking). Each tab can optionally route via `routerLink` (renders as `<a>`) or emit a `tabChange` event (renders as `<button>`). Supports an optional sublabel and per-tab accent color. Re-usable across any future tabbed lobby.

**`so-toggle`** — glass-tile switch with label + description + pill switch. Four variants (default / danger / success / pro), with danger pulsing red when active (for destructive mode toggles like Hardcore). Emits the new boolean value via `checkedChange`. Replaces the old bespoke Hardcore toggle markup.

### Changed — `so-button` primary variant feels heavier

Font weight 600 → 700 across all variants; primary box-shadow changed from symmetric glow to drop shadow (`0 6px 20px rgba(0,122,255,0.35)`) for more grounded visual weight. Added two new variants matching `so-chip`'s vocabulary: `error` (bright red with matching drop shadow, used for Find Duel CTA) and `gold` (pro-gold with dark text, used for Enter Royale CTA). Size `lg` grew 56px → 60px for a more commanding presence.

### Removed — Dead CSS selectors

- `.lobby-start-btn--purple` from `_lobby.css` — logo-quiz was its only consumer and has migrated to `<so-button>`.
- `.gq__question-card--logo` and `.gq__logo-image` from `game-question.css` — superseded by the new `.gq__logo-stage` / `.gq__logo-frame` / `.gq__logo-hero` treatment.

### Fixed — Accessibility and correctness polish from pre-landing review

- Royale tab's "Pro unlocks unlimited" upsell hint was a `<span (click)>` inside `<p>` — not keyboard-focusable. Converted to a proper `<button>` so screen-reader and keyboard users can activate it.
- `so-toggle` description is now announced via `aria-describedby` — previously only the label was exposed to assistive tech, leaving users without context on what a toggle does.
- Removed `priority` from per-question and per-tab `ngSrc` image bindings to eliminate NgOptimizedImage LCP warnings that would fire on every question reveal.
- Replaced `??` with `||` on the versus-card initials fallback so empty-string Supabase emails (phone-auth, Apple private-relay) correctly fall through to "YOU" instead of rendering blank.
- Sub-mode tab state is now URL-first: `setSubMode` writes to the query param, a `queryParamMap` subscription updates the signal. No bidirectional sync loop; deep-links, back/forward, and invalid `?tab=xyz` values (fallback to Solo) all work.
- Title and subtitle in the lobby hero are now left-aligned (overriding the shared `.lobby-title`/`.lobby-subtitle` center default). Matches the designer mockup and is more natural for mobile read-flow.
- Stat cards in the Solo panel now use left-aligned content and compact horizontal padding — "ELO RATING" and multi-word tier names like "SUNDAY LEAGUE" no longer wrap to two lines and inflate card height.
- Tab-panel container has `min-height: 19rem` so the outer frame stays stable when switching between Solo/Duel/Royale — prevents a jolt on tab change.

## [0.8.19.2] - 2026-04-21

### Added — iOS Google OAuth client ID + real iOS AdMob ad unit IDs

Replaced the iOS placeholder values in the Capacitor and environment configs with the production credentials now that the AdMob iOS app and the iOS Google OAuth client ID exist.

**Google Sign-In — separate iOS + Web client IDs.** The `GoogleAuth` plugin config previously set `clientId` to the Web OAuth client ID, which only happened to work for the Android audience check — on iOS the native sign-in sheet requires a platform-specific iOS OAuth client ID. Split into two fields:
- `clientId`: `215249721443-dldujn3efff1onlmft2u30ikih89q294.apps.googleusercontent.com` (new iOS OAuth client)
- `serverClientId`: the existing Web OAuth client ID (used by Android as the `aud` claim on the id_token, and by the backend when verifying ID tokens with `google-auth-library`)

Added the reversed iOS client ID (`com.googleusercontent.apps.215249721443-dldujn3efff1onlmft2u30ikih89q294`) as a second entry under `CFBundleURLTypes` in `Info.plist`. Google's OAuth flow redirects back to the app via this scheme after the user authenticates — without it, the native sign-in sheet hangs after consent. The existing `stepovr://` scheme is preserved.

Added `googleIosClientId` field to both `environment.ts` and `environment.prod.ts` so code paths that need the iOS client ID (e.g. backend token audience when verifying iOS-issued tokens, or future native sign-in debug logs) can read it from the same env surface as `googleWebClientId`.

**AdMob iOS — real App ID + 3 ad unit IDs.** The `~5298641906` App ID replaces the `~6079077395` placeholder (which was the Android App ID duplicated into the iOS slot). `appIdIos` in `capacitor.config.ts` + `admobAppIdIos` in env both now use the real iOS value. Populated `admobBannerIos`, `admobInterstitialIos`, and `admobRewardedIos` with their respective AdMob-issued ad unit IDs. Android `admobBannerAndroid` is still empty — pending banner ad unit creation on the Android side (interstitial + rewarded Android IDs were already populated from prior work).

Ran `npx cap sync ios` to copy the updated `capacitor.config.ts` → `ios/App/App/capacitor.config.json` so the runtime picks up the new plugin values. Verified `GoogleService-Info.plist` is still registered in the pbxproj after sync (registration helper is idempotent).

## [0.8.19.1] - 2026-04-21

### Added — iOS native project generated + Firebase SDK wired + push/splash/network plugins

First runnable iOS native project for StepOvr. `npx cap add ios` generated `frontend/ios/App/` (Xcode project + CocoaPods workspace + App target). This commit wires Firebase into the iOS build and adds the Capacitor plugins the launch plan requires.

**`GoogleService-Info.plist` registered in Xcode project.** `cap add ios` placed the plist at `frontend/ios/App/App/GoogleService-Info.plist` but did not register it as a bundle resource — so the Firebase SDK would not have found it at runtime. Added a one-off helper at `frontend/scripts/add-googleservice-plist.js` that calls the `xcode` npm package's low-level primitives (`addToPbxBuildFileSection`, `addToPbxFileReferenceSection`, `addToPbxResourcesBuildPhase`, `addToPbxGroup`) to insert the 4 required pbxproj entries into the "App" group and the App target's Resources build phase. The script is idempotent — re-running after `cap add` is safe. The built-in `addResourceFile` helper doesn't work for Capacitor projects because Capacitor's "App" group is identified by `path`, not `name`, and the project has no flat "Resources" group.

**`AppDelegate.swift` rewritten for Firebase + push notifications.** Imports `FirebaseCore`, `FirebaseMessaging`, and `UserNotifications`. Calls `FirebaseApp.configure()` at the top of `didFinishLaunchingWithOptions` (must run before any Firebase SDK usage), then wires the messaging delegate + notification center delegate to `self`. Adds `didRegisterForRemoteNotificationsWithDeviceToken` (sets `Messaging.messaging().apnsToken` for FCM+APNs bridging *and* posts `capacitorDidRegisterForRemoteNotifications` so `@capacitor/push-notifications` can fire its `registration` event) plus the matching `didFailToRegisterForRemoteNotificationsWithError` handler. The pre-existing `ApplicationDelegateProxy` URL + user-activity handlers are preserved unchanged — they still route deep links through Capacitor.

**`Info.plist` — push background mode, App Tracking Transparency, portrait lock.** Added `UIBackgroundModes: [remote-notification]` so the app can receive silent push payloads while suspended. Added `NSUserTrackingUsageDescription` (required before iOS 14.5+ can present the ATT prompt for AdMob's IDFA access — without it, the app crashes on `ATTrackingManager.requestTrackingAuthorization`). Added `ITSAppUsesNonExemptEncryption: false` so App Store Connect doesn't prompt for export compliance on every upload. Removed iPhone landscape orientations — the UI is portrait-only per `capacitor.config.ts` and the manifest; iPad keeps portrait + upside-down portrait.

**`App.entitlements` — push capability + webcredentials.** Added `aps-environment: development` (dev/TestFlight APNs sandbox — must flip to `production` before archiving for App Store; comment in the file marks this as a pre-release checklist item). Added `webcredentials:stepovr.com` to the associated-domains array so iOS password autofill recognizes the stepovr.com domain alongside the existing `applinks:` entries.

**Capacitor plugins installed + synced.** 6 new plugins wired into `package.json`:
- `@capacitor-firebase/app@^8.2.0` — initializes FirebaseApp on both platforms, required peer for other `@capacitor-firebase/*` plugins
- `@capacitor-firebase/crashlytics@^8.2.0` — captures unhandled JS exceptions + native crashes, uploads to Firebase Crashlytics
- `@capacitor-firebase/messaging@^8.2.0` — FCM token retrieval + foreground/background push handling (iOS receives via FCM-APNs bridge)
- `@capacitor/push-notifications@^8.0.3` — permission prompt API + local notification presentation (paired with `@capacitor-firebase/messaging` — the former handles the iOS user-facing permission flow, the latter handles the token round-trip)
- `@capacitor/splash-screen@^8.0.1` — native splash screen (replaces the web-only setTimeout + CSS fade)
- `@capacitor/network@^8.0.1` — offline detection for the upcoming `OfflineBanner` component

`npx cap sync` ran `pod install` on iOS (added 7 new Capacitor-Firebase pods + FirebaseCore/Crashlytics/Messaging transitive dependencies — 62s pod resolution) and regenerated the Android `capacitor.settings.gradle` + `capacitor.build.gradle` plugin manifests. Android Firebase wiring (google-services gradle plugin, firebase-bom, firebase-analytics + firebase-crashlytics in `app/build.gradle`) was already in place from earlier work.

**Known follow-ups (deferred):**
- `aps-environment` must flip to `production` before archiving for App Store (TODO comment in entitlements).
- The Firebase project ID in the plist is `gen-lang-client-0272230126` — consider renaming in the Firebase Console if a cleaner project ID is preferred before launch (changing it now requires regenerating the plist + `google-services.json`).
- No `FirebaseMessaging` delegate implementation yet — token retrieval + delivery handling will land with the `PushNotificationService` in the next commit.

## [0.8.19.0] - 2026-04-21

### Added — App Store launch prep: real Apple identifiers + push/splash config

Pre-launch config wiring now that Apple Developer Program access is live. No runtime behavior changes in the Angular app — this just replaces placeholders with real identifiers and scaffolds native plugin config for the upcoming iOS/Android build.

**Universal Links AASA — real Team ID + webcredentials.** `frontend/public/.well-known/apple-app-site-association` now uses `6WSPY24ZZS.com.stepovr.app` (Apple Team ID `6WSPY24ZZS`) instead of the `TEAMID.com.stepovr.app` placeholder. Added `webcredentials.apps: ["6WSPY24ZZS.com.stepovr.app"]` so the iOS app can receive password autofill suggestions for the stepovr.com domain — required for Sign In with Apple account linking.

**Capacitor plugin config scaffolded.** `capacitor.config.ts` gains two plugin blocks ahead of their `npm install`:
- `SplashScreen` — 2s display, auto-hide, black background, 600ms fade-out (matches the existing `AppComponent` web splash behavior).
- `PushNotifications` — presents badge/sound/alert when a notification arrives while the app is foregrounded.

Existing `Keyboard`, `GoogleAuth`, and `AdMob` plugin configs are untouched (real values preserved).

**App name standardized to "StepOvr".** `frontend/public/manifest.webmanifest` was still using the legacy "StepOver" spelling — updated to match the Capacitor `appName`, Supabase profile display, and App Store listing. Description updated to reflect current modes (duels, battle royale, logo quiz). Related applications entry for iTunes now points at the real App Store ID `6762849377`.

**`appVersion` reset to `1.0.0` / `1.0.0-dev`.** The internal `VERSION` file continues the 0.8.x scheme for development iterations, but the user-facing `environment.appVersion` reset from `1.7.0` → `1.0.0` (prod) and `1.7.0-dev` → `1.0.0-dev` (dev) — this is the first version in the App Store and Play Store, so the in-app version indicator must show `1.0.0` on launch day.

**AdMob App ID + banner ad unit fields scaffolded.** New empty env fields (`admobAppIdIos`, `admobAppIdAndroid`, `admobBannerIos`, `admobBannerAndroid`) in both environment files — will be populated once the AdMob console setup produces iOS-specific App IDs and banner ad units. Interstitial and rewarded ad unit IDs (already wired for Android) are untouched.

**Real App Store ID `6762849377` populated** in `environment.stores.appStoreUrl` and `appStoreId` — replaces the `XXXXXXXX` placeholder. Unblocks the App Store smart banner on the marketing landing page and any in-app "rate us" / "update available" prompts that link back to the App Store.

## [0.8.17.1] - 2026-04-21

### Fixed — Home page: restore Logo Quiz Duel + Team entry points

The Phase 3 home migration (v0.8.17.0) dropped the 3-mode Logo Quiz hero from the old `<app-battle-hero>` — it became a single `<so-mode-card>` that navigated only to `/logo-quiz`. Two entry points that used to live inline inside the hero were orphaned: **Logo Duel** (`/duel?mode=logo`) and **Team Logo** (`/battle-royale?mode=team_logo`). The routes still worked if you typed the query param manually, but the home-page discovery surface was gone.

**Fix.** New section added directly under the Logo Quiz hero: 3 `<so-mode-row>` tiles — Solo Quiz, Logo Duel, Team Logo — in a purple-tinted ambient container (`rgba(168,85,247,0.07)` gradient, 1px purple border) that visually pulls up into the hero above (`margin-top: -8px`). Stagger reveal 120ms / 180ms / 240ms to match the Pro Arena pattern without competing for attention. `prefers-reduced-motion` guard extended.

**Methods restored on `HomeComponent`:** `goLogoDuel()` (auth-gated, navigates `/duel?mode=logo`), `goTeamLogoQuiz()` (auth-gated, navigates `/battle-royale?mode=team_logo`). Both emit `select_content` analytics events (`logo_duel`, `team_logo_quiz`). Solo Quiz row reuses the existing `goLogoQuiz()` method.

**State wiring:** Logo Duel row badge + subtitle bind to the existing `duelHint()` / `duelBadge()` computed signals (Pro quota is shared with standard Duel). Team Logo row badge binds to `battleRoyaleBadge()` (shared BR trial quota). No new computed signals needed.

### Scope

Home page only. No other screen touched. Visual purple accent uses legacy `--color-purple` (#a855f7) token, consistent with the Logo Quiz sub-brand from the pre-migration home.

## [0.8.17.0] - 2026-04-21

### Added — Home page on StepOver design system (Phase 3, screen 1)

First feature screen rebuilt on the `so-*` primitive library landed in v0.8.16.0. Home now renders entirely through `so-mode-card` / `so-mode-row` / `so-chip` instead of the legacy `battle-hero` / `mode-card` / `section-header` stack.

**Three tiers, cleaner layout.** TIER 1 hero is a Logo Quiz `<so-mode-card>` (220px, gemini-logo background). TIER 2 is the bespoke 2-player card, preserved as-is because its Local/Online action pair is genuinely unique to that surface. TIER 3 Pro Arena stacks Battle Royale / Duel / Solo / Blitz as `<so-mode-row>` entries inside a gold-glass breathing container that subtly animates to pull the eye. Home CSS keeps the background drift animation and adds staggered reveal on first paint, with a `prefers-reduced-motion` guard for accessibility.

**Home component shrank.** `home.ts` drops `battle-hero` / `mode-card` / `section-header` / `logoModes` computed / `HeroMode` type + `onLockedModeClick` / `onLogoModeClick` / `goLogoDuel` / `goTeamLogoQuiz` / `goNews` / `goDaily` plumbing. Net: 178 insertions, 413 deletions across `home.ts` / `home.html` / `home.css`.

### Changed — Material Symbols icon subset

`index.html` Google Fonts request expanded from 6 icons (`casino,groups_3,key,military_tech,shield,swords`) to 12 (`arrow_back,bolt,casino,emoji_events,filter_list,groups_3,key,military_tech,search,settings,shield,swords`). Without the expansion, Home's Solo tile (`materialIcon="emoji_events"`) and Blitz tile (`materialIcon="bolt"`) rendered the literal text "emoji_events" / "bolt" instead of the glyph, because the subsetted Material Symbols font didn't contain those ligatures. The legacy `Material Icons` font (also loaded, unsubsetted) carried the glyphs for elements using `class="material-icons"`, which is why some icons appeared to work while others didn't.

### Fixed — Pre-landing review follow-ups

Three small corrections caught by `/review` before shipping:

- `so-mode-row.html` — legacy `*ngIf="materialIcon()"` converted to `@if (materialIcon()) { ... }`. Every other new `so-*` component uses Angular 17+ control-flow; this one was inherited from the bundle and stuck out.
- `ui-gallery.html` / `ui-gallery.css` — inline `style="font-family: 'Space Grotesk'; ..."` on the gallery `<h1>` extracted to a `.ug-title` class in `ui-gallery.css`.
- `tokens.css` — `--color-destructive` restored from pale pink `#ffb4ab` (Material on-dark-error palette) back to strong red `#ef4444`. Battle Royale loss banners (`battle-royale-play.css:318-319`) use this token for border + text color and pale pink washed out the visual urgency.

### Scope

Only the home screen is migrated in this release. `/solo`, `/leaderboard`, `/profile`, `/duel`, `/battle-royale`, `/blitz`, `/mayhem`, `/logo-quiz`, `/daily`, `/news` still render on the legacy `app-*` shared components — those migrations ship independently in follow-up Phase 3 PRs per the playbook tier order.

## [0.8.16.0] - 2026-04-21

### Added — StepOver design system foundation (Phase 1 + 2)

Tokens, mixins, tailwind extensions, and 12 `so-*` primitive components landed behind a dev-only verification route — with **zero feature screens edited**. This is the foundation the screen-by-screen migration (Phase 3) will consume.

**Foundation.** `frontend/tailwind.config.js` merges the StepOver bundle additively: new `surface.*`, `tier.*`, `warning`, `pro`, `accent.dim` colors; `fontFamily.display` alias; radii, glow shadows, glass backdropBlur; `pulse-accent` animation. The orphan `tailwind.config.js` at repo root is removed. `frontend/src/styles/tokens.css` and `frontend/src/styles/mixins.css` now load via `angular.json` styles array **after** `styles.scss` — that ordering is what lets StepOver `--mat-sys-*` overrides beat the `mat.theme()` SCSS output and re-skin every existing Material component in place. Google-Fonts `@import url()` stripped from `tokens.css` (already delivered via `<link>` in `index.html`), and Space Grotesk weight 500 added to the existing font link.

**Component library.** 12 new standalone Angular 20 components under `frontend/src/app/shared/ui/`, each split into `.ts`/`.html`/`.css`: `so-button`, `so-chip`, `so-mode-card`, `so-mode-row`, `so-answer-card`, `so-progress-track`, `so-avatar`, `so-rank-badge`, `so-leaderboard-row`, `so-stat-card`, `so-top-bar`, `so-icon-button`. Barrel at `shared/ui/index.ts`. `@app/*` path alias added to `tsconfig.json` so consumers can write `import { SoButtonComponent } from '@app/shared/ui'`.

**Dev verification route.** `/dev/ui-gallery` (unlinked, not in nav) renders every component in every documented state. Used to validate the library before Phase 3 screen migration starts.

### Scope

Foundation only. No feature screen edited; existing `app-primary-btn`, `app-mode-card`, `app-page-header`, per-feature answer buttons all unchanged. Phase 3 screen migration per `docs/superpowers/specs/2026-04-21-design-system-phase-1-2.md` Tier 1 deferred to its own PR.

### Known items deferred to Phase 3

- **Tier taxonomy mismatch.** The `SoTier` type used by `so-avatar`, `so-rank-badge`, `so-leaderboard-row` is 5 values (Legend/Elite/Challenger/Contender/Grassroots). The live ELO system is 7 tiers (Iron/Bronze/Silver/Gold/Platinum/Diamond/Challenger). Reconciliation (replacement vs. presentation grouping) is a Phase 3 design decision.
- **Legacy `styles/abstracts/_tokens.css`** remains loaded alongside new tokens (new overrides win). Cleanup deferred.

### Tests

No new unit tests (components are pure presentation; build + `/dev/ui-gallery` is the verification gate). `npm run build` passes. `npm run test` unchanged.

## [0.8.15.0] - 2026-04-21

### Added — Logo duel review: image + masked answers + eye toggle

Pro users who review a past logo duel can now see the obscured logo they played plus mask-and-reveal each question's answers. Turns the match-detail screen into a practice surface — "who was this?" → try to remember → tap the eye → see the truth.

**Backend enrichment.** `MatchHistoryService.getMatchDetail` (`backend/src/match-history/match-history.service.ts`) now folds `game.questions[i].image_url` into each `question_results[i]` when `game.game_type === 'logo'`. Standard duels fall through unchanged. Non-Pro users get `question_results` stripped as before, so the new `image_url` field rides through the existing Pro gate with no new leak vector. `getDuelGameById` (`backend/src/supabase/supabase.service.ts`) now selects the `questions` column; `DuelQuestionDetail` (`backend/src/common/interfaces/match.interface.ts`) gains an `image_url?: string` field.

**Frontend review UX.** `MatchDetailComponent` (`frontend/src/app/features/match-detail/match-detail.ts`) adds:
- `isLogoDuel` computed — true when any question in the breakdown carries `image_url`.
- `revealedQuestions: Set<number>` signal — per-question reveal state, default empty.
- `toggleReveal(index)` / `isRevealed(index)` — flip state per question.
- `maskAnswer(value)` — replaces non-whitespace chars with `*` and caps at 14 to avoid revealing extreme-length answers. Spaces preserved so word count is still a clue.

**Template + styles.** `match-detail.html` renders the obscured logo above each logo-duel question, plus a `Reveal`/`Hide` pill with `visibility` / `visibility_off` Material icons. Per option B of the pre-build design check: **all three answers** (correct, host, guest) are masked until the eye is tapped. Reveal-button active state uses the same accent treatment as the all-matches screen (`rgba(56, 189, 248, 0.12)` + `#38bdf8` text).

### Scope — Pro only, logo duels only (v1)

- Non-Pro users still see the existing "Unlock question review with Pro" paywall — the image + mask UX is additive on top of the already-Pro-gated question breakdown.
- Team Logo Battle (BR path, `br_questions`) not touched in v1 — different data plumbing. Deferred until requested.
- Solo Logo Quiz has no match-history entry today, so no change there.

### Tests

Three new specs in `backend/src/match-history/match-history.service.spec.ts`:
- `enriches duel question_results with image_url for logo duels` — Arsenal + Chelsea mock, verifies per-index pairing.
- `leaves question_results unchanged for standard (non-logo) duels` — regression guard so the enrichment branch is bypassed when `game_type !== 'logo'`.
- `strips image_url for non-pro users along with the rest of question_results` — confirms the new field rides the existing Pro gate.

## [0.8.14.1] - 2026-04-21

### Changed — Sim tooling polish

Three consolidated hygiene wins on the dev-only simulation tooling.

**Moved sim files into `scripts/sim/`.** `e2e-game-sim.mjs`, `duel-batch.mjs`, `sim-realism.mjs`, and `wipe-account.mjs` were cluttering the project root alongside `VERSION`, `CHANGELOG.md`, and `package.json`. They now live under `scripts/sim/` where they belong, clearly flagged as tooling. Relative paths (`backend/.env` env-loader, `backend/node_modules/@supabase/supabase-js` require) updated to `../../backend/...` and verified to still resolve when the scripts are invoked from any working directory (ran a smoke test from `/tmp` — finds backend/.env correctly via `import.meta.url`-anchored URL).

**Credentials no longer hardcoded.** `e2e-game-sim.mjs` and `duel-batch.mjs` had `email: 'mnkzyy@hotmail.com'` + `password: 'Manos1995'` literals in `getToken()`. Both now read `SIM_EMAIL` and `SIM_PASSWORD` from `process.env` (auto-loaded from `backend/.env` by the existing `loadBackendEnv` / `readFileSync` code already in those files). Missing vars throw a clear error telling the operator where to set them. `wipe-account.mjs` already used `WIPE_EMAIL` / `WIPE_PASSWORD` correctly.

**Fixed logo-duel win skew in `duel-batch.mjs`.** Prior behavior: peeked-correct answers submitted instantly, beating the bot's realistic 3–8s think time nearly every question. Result: `ANSWER_CORRECT_RATE=0.5` produced ~80% duel wins (10/10 on logo, 8/10 on standard). Fix: inject a human-like pre-submit pause — 2.5–5.5s for correct answers, 1.2–3.0s for wrong — so the bot gets a fair shot at beating us. Also removed the trailing fixed `sleep(1200)` that was redundant with the new pre-submit delay. Future batches should land closer to the requested rate.

Operator setup for future sim runs: add `SIM_EMAIL=...` and `SIM_PASSWORD=...` to `backend/.env` (never commit), OR export them in the shell before running.

No production code touched; this is dev-only tooling consolidation.

## [0.8.14.0] - 2026-04-20

### Fixed — Analytics Category Strengths widget (issue #95)

Three defects in the Category Strengths section of the analytics screen, resolved end-to-end in the backend aggregator.

**Bug 1 — "Strongest" and "Needs work" resolved to the same category.** When only one category passed the min-sample threshold (5 answers), the old code sorted the same single-element array ascending and descending, landing both callouts on the same bucket. `pickStrongestWeakest` in `backend/src/analytics/analytics.service.ts` now requires at least 2 distinct rankable buckets before computing `weakest`; with one qualifying category, `strongest` is returned and `weakest` is `null` (the widget then hides the "Needs work" callout).

**Bug 2 — `Unknown` bucket leaking into user-facing breakdown lists.** The old code stripped `'unknown'` from the strongest/weakest ranking but left it in the `by_category`, `by_era`, `by_competition_type`, and `by_league_tier` arrays the widget rendered. Added a `stripUnknown` pass that filters that bucket from every user-facing breakdown list. Documented the root cause in `getQuestionEventsRaw`: LLM-fallback solo questions are not persisted to `question_pool`, so their `elo_history.question_id` is NULL and the join returns no taxonomy — this is expected behavior, not a data-quality regression.

**Bug 3 — "Needs work" callout fired on balanced players.** Added a minimum-spread guard (`MIN_ACCURACY_SPREAD_FOR_WEAKEST = 10pp`). When the strongest and weakest buckets differ by less than 10 percentage points, only `strongest` is returned. A user with 60% HISTORY vs. 55% LOGO no longer sees a misleading "Needs work: LOGO" callout.

### Added — Competition-type accuracy breakdown widget

Backend already aggregated `by_competition_type` (club / national_team / youth / continental / international) but the analytics screen never surfaced it. New `CompetitionTypeBreakdownComponent` (`frontend/src/app/features/analytics/widgets/competition-type-breakdown.ts`) mirrors the era / league-tier chart style (horizontal bar, percentage axis) and is wired into `analytics.html` next to the other breakdowns. Users now see accuracy split across competition types alongside difficulty, era, and league tier.

### Tests

Nine new specs in `analytics.service.spec.ts`:
- single-rankable-category → strongest set, weakest null
- strongest/weakest never resolve to the same bucket (the original bug)
- min-spread suppression at <10pp gap
- min-spread surfacing at ≥10pp gap
- `'unknown'` stripped from by_category / by_era / by_competition_type / by_league_tier
- `'unknown'` never ranked strongest even at 100% accuracy (defense-in-depth against future regressions)
- `by_difficulty` preserved (difficulty always has a value; stripUnknown must not accidentally touch it)

Suite: 22/22 suites, 324/324 tests, typecheck clean.

## [0.8.13.1] - 2026-04-20

### Fixed — e2e-game-sim peek query reads the correct JSONB path

The sim's `peekPoolCorrectAnswer` helper was selecting a top-level column `correct_answer` from `question_pool`, but since the Phase 2 schema cleanup (v0.8.11.x), `correct_answer` lives inside the `question` JSONB column. Every peek silently returned null, the "should answer correctly" branch always fell through to the wrong-answer pool, and live sim runs looked like they worked (no errors, sessions completed) but landed at 0% accuracy instead of the configured target.

One-file fix: select the `question` JSONB and read `question.correct_answer` inside the sim. Verified by running `SOLO_SESSIONS=3 SOLO_QUESTIONS=20 LOGO_SESSIONS=2 LOGO_QUESTIONS=20 TARGET_ACCURACY=0.5 node e2e-game-sim.mjs` — 53/100 correct (53%), bang on the 50% target.

No production code touched; this is dev-only tooling. Analytics generated during the broken run on the test account are legitimate play data (the server validated every answer correctly — the sim just fed it bad guesses).

## [0.8.13.0] - 2026-04-20

### Added — Bot matchmaker fills logo duels

Until now, logo duels had no bot support. A user who queued for a logo duel with no other human in queue would wait forever (120s timeout abandoned the game). Only standard duels were bot-filled. This left logo duels functionally unplayable for solo users.

The bot matchmaker (`backend/src/bot/bot-matchmaker.service.ts`) now fills both standard AND logo waiting duels:

- `injectBotsIntoDuelQueues` changed `.eq('game_type', 'standard')` to `.in('game_type', ['standard', 'logo'])`. Same 60s queue-timeout-then-fill behavior applies.
- `matchBotForDuel` now takes a `gameType` param and picks the bot skill tier using `logo_quiz_elo` for logo duels (vs. the player's solo `elo` for standard). Solo and logo ELOs diverge a lot — a player can sit at Challenger on solo but Iron on logo — so matching against the mode-appropriate ELO produces fair opponents per mode.

The bot duel runner (`bot-duel-runner.service.ts`) needed no changes. It reads `row.questions[index].correct_answer`, which the duel service already populates correctly for logo duels (team names drawn via `LogoQuizService.drawLogosForTeamMode`). Logo duel answer validation uses `fuzzyMatch`, which accepts the exact `correct_answer` string the bot submits.

Tests: 22/22 suites, 315/315 — unchanged. A unit test for the filter-surface change would just mock the Supabase query chain and give low signal; real verification happens post-deploy via the e2e sim's forthcoming 10 std + 10 logo duel sweep.

### Fixed

- `logo-quiz-binding.service.spec.ts` had a tuple-access type error (`delSpy.mock.calls[0][0] as string`) flagged by strict tsc. Fixed the cast; runtime tests were unaffected.

## [0.8.12.2] - 2026-04-20

### Security — Bind logo-quiz answer submissions to the user that was served the question

The /ship adversarial review surfaced a critical gap in v0.8.12.0's leak fix: the fix relocated answer-revealing fields from `GET /api/logo-quiz/question` to the `POST /api/logo-quiz/answer` reveal response, but the POST handler accepted any `question_id` the client supplied — it did not verify the authenticated user had ever been served that question. Any authenticated user could read `correct_answer` + `original_image_url` + `team_metadata` for any question_id they obtained, defeating the leak-strip.

Fix (`backend/src/logo-quiz/logo-quiz.service.ts`):

- **Binding check runs before answer validation.** The Redis key `logo:served:{userId}:{questionId}` (written by `getQuestion`, 120s TTL) is now a two-way contract: speed-check AND user-question binding. No key → `BadRequestException`.
- **Runs regardless of `timed_out` flag.** Client-sent `timed_out=true` used to bypass the speed check; now also bypassed for binding. Closes a zero-cost attack that submits `timed_out: true` on harvested ids.
- **Fail-open on Redis outage only.** Distinguish "Redis responsive, key missing" (reject — cheat attempt) from "Redis unreachable, throws" (allow — degrade gracefully). Logs the degradation for ops visibility.
- **Replay protection.** Served-at key is deleted after a successful submission. A second POST with the same question_id falls through to binding check and is rejected.
- **Forensic log.** `event: logo_answer_unbound_question` warn-log carries userId and questionId for anomaly detection.

Regression tests (`logo-quiz-binding.service.spec.ts`, 5 specs): key-missing reject, timed_out=true reject, Redis-outage pass-through, key-present pass, replay-deletes-key.

Backend suite: 22/22 suites, 315/315 tests (+5 binding + 14 specialist-generated in v0.8.12.1 commit).

### Deferred (other adversarial findings)

- Anomaly dedup race (known-limit from v0.8.12.0 review, acceptable admin noise)
- `GET /api/logo-quiz/teams` throttle + auth review (the 500-name catalog is listed in backend as "names are not sensitive"; revisit if image→team scraping becomes a pattern)
- Trust-proxy verification for `UserThrottlerGuard` IP fallback
- Onboarding still ships answer inline (client-side scored; no leaderboard impact)

## [0.8.12.1] - 2026-04-20

### Fixed — /review feedback on v0.8.12.0

Code review surfaced three honest-code issues, all applied:

- **`cheating_flags.mode` CHECK aligned to `elo_history.mode`.** Follow-up migration narrows the constraint from `('solo', 'logo_quiz', 'blitz', 'duel', 'battle_royale')` to `('solo', 'logo_quiz', 'logo_quiz_hardcore')`. The original list included modes that never write to `elo_history` (blitz/duel/BR) and missed one that does (logo_quiz_hardcore). Misalignment would have caused either silent no-ops (flagger reads zero rows) or insert failures if hardcore were ever wired.
- **`AntiCheatMode` type narrowed to match.** Type now truthfully reflects the modes the flagger can operate on. Adding a mode now requires widening elo_history, cheating_flags, and the type in lockstep — order documented in the type comment.
- **Removed unused `ExecutionContext` import** from `UserThrottlerGuard`.

Deferred: dedup race-condition fix (partial unique index) and sim retry-loop max-retry guard — both flagged in review as acceptable known-limits.

## [0.8.12.0] - 2026-04-20

### Security — Anti-cheat answer hardening

Logo-quiz and battle-royale logo modes were shipping the answer in the pre-answer GET response, letting anyone with Proxyman (or a modified client) read `team_name` / `original_image_url` off the wire and cheat the leaderboard. Solo ranked was already safe; onboarding is exempt (no server-side scoring). Fix moves the reveal payload out of the question-fetch response and into the answer-submit response — same UX, no answer pre-disclosure.

Defense-in-depth additions on top of the leak fix:

1. **Global rate limiting** — `@nestjs/throttler` registered globally with `UserThrottlerGuard` (keyed by authenticated user id, not IP — carrier NAT makes IP useless, and cheaters can rotate IPs but not auth tokens). Named throttlers: `default` 120/min, `answer` 60/min, `fetch` 40/min. Applied to solo + logo-quiz + battle-royale answer endpoints and solo+logo question-fetch endpoints.
2. **Inline speed check** in solo and logo-quiz `submitAnswer`. Per-difficulty `MIN_THINK_MS` (solo 800–1500ms by difficulty; logo 400/600ms). Submissions faster than the floor are rejected as `rejected_too_fast` with no ELO change, no question consumption, and the correct_answer is withheld (don't hand the bot the answer). Logo-quiz served-at tracking uses Redis (120s TTL) since logo has no session concept.
3. **Anomaly flagging** — new `cheating_flags` table + `AnomalyFlagService`. Rolling window (last 20 HARD/EXPERT solo answers); if accuracy ≥ 90% and no same-type flag exists in the last 24h, a `sustained_high_accuracy` flag is written with evidence snapshot (difficulty breakdown, timestamps). Async fire-and-forget — gameplay is never blocked.

E2E sim updated: logo-quiz simulator now peeks `question_pool.correct_answer` via service role (same pattern as solo) since `team_name` no longer ships; both simulators handle `rejected_too_fast` with retry-after-pause. Sim `jitterSleep` already exceeds the speed-check floor.

Regression tests: 6 targeted specs on `LogoQuizService.toPublicQuestion` pin the public shape so any future re-add of `team_name` / `original_image_url` / `slug` / `league` / `country` breaks CI. Full suite 296/296.

### Fixed

- `LogoQuizService` was missing its `Logger` — added alongside the anti-cheat warn logs.

### Deferred

- Duel / battle-royale standard speed check (both have server-side `question_started_at`; low priority — PvP limits exploit value)
- Onboarding hardening (client-side scoring, no server persistence)
- Admin review UI for `cheating_flags` (inserts only today; reviewed via SQL)
- Response-time normalization (timing side-channel; low impact)
- Single-session-per-mode enforcement

## [0.8.11.3] - 2026-04-20

### Fixed — Semantic dedup silent-failure chain (3 layers)

Root cause: three silent-failure paths in `PoolSeedService` let 2,775 of 4,366 pool rows (63%) insert with `embedding=NULL`. The `find_near_duplicate_in_pool` RPC filters `embedding IS NOT NULL`, so those rows became permanent dedup blind spots — every future near-duplicate against them slipped through. Combined with bulk seed days (2026-03-28: 1116/1116 null, 2026-04-16: 566/566 null, 2026-04-17: 524/524 null), this accumulated to 32 exact-text clusters spanning 2,240 excess rows, plus uncounted near-duplicates.

Defense-in-depth fix across three layers of `backend/src/questions/pool-seed.service.ts`:

1. **`semanticDedup` now throws on batch `embedTexts` failure** instead of catching and returning candidates unchanged. Force caller retry instead of silently corrupting the pool. Individual items with null per-item embedding are dropped with a warn log.
2. **New `ensureEmbeddingsAndDedup` guard in `persistQuestionsToPool`** acts as last-chance coverage: any row that bypassed `semanticDedup` (e.g. `takeClosestByRawScore` fallbacks) gets embedded + dedup-checked inline. Rows without embeddings are dropped rather than inserted.
3. **Row builder asserts `_embedding` is non-null** before the insert. Null-embedding inserts are now structurally impossible.

Also:
- **`getExistingQuestionKeys` was capped at 200 most-recent rows per category** — exact-text dedup was blind to anything older. Paginates up to 5000 now, with a warn log if the cap is hit (prevents silent regression of the same bug class).
- **Counter honesty in seed loops**: `persistQuestionsToPool` now returns the actually-inserted `GeneratedQuestion[]` (was `void`). All three seed paths (`seedPool`, `seedSlot`, `fillCategoryUntilSatisfied`) + `fillSlot` count the returned length instead of pre-guard `accepted.length`. Operators used to see "added: 10" when only 6 landed; now the log reads `inserted X/Y (Z dropped by insert guard)` with matching DB state.
- **`insertQuestions` method removed** — it was a one-line pass-through to `persistQuestionsToPool`. All three callers updated.

### Added — ops scripts (dry-run by default, `--apply` to mutate)

- **`backend/scripts/backfill-pool-embeddings.ts`** (`npm run pool:backfill-embeddings`) — restores embeddings on the 577 historical null-embedding rows in text categories (LOGO_QUIZ excluded — different pipeline, no dedup dependency). `--category X`, `--limit N`, `--batch-size N` flags. Idempotent.
- **`backend/scripts/dedupe-pool-exact-text.ts`** (`npm run pool:dedupe-exact`) — deletes exact-text duplicate rows (identical `category + normalized question_text + normalized correct_answer`), keeping the oldest per cluster. LOGO_QUIZ excluded (variant images share text legitimately).
- **`backend/scripts/dedupe-pool-near-duplicate.ts`** (`npm run pool:dedupe-near`) — 3-layer near-duplicate cleanup targeting the Steaua-style case (same concept, different wording, slipped past exact-text dedup). Layer 1: pgvector cosine distance under threshold (default 0.12 = similarity > ~0.88, same as `find_near_duplicate_in_pool` RPC). Layer 2: NULL-safe taxonomy compatibility — rules out pairs where `subject_id`, `competition_id`, `event_year`, `concept_id`, or `answer_type` are both populated on either side and differ. This kills structural false positives like "Galatasaray in Istanbul" vs "Fenerbahçe in Istanbul" (different `subject_id`) or "Dortmund 2013 UCL" vs "Bayern 2012 DFB-Pokal" (different year + subject). Layer 3: Gemini YES/NO verdict on remaining pairs catches the subtler cases where taxonomy agrees but stats differ (e.g. Messi 80g all-comps vs Messi 45g La Liga, same subject + year). `--skip-llm`, `--threshold N`, `--category X`, `--no-same-answer` flags.
- **`backend/scripts/utils/script-args.ts`** — shared `readArgs()` helper used by all three scripts (flag/value/number parsing).

### Tests

- **`backend/src/questions/pool-seed.service.spec.ts`** (new, 13 tests) — covers `semanticDedup` (empty, null per-item, near-dup, throw propagation, _embedding attachment), `ensureEmbeddingsAndDedup` (all-present short-circuit, mixed embed, embedding failure drop, near-dup drop), `persistQuestionsToPool` empty input, and `getExistingQuestionKeys` pagination (single page, multi-page, partial-on-error). All 13 pass; full suite stays green at 290/290.

### Verified live

Before merge: ran `npm run pool:backfill-embeddings --apply` (577/577 rows embedded, 0 failures), `pool:dedupe-exact --apply` (43 rows deleted), `pool:dedupe-near --apply` (94 candidates → 89 LLM-confirmed deletes — zero false positives on the 4 HIGHER_OR_LOWER stat-differs cases that taxonomy couldn't catch). Then `npm run pool:seed 1` across all text categories — 21 new rows inserted, 21/21 with embeddings, 4 near-dupes correctly caught by the new insert guards. The original Steaua/Barcelona 1986 cluster reduced from 6 rows to 3 (remaining 3 differ in qualifier ("Italian club") or answer spelling ("FC Barcelona" vs "Barcelona") — intentionally kept).

## [0.8.11.2] - 2026-04-20

### Fixed — Logo Quiz answer submit returning 404 after Phase 2D

Two Phase 2D regressions in `backend/src/logo-quiz/logo-quiz.service.ts` that together broke `POST /api/logo-quiz/answer`.

- **`submitAnswer` lookup used `question->>'id'` filter** (`:133`). Phase 2D stripped the `id` key from the jsonb payload, so every lookup matched zero rows → `NotFoundException` → 404 at the controller. Fixed to query by top-level `id` column directly (now the canonical id post-Phase 2C).
- **`mapQuestion` read `q.id` and `q.image_url` from the stripped jsonb body**. The mapper returned `id: undefined, image_url: ''` to the client. Frontend then submitted undefined back → same 404. Rewrote mapQuestion to accept the full row, sourcing `id` and `image_url` from the top-level columns; jsonb still carries `correct_answer`, `meta`, `meta.hard_image_url`, `meta.easy_image_url`, `meta.original_image_url` which were preserved.

### Root cause analysis
Phase 2D's bulk strip moved 7 keys out of jsonb without migrating the handful of consumers that still probed those paths. The `question-draw.service.ts` loaders were updated correctly in the same commit. Logo-quiz was a missed path — caught by your first smoke test of the prod flow. Takeaway for next time: `git grep "question->>"` and `grep "\.question\."` as a post-strip checklist before claiming the migration complete.

### Verified
- `POST /api/logo-quiz/answer` returns `401` (auth required) instead of `404` (missing route/NotFoundException)
- TS type check clean (no new errors)

## [0.8.11.1] - 2026-04-20

### Fixed — review-driven cleanups on top of Phase 2

Three findings from the /review adversarial pass on v0.8.11.0.

- **`resolvePoints` passed undefined category** (`backend/src/questions/question-draw.service.ts:226, 319`). The Phase 2A loader destructured `category: _jsonbCategory` out of the jsonb payload and then passed the resulting `q` object (with `category` undefined) through `resolvePoints(q, difficulty)` → `resolveQuestionPoints(q.category, difficulty)`. Only worked today because the one `CATEGORY_POINT_OVERRIDES` entry (`TOP_5 = 3`) coincidentally equals `DIFFICULTY_POINTS['HARD']`. Any new override differing from the base value would silently return wrong points. Fix: pass `row.category` directly to `resolveQuestionPoints` — the authoritative top-level column.

- **`pool-integrity-verifier.service.ts` wrote `source_url` into stripped jsonb** (`:139, 143`). After Phase 2D promoted `source_url` to a top-level column and the enforce trigger strips it from jsonb, writing `source_url: vr.sourceUrl` into the jsonb payload was silently dropped by the trigger AND left the top-level column stale. Rewired the update to write `source_url` to the top-level column; jsonb payload now carries only behavior-specific fields (correct_answer, question_text, explanation, meta).

- **Trigger stripped 5 keys, 7 needed** (`supabase/migrations/20260615000009_trigger_strip_all_duplicates.sql`). `enforce_question_jsonb_shape` covered id/category/difficulty/points/difficulty_factors but not source_url/image_url. The verifier fix above removes the immediate exposure, but extending the trigger closes the window permanently against future writers. Now strips all 7.

### Changed — answer_type removed from RPC returns

- **`supabase/migrations/20260615000010_draw_rpcs_drop_unused_answer_type.sql`** — Phase 2D added `answer_type` to the RPC return shapes intending to let the loader reconstruct `difficulty_factors.answer_type`. The reconstruction was backed out due to `DifficultyFactors` type constraints (all fields non-optional), so `answer_type` ended up as dead payload acknowledged with `void row.answer_type` in the loader. peekAnswer already has a direct DB fallback for the same field. Dropped `answer_type` from all 4 RPC returns; restored 7-column shapes. `DrawBoardRow` / `DrawQuestionsRow` types updated to match.

### Added — scheduled drop for Phase 2C snapshot

- **`supabase/migrations/20260615000011_drop_phase2c_snapshot_after_retention.sql`** — self-gated migration that drops `_phase2c_id_remapping` once the 30-day retention window closes on 2026-05-20. Safe to deploy now: it's a no-op until the date passes, then automatically cleans up on the first post-retention `db push`. Replaces the previous CHANGELOG-note-only reminder with an actual scheduled action.

## [0.8.11.0] - 2026-04-20

### Added — Full Phase 2 jsonb cleanup
The follow-up to the phased cleanup that started in v0.8.9.0. All four sub-phases shipped.

### Phase 2A — Stop writing jsonb duplicates (code-only)
- `pool-seed.service.ts:persistQuestionsToPool` now destructures `id`, `category`, `difficulty`, `points`, `difficulty_factors`, `raw_score`, `allowedDifficulties`, `analytics_tags` OUT of the jsonb payload before insert. These all duplicated top-level columns or derivable values. New rows persist a clean jsonb body — roughly 40% smaller than before.
- `question-draw.service.ts` loaders (`drawBoard`, `drawSlot`) now defensively destructure the same keys from `row.question` on hydration and re-populate them from the authoritative top-level columns. Legacy rows with stale jsonb copies flow through correctly; new rows that lack the keys in jsonb also flow through correctly.
- `DrawBoardRow` / `DrawQuestionsRow` types extended with `id: string` (already present on the RPC return, now typed).

### Phase 2B — Migrate direct SQL jsonb projections
- `logo-quiz.service.ts:drawLogosForTeamMode` — Supabase `.select()` projection switched from `image_url:question->image_url, difficulty:question->difficulty` to bare `image_url, difficulty` (top-level columns). Saves a jsonb traversal per row.
- `game.service.ts:peekAnswer` — now reads `answer_type` from the top-level column via a maybeSingle DB lookup, with a defensive fallback to the legacy in-memory `difficulty_factors.answer_type` for any session that still carries it.

### Phase 2C — Unify LOGO_QUIZ id semantics (data migration, HIGH RISK)
Root cause: LOGO_QUIZ seed scripts (`backend/scripts/seed-logo-questions.ts` and four siblings) set `question: { id: uuid(), ... }` without a top-level `id`, so Postgres auto-generated a second, different uuid. This caused 2206 rows where `question_pool.id != (question->>'id')::uuid`. Every app-facing path (draw exclude_ids, `user_question_history`, the frontend's seen-list cache) used the jsonb id; the pool row id was internal-only. A real dual-id model hiding in plain sight.

Migration 20260615000006 does it atomically:
1. **Snapshot** — `_phase2c_id_remapping` table captures the 2206 `(pool_id, old_jsonb_id)` pairs. Retained 30 days for rollback.
2. **user_question_history re-keyed** — 36 rows (all LOGO_QUIZ) updated from the old jsonb id to the pool row id.
3. **Draw RPCs rewritten** — `draw_board`, `draw_questions`, and both `draw_logo_questions_by_elo` overloads switched from `qp.question->>'id' = ANY(p_exclude_ids)` to `qp.id::text = ANY(p_exclude_ids)`, and their `user_question_history` INSERTs now write the pool id directly. News exclusion now also uses `nq.id`.
4. **return_questions_to_pool simplified** — dual-id defensive check removed; pool id is the only currency now.
5. **Permanent guardrail** — `enforce_question_jsonb_shape()` trigger on INSERT/UPDATE OF question strips any future jsonb-level `id`, `category`, `difficulty`, `points`, or `difficulty_factors`. Legacy seed scripts that still try to write jsonb.id silently have it removed before the row lands. No future divergence possible.

Verified: 36 uqh rows migrated, 0 left pointing at old jsonb ids, trigger installed.

**Known one-time user glitch**: Users with an in-flight session whose `session.drawnQuestionIds` array cached the old jsonb ids will no longer match — those ids no longer exist post-migration. Next draw may re-serve a logo they saw in the current session. Sessions are short-lived so the window is narrow; new sessions are immune.

### Phase 2D — Strip jsonb duplicates + extend RPC returns
Two coordinated migrations:

- **20260615000007** — `UPDATE question_pool SET question = question - 'id' - 'category' - 'difficulty' - 'points' - 'source_url' - 'image_url' - 'difficulty_factors'`. Strips every legacy duplicate. Verified zero rows retain any of the 7 keys; behavior-specific keys (`question_text`, `correct_answer`, `wrong_choices`, `fifty_fifty_hint`, `fifty_fifty_applicable`, `explanation`, `meta`) preserved on 100% of rows.

- **20260615000008** — RPC returns extended to include `image_url`, `source_url`, `answer_type` as top-level columns alongside the jsonb body. Required because `online-game.service.ts:545`, `duel.service.ts:787-788`, and `onboarding.service.ts:117-118` read `question.image_url` on in-memory hydrated questions — the loader now pulls these from the row columns and surfaces them on the hydrated `GeneratedQuestion` so those call sites keep working unchanged. The loader destructures the jsonb image_url/source_url keys (historical LEGACY path for any row the strip missed) and the top-level ones always win.

### Final state

```
question_pool jsonb sample (HISTORY):
  keys: question_text, correct_answer, fifty_fifty_hint,
        fifty_fifty_applicable, explanation

question_pool jsonb sample (LOGO_QUIZ):
  keys: question_text, correct_answer, fifty_fifty_hint,
        fifty_fifty_applicable, explanation, meta
```

Every `question_pool` row has the same clean shape. Every caller reads from top-level columns (canonical source) with legacy jsonb fallbacks removed. Every draw RPC now trafficks in pool ids exclusively. The BEFORE INSERT/UPDATE trigger prevents drift from legacy scripts.

### Architecture notes
- The 4-phase execution (A → B → C → D) let each step be verified before the next. 2C was the cliff — HIGH RISK, user-visible glitch window — and it was de-risked with the snapshot table + trigger so rollback is possible without data loss.
- The trigger is slightly redundant given the updated seed + LOGO scripts, but it's insurance against future contributors (or AI agents) writing shortcut inserts. Zero maintenance cost; permanent.
- Five migrations (006-008) and one new trigger. Schema now strictly normalized.

### Deferred / follow-up
- LOGO_QUIZ seed scripts (`seed-logo-questions.ts` and 4 others) still write `question: { id, category, difficulty, points, ... }` — the trigger silently strips these, so functionally fine, but the scripts have dead code in them. Low-priority script cleanup.
- Rollback snapshot `_phase2c_id_remapping` can be dropped after 2026-05-20.

## [0.8.10.2] - 2026-04-20

### Fixed
- **`record_answer_outcome` RPC — skip `total_response_ms` accumulation on timeouts** (`supabase/migrations/20260615000005_record_answer_outcome_skip_response_ms_on_timeout.sql`). The column's stated semantics are "divide by (times_correct + times_wrong) for average" — the denominator excludes `times_timed_out`, so the numerator had to as well. Previously it didn't. Concrete failure: `solo.service.ts:201-206` passes `Math.round(elapsed * 1000)` as `response_ms` even on `answer === 'TIMEOUT'`. A session suspended for a week that returns a TIMEOUT would have added 604,800,000 ms to the running sum with no matching increment to the denominator, corrupting the "avg response time" for that question indefinitely. Fix gates the response-ms accumulation on `NOT p_timed_out` inside the RPC — callers don't need changes. Caught by /review adversarial pass before merge.

## [0.8.10.1] - 2026-04-20

### Changed
- **Phase 2 (partial) — stripped legacy `question._embedding` from `question_pool` jsonb** (`supabase/migrations/20260615000004_strip_legacy_embedding_from_jsonb.sql`). 507 rows carried a stale duplicate of the top-level pgvector column; `pool-seed.service.ts:726` already excludes `_embedding` from new writes. Verified every affected row had `embedding` (top-level) populated before the strip. No code changes; no data loss.

### Deferred to future PRs
The audit flagged 9 other jsonb keys that duplicate top-level columns (`category`, `difficulty`, `id`, `points`, `source_url`, `image_url`, plus `category`/`event_year`/`answer_type`/`competition`/`specificity_score`/`combinational_thinking_score`/`fame_score` inside `difficulty_factors`). Stripping them requires a coordinated refactor across 10 reader files (`solo.service`, `game.service`, `online-game.service`, `news.service`, `answer.validator`, `question.validator`, `question-integrity.service`, `questions.service`, `bot-online-game-runner`, `bot-duel-runner`) plus the generator write path — far too large for a single commit. `_embedding` was the only verifiably-dead key in the current codebase shape and ships alone.

## [0.8.10.0] - 2026-04-20

### Added
- **Monotonic stats now actually tracked.** Phases 3 + 4 of the question_pool schema cleanup wire up every write path that was left dangling by v0.8.9.0.

### Phase 3 — counter bumps in draw RPCs (`supabase/migrations/20260615000002_draw_rpcs_bump_stats_counters.sql`)
Five functions updated to bump `times_shown = times_shown + 1, last_shown_at = now()` alongside their existing `used = true, used_at = now()` writes:
- `draw_board` — board-game draw (bulk UPDATE after sequential slot iteration)
- `draw_questions` — solo + logo-by-category draw (CTE `UPDATE … FROM drawn`)
- `draw_logo_questions_by_elo` (4-arg and 5-arg overloads) — logo-quiz ELO-matched draw. Also picked up `used_at = now()` which was missing in the original definition.
- `mark_blitz_questions_seen` — blitz/BR path. This RPC never flipped `used` (blitz uses `blitz_user_seen_questions` for per-user dedup), so this migration is the first place blitz draws get reflected in pool-wide stats. Only newly-inserted seen rows trigger a bump (`RETURNING question_id` from the INSERT), preventing double-counts on network retries.

### Phase 4 — `record_answer_outcome` RPC + 7 answer-submit wirings (`supabase/migrations/20260615000003_record_answer_outcome_rpc.sql`)
- **New RPC `record_answer_outcome(p_question_id uuid, p_correct boolean, p_timed_out boolean, p_response_ms integer)`** — bumps `times_correct` / `times_timed_out` / `times_wrong` / `total_response_ms`. Accepts EITHER the `question_pool` row id OR the inner `question.id` jsonb field (2206 LOGO_QUIZ rows have divergent ids, and some callers only have one form on hand). Failure is silent — the callers wrap in `.catch()` so gameplay is unaffected by a stats-write hiccup.
- **New helper `SupabaseService.recordAnswerOutcome(id, correct, timedOut, responseMs)`** — centralizes the call, normalises null/undefined ids, logs failures at warn level.
- **Wired into all 7 answer-submit paths:**
  - `game.service.ts` — 2-player phase game (timed_out=false, response_ms=null)
  - `solo.service.ts` — solo (passes real `elapsed * 1000` as response_ms, real `timedOut` flag)
  - `blitz.service.ts` — blitz (session-level timer, so per-answer timed_out=false)
  - `duel.service.ts` — duel (race semantics, both players' answers get recorded)
  - `online-game.service.ts` — online 2-player
  - `battle-royale.service.ts` — BR (passes real `question_started_at → now` elapsed as response_ms for standard and team_logo modes)
  - `logo-quiz.service.ts` — logo-quiz solo (hardcore and standard, passes real `timedOut` flag)

### Why a separate outcome RPC (rather than folding into existing `commit_*_answer` RPCs)
Only Solo and Logo-Quiz use those commit-RPCs for ELO/history. Game, blitz, duel, online-game, battle-royale do NOT — they just update Redis session state + insert into `match_history`. A single per-answer counter RPC gives every mode a consistent call site and keeps ELO logic decoupled from stats logic.

### Edge cases handled
- Unknown or null question id → RPC silently no-ops (WHERE fails).
- Negative `response_ms` → clamped to 0 via `GREATEST(COALESCE(…, 0), 0)`.
- LOGO_QUIZ id divergence → RPC matches `question_pool.id` OR `(question->>'id')::uuid`.
- Blitz `mark_blitz_questions_seen` race on retries → bump only on newly-inserted rows via `RETURNING`.

### Still ahead (Phase 2, not in this PR)
- Migrate the 10 reader files off jsonb probes (`question.category`, `difficulty_factors.*`) onto top-level columns, then strip the jsonb duplicates. Readers: `solo.service`, `game.service`, `online-game.service`, `news.service`, `answer.validator`, `question.validator`, `question-integrity.service`, `questions.service`, `bot-online-game-runner`, `bot-duel-runner`. Separate commit.

## [0.8.9.0] - 2026-04-20

### Added
- **10 new top-level columns on `question_pool`** (`supabase/migrations/20260615000001_question_pool_stats_and_promote_columns.sql`):
  - **Play-stats counters** — `times_shown`, `times_correct`, `times_timed_out`, `times_wrong`, `total_response_ms`, `last_shown_at`. Unlike the existing `used` boolean (which every `draw_*` RPC recycles back to `false` when a category/difficulty slot drains of available questions), these are **monotonic** — only increment, never reset. Enables per-question telemetry, staleness detection across pool-recycling cycles, automatic difficulty recalibration from actual play data, and recency-sensitive draw heuristics.
  - **Promoted columns** — `specificity_score`, `combo_score` (from `question.difficulty_factors`), `source_url`, `image_url` (from the top-level `question` jsonb). These were already produced by the generators but trapped inside jsonb, unqueryable without per-row `->>` probes. Now indexable, filterable, and type-checked.
- **Partial index `idx_question_pool_last_shown_at`** on `(last_shown_at) WHERE last_shown_at IS NOT NULL` — prepares for "oldest-drawn first" draw heuristics. Skips never-drawn rows since they're already favored by the `used = false` cursor.
- **COMMENT metadata on every new column** — each column documents its semantics, which ones are immediately populated (promoted columns, `last_shown_at` from `used_at`), and which need follow-up PRs to be written during gameplay (correctness counters, response times).

### Backfill
- `times_shown = CASE WHEN used THEN 1 ELSE 0 END` — conservative prior. True value is almost certainly higher for many questions (pool recycling flips `used` back to `false` periodically, losing the original draw count) but the history isn't recoverable. Future draws increment from this floor.
- `last_shown_at = used_at` — direct copy. Note `used_at` gets nulled on recycle; `last_shown_at` won't once the counter-bump is wired into draw RPCs.
- `specificity_score`, `combo_score` — pulled from `question->'difficulty_factors'->>'...'` where present. `NULLIF(..., '')` guards against empty strings that would otherwise blow up the `::smallint` cast.
- `source_url`, `image_url` — pulled from `question->>'...'` where present. 2028/4366 rows have `source_url`, 4364/4366 have `image_url`.

### Motivation
Schema audit on 2026-04-20 (triggered by "0% used on GOSSIP" investigation — unrelated root cause, but surfaced the broader schema drift) found:
- `difficulty_factors.fame_score` vs top-level `popularity_score` — Pearson correlation 0.546, mean abs diff 66, zero exact matches across 2115 rows. They measure related-but-different things: `fame_score` is LLM self-reported at generation time, `popularity_score` comes from the canonical entity index. Keep `popularity_score` as authoritative; `fame_score` joins the jsonb-duplicate strip list for the follow-up PR.
- `question.id`, `question.category`, `question.difficulty`, `question.points`, `question._embedding`, and six keys under `difficulty_factors` (`category`, `event_year`, `answer_type`, `competition`, `specificity_score`, `combinational_thinking_score`) are dead-weight duplicates of existing top-level columns. Also caught a lurking type inconsistency: `difficulty_factors.event_year` is stored as both `"2023"` (string) and `2023` (int) across rows, while the top-level `event_year SMALLINT` column is consistent.
- The `question` jsonb payload is being used as a shock absorber for schema evolution (promote fields to columns when filter needs arise, but never go back and strip jsonb copies). Normal and cheap, but drift accumulates. This PR starts the cleanup.

### Known follow-up (not in this PR — deliberate scope limit)
- **Phase 2 — jsonb strip**: 10 reader files (`solo.service`, `game.service`, `online-game.service`, `news.service`, `answer.validator`, `question.validator`, `question-integrity.service`, `questions.service`, `bot-online-game-runner`, `bot-duel-runner`) still probe jsonb paths like `question.category` / `difficulty_factors.*`. They must migrate to the top-level columns before the jsonb strip can run. Separate PR.
- **Phase 3 — counter wiring in draw RPCs**: `times_shown++` and `last_shown_at = now()` need to fire in every `draw_*` RPC alongside the existing `used = true, used_at = now()` writes. Migrations to update: `20260414000000_draw_board_user_history`, `20260429000000_add_question_elo_and_draw_rpc`, `20260407050000_free_logo_pool_rpc`, `20260314000001_draw_blitz_mark_used`.
- **Phase 4 — `record_answer_outcome` RPC + wiring**: new SQL function `record_answer_outcome(question_id, correct, timed_out, response_ms)` + integration in the 5 answer-submit paths (`game.service`, `online-game.service`, `solo.service`, `blitz.service`, `battle-royale.service`). Populates `times_correct`, `times_timed_out`, `times_wrong`, `total_response_ms`.

### Architecture
- **Counters coexist with `used`, don't replace it.** The `used` column is a *recycling eligibility cursor* in this codebase (see the `SET used = false, used_at = NULL` blocks in every draw RPC — they reset `used` when a slot drains, so the pool is reusable). Replacing it with `times_shown > 0` would require either decrementing `times_shown` on recycle (destroys the stat) or adding a separate eligibility flag (which is what `used` already is). So this PR keeps `used` as the cursor bit and adds monotonic counters on the side.
- **Additive-only for zero-risk deploy.** All existing code paths keep reading the jsonb duplicates — nothing changes for readers. The new columns sit unused until Phase 3/4 wire them up. If we need to roll back, drop the columns and nothing downstream cares.

## [0.8.8.0] - 2026-04-20

### Added
- **Concept-driven seed steering** — new `backend/src/questions/steering/` module replaces the old "25 random questions to avoid" hint with a coverage-driven concept + entity steering layer. Before each `generateBatch`, `SteeringService.planBatch(category, difficulty)` aggregates `concept_id → count` from `question_pool` scoped to the category, picks ONE concept via `selectConcept` (weighted toward singleton coverage=1 and scarce 2–3 tiers, bans overused >10, per-difficulty weights push harder at EXPERT), fetches 1–2 sample questions of that concept as a concrete reference, and runs `selectScarcityTargets` against canonical entities filtered by the category's relevant types (e.g. `PLAYER_ID = players only`) to offer 8 underused entities as a soft focus hint. Motivation: pool analysis on 2026-04-20 showed 50–97% of concept_ids per category are singletons while the top 5 concepts dominate with 49–72 questions each — textbook LLM default-mode behavior that blind generation can't escape. Leans on the existing `QuestionIntegrityService` web-search verification to correct hallucinated answers in-flight rather than avoid them, so steering can push harder at obscure concepts without tanking yield.
- **`GeneratorBatchOptions.concept` and `.entityTargets`** — new optional fields threaded through all 7 batch generators (HISTORY, PLAYER_ID, HIGHER_OR_LOWER, GUESS_SCORE, TOP_5, GEOGRAPHY, GOSSIP). Injected into the user prompt as **primary** concept steer (CONCEPT FOCUS block — commits the whole batch to one concept shape) and **secondary** entity diversification hint.
- **`CATEGORY_ENTITY_TYPES` map** — per-category list of canonical entity types appropriate for steering. Prevents off-topic steering (no entity hints of `player` type when the concept is a stadium-location question).
- **33 unit tests** across 5 spec files — 15 for the pure selectors (tier bucketing, per-difficulty weight distributions, bucket-empty fallbacks, `recentlyTargeted` oscillation prevention, TOP_5 all-singleton case) plus 18 service-layer tests with a mocked `SupabaseService` covering: coverage aggregation correctness, fail-open behavior on Supabase errors, canonical-file-missing fallback, `recentConcepts` rolling-window invariants (10-entry cap, no oscillation), and a defense-in-depth test that injects an adversarial `display_name` with embedded markdown headers to verify `sanitiseForPrompt` strips them end-to-end.
- **Fixed a latent bug in `sanitiseForPrompt`** (`backend/src/questions/classifiers/canonical-entities.ts`) exposed by the defense-in-depth test: the order of operations was `collapse-newlines` → `strip-line-start-headers`, which meant a newline-embedded `## injection` payload got collapsed into the single-line form `"name ## injection"` BEFORE the `/^#+/gm` regex could strip it. Swapped the order so header-stripping runs first while `\n` boundaries still exist. Pre-existing and unused in practice (the current canonical file has no adversarial content), but would have bitten the moment someone seeded a malicious entry.

### Changed
- `PoolSeedService.seedCategoryPasses`, `seedSlotPasses`, and `fillCategoryUntilSatisfied` call `steeringService.planBatch(...)` INSIDE their retry loops. Fresh plan per retry → when duplicates cause retry, a different concept is picked via the 10-entry `recentlyTargeted` rolling window.
- `GENERATION_VERSION` bumped `3.0.2` → `3.1.0` — concept-steered rows are a distinct generation vintage for analytics/rollback.

### Architecture
- **Three-layer generation steering**: (L1) Concept commits the batch shape, primary/coercive. (L2) Entity scarcity hints underused subjects, secondary/soft. (L3) Pre-existing `QuestionIntegrityService` fixes hallucinated answers via `correctedAnswer` path — corrections > rejections.
- **Pure selector functions + NestJS orchestrator**: `selectConcept` / `selectScarcityTargets` are pure with RNG hooks for deterministic testing.
- **Client-side aggregation for coverage queries** — pool is <10k rows/category, cheaper than adding an RPC + migration. Trivial to swap to RPC if perf ever matters.
- **Fails open** — canonical entities missing, Supabase errors, or null coverage all degrade to "no steering" and generators fall back to the old prompt shape.

### Known follow-up
- **49% of question_pool rows have `concept_id = NULL`** (2,225 of 4,366 on 2026-04-20) — classifier missed half the pool. Steering works off the 51% with populated concepts (still thousands of signal rows) but a backfill script would bring coverage to 100%. Not blocking — ships separately.

## [0.8.7.0] - 2026-04-20

### Added
- **New `<app-answer-flash>` shared component** at `frontend/src/app/shared/answer-flash/` — real-time a11y + motion shell used by Blitz, Duel, and Battle Royale to surface in-flow correct/wrong banners. Complements `<app-question-reveal>` (the post-answer panel for Solo/Logo Quiz). Inputs: `correct: boolean`, `announcement: string`, `dismissible?: boolean`. Output: `dismiss`. Consumers provide their own visual content (emoji, colored backgrounds, text deltas) via `<ng-content>` — the component is intentionally NOT opinionated about visuals. What it DOES provide: `role="status" aria-live="assertive" aria-atomic="true"` on the wrapper, a visually-hidden `.sr-only` announcement span that reads the `announcement` input verbatim, consistent 200ms fade-in + scale entrance animation (respects `prefers-reduced-motion`), and optional tap-to-dismiss for overlay-style flashes. 4/4 specs pass in `answer-flash.spec.ts`.

### Changed
- **Adopted `<app-answer-flash>` across Blitz, Duel (opponent + my flash), and Battle Royale (×2 instances: logo + trivia modes)** — replaces 5 ad-hoc `<div role="status" aria-live="assertive">...</div>` wrappers with a single shared component. The previous pattern was 5 different copy-pasted implementations, which is exactly how PR #81 shipped a11y for one mode and PR #85 had to retrofit the other 5 separately. Centralizing into a shared shell prevents the next class of a11y drift: when we add a new mode with flash UI, it gets live-region + sr-only parity by default rather than "forgot again".
- **Consistent entrance motion across all real-time flashes.** Previously each mode had its own ad-hoc animation (some had `animate-pulse`, others had nothing, Blitz's overlay had no entrance animation at all). The shared component adds a subtle 200ms fade + scale from 0.96 → 1.0 on mount, giving every mode the same arrival feel. Consumers can still layer their own animations on top (Duel's opponent-flash keeps `animate-pulse`).

### Architecture
- The shared shell is a **slot component** — it contributes a11y + motion, consumers keep visual ownership. This avoids the design-prescription trap where one component tries to standardize both behavior AND appearance across modes that legitimately look different (Blitz uses a full-screen overlay with bg-win/95 overlay, Duel uses an inline colored panel, Battle Royale uses `.br-play__answer-flash` BEM styling). By shelling out only the behavior layer, each mode keeps its visual identity while sharing the invisible stuff.

### Depends on
- PR #85 (`fix/a11y-live-regions-all-modes`) for the global `.sr-only` utility. Merge #85 first so the shell's visually-hidden span has its clip-path CSS available.

## [0.8.6.4] - 2026-04-20
## [0.8.6.7] - 2026-04-20

### Changed
- **Mayhem result screen collapsed from 5 stacked boxes to 3 visual zones.** After each answer, `/mayhem` previously rendered: (1) a big result-badge box with emoji ✅/❌ + CORRECT/WRONG headline + answer reveal + explanation, (2) the 4-option grid with inline ✓ CORRECT / ✗ your pick tags, (3) a full bg-card score tile showing "Score X / Y", (4) the Next/See-Results button row, plus the progress bar on top. The badge box was a **triple-signal duplicate**: the emoji + text repeated the same correct/wrong state that the option-grid tags already conveyed, and the explanation was buried inside a filled card rather than sitting in its own quiet space. This PR removes the badge box entirely — the option grid IS the reveal signal now (with ✓ CORRECT / ✗ your pick tags carrying the state). The explanation moves to a quiet left-border quote below the options (no box, `border-l-2 border-border`, matches the pattern from PR #81's `<app-question-reveal>`). The score card collapses to a compact inline row (label on left, chip on right) instead of a full card tile. Next/See-Results buttons unchanged.
- Depends on PR #85 (a11y) for the global `.sr-only` utility. The existing `role="status" aria-live="polite"` announcement from PR #85 moved from the removed badge to the new outer wrapper that contains the options + explanation + score, so screen-reader parity is preserved.

### User impact
Mayhem's after-answer screen now takes ~30% less vertical space. Sighted users see one clear correct/wrong signal (the option tags) instead of three. Screen-reader users still hear the full announcement on reveal.

## [0.8.6.6] - 2026-04-20

### Changed
- **Screen reader users now hear every result across Blitz, Duel, Battle Royale, Mayhem, and Daily.** PR #81 added `role="status" aria-live="polite"` only to the shared `app-question-reveal` component, which serves `/solo` + `/logo-quiz`. The other five modes each render their OWN result UI (flash overlays, colored badges, inline icons) without live regions — so VoiceOver and TalkBack users heard silence on every reveal across 5 of the 7 game modes. This PR backports the announcement pattern to all five: visually-hidden `<span class="sr-only">…</span>` with explicit "Correct." / "Wrong. The correct answer is X." text, wrapped in `role="status" aria-live="polite"` (or `assertive` for time-critical flash overlays in Blitz, Duel, Battle Royale where the user might dismiss before polite announces). Visual elements (emoji, colored badges, score deltas) are now `aria-hidden="true"` so screen readers don't double-announce or read the decorative glyphs.
- **New global `.sr-only` utility** at `frontend/src/styles/base/_a11y.css` — standard clip-path pattern, registered in the 7-1 styles index so every component can use it without redefining. Replaces the inline `.qr__sr-only` scoped to question-reveal (kept for now since it's in a separately-scoped component stylesheet, harmless duplication).

### User impact
Players with visual impairments using VoiceOver (iOS) or TalkBack (Android) now get audible feedback when they answer a question in any mode, not just Solo Ranked. Previously: silence after every answer except in Solo/Logo Quiz. Now: full parity across the 7 game modes.

## [0.8.6.5] - 2026-04-20

### Fixed
- **"AS Roma" now matches stored answer "Roma" in Solo Ranked (and every text-answer mode).** User typed "as roma" in a PSV Eindhoven question where the stored answer was "Roma" and it was marked wrong. Same class of bug affected "fc bayern" → "Bayern", "real madrid cf" → "Real Madrid", "arsenal fc" → "Arsenal", and any football team where the user types the fuller official name than what the LLM stored. Root cause in `backend/src/questions/validators/answer.validator.ts:validateFuzzy`: the existing fuzzy match handled submitted-is-a-PREFIX-of-correct ("inter" for "Inter Milan") and submitted-is-the-last-word-of-correct ("milan" for "Inter Milan"), but not the reverse: submitted wraps qualifier words around correct. For single-word correct answers like "Roma" the `parts.length > 1` branch never fired, so the submitted-contains-correct case fell through entirely. The LLM judge at `fuzzyScore=0.57` could have saved it but the 2-second timeout was too tight and the LLM frequently returned "no" when asked to literally-match "as roma" against "Roma". Fix adds a reverse-prefix rule: if the normalized correct answer appears as a whole-word substring of the submitted (guarded by short qualifier constraint — extra words must average ≤4 chars, ≤2 extra words total), accept. Also widened `JUDGE_TIMEOUT_MS` from 2000 to 3500 so the LLM backstop is less flaky on slower network paths.
- **Regression-tested** with 9 new cases in `answer.validator.spec.ts` covering AS Roma, FC Bayern, FC Bayern Munich, Real Madrid CF, AC Milan, Arsenal FC, plus guards against "CF" alone matching Real Madrid and sentence-length submissions matching on their last word. 82/82 specs pass.
## [0.8.6.4] - 2026-04-19

### Changed
- **Collapsed `entity_slugs` + `tags` into a single `tags` field on `question_pool`.** v0.8.6.2 introduced a generated `entity_slugs TEXT[]` column alongside the existing LLM-written `tags TEXT[]` to give entity-scoped modes a single-field filter. User feedback: the two fields were confusing, and empirical verification confirmed `tags ⊆ entity_slugs` holds on 100% of rows (0 violations across 1,950 tagged rows) — the separate `tags` column was query-redundant. Migration `20260615000000_collapse_entity_slugs_into_tags.sql` backfills `tags` to equal the current `entity_slugs` union, drops the generated column, and reindexes. Classifier writes (`pool-seed.service.ts:731`, `backfill-pool-taxonomy.ts:260`) now compute the full union (`subject_id + competition_id + nationality + LLM secondaries`) directly before inserting/updating, making the classifier the sole source of truth for `tags`. Downstream queries against `entity_slugs` must migrate to `tags` (zero such queries exist today — the column was added only 2 commits ago, not yet consumed by app code). Trade: gives up the Postgres-GENERATED invariant in exchange for schema clarity; acceptable because the only writers are the two classifier sites above and neither mutates scalar fields (subject_id/competition_id/nationality) independently of tags. GIN index on new `tags` preserves query performance.

## [0.8.6.3] - 2026-04-19

### Fixed
- **Repo↔Supabase migration sync restored.** Migration `20260418203808_daily_records_feature` had been applied to prod directly (via MCP `apply_migration`) but the SQL file was never committed to the repo, causing every subsequent `supabase db push` to fail its local-vs-remote sync check. Reconstructed the file from `supabase_migrations.schema_migrations.statements` (solo_session_summaries table + RLS policies + 6 app_settings keys + records_current materialized view covering streak_king / precision_solo / climber_solo / logo_hunter / logo_precision / duel_champion / logo_duel_champion / unique index on (record_type, window_type) + refresh_records_current() SECURITY DEFINER function). Entire migration is idempotent (`IF NOT EXISTS` / `OR REPLACE` / `ON CONFLICT DO NOTHING`) so re-running against prod is a no-op — `supabase db push` will now succeed cleanly for future migrations. Surfaced during v0.8.6.2 rollout when the dry-run blocked on the missing version. Root cause is the "Dashboard SQL or direct-MCP without committing the file" drift class documented in `feedback_run_migrations.md`; future migrations should always land as `db push` OR `MCP apply_migration + commit the .sql file` — not one without the other.

## [0.8.6.2] - 2026-04-19

### Added
- **`question_pool.entity_slugs` generated column for entity-scoped future modes.** Unlocks single-slug filtering for upcoming "Chelsea quiz", "Drogba quiz", "UCL quiz", "Argentine players quiz" without touching the classifier or backfilling tables. Generated as `array_remove(subject_id ∪ competition_id ∪ nationality ∪ tags, NULL)` and indexed with GIN — turns the old 4-field OR query (`subject_id = 'chelsea' OR 'chelsea' = ANY(tags) OR ...`) into `'chelsea' = ANY(entity_slugs)`. Nationality is unioned in deliberately: the canonical list keeps country slugs (`ar`) distinct from national-team slugs (`argentina`), so "Argentine players" and "Argentina NT" stay separable. Migration: `supabase/migrations/20260614000000_add_question_entity_slugs.sql`. No classifier/app code changes required — Postgres recomputes the column on row write, and existing rows are populated at migration time (`ALTER TABLE` rewrite). Apply via `supabase db push`. Rows with `subject_id IS NULL` produce an empty `entity_slugs` array; run `pool:backfill-taxonomy -- --resume --apply` separately to close that gap.

## [0.8.6.1] - 2026-04-19

### Changed
- **Question reveal state redesigned: 8 stacked boxes → 3 visual zones.** The post-answer screen on `/solo` + `/logo-quiz` previously piled up a glass-pill header wrapper, a WRONG badge, the question card, the red-bordered user input, a green correct-answer card, an explanation paragraph, a red -ELO box, and a blue NEXT button, for a total of eight bordered rectangles competing for attention. The new design collapses this into the question card + a new unified reveal block + the primary CTA, and replaces the three redundant wrong-signals (badge + red input + red ELO) with a single narrative: the user's wrong answer renders struck-through in a red card, a morph-gradient connector bridges down (red → green vertical gradient, ~2px pill-bar sweeping scaleY 0→1 in 450ms), and the correct answer lands in a green card with the ELO delta inlined as a compact chip on the same row. The explanation becomes a quiet left-border quote (no box). Correct-answer flow uses a compact single-row confirmation instead of the two-zone card. `prefers-reduced-motion` disables the connector sweep.
- **Extracted shared `<app-question-reveal>` component** at `frontend/src/app/shared/question-reveal/`. Two render modes: `text` (CLASSIC / LOGO_QUIZ / PLAYER_ID / GUESS_SCORE — full strikethrough pair) and `options` (MULTIPLE_CHOICE — footer-only, since the MC option grid already conveys correct/wrong inline). Staggered entry animations (answer-pair 0ms → correct-answer 100ms → explanation 200ms → CTA 300ms) remain identical across all question categories, so the end-of-question feel is unified across /solo and /logo-quiz. Blitz and Duel (which ship their own question UIs) can adopt the same component later for cross-mode consistency.
- **Orphan header wrapper removed from `<app-game-question>`.** The `.gq__header` container's backdrop-filter glass-pill (padding, 1rem border-radius, gradient bg, 1px border, 16px blur) wrapped only two small pills (mode + difficulty) on the reveal screen, creating a visually empty container. Stripped the wrapper chrome, kept the flex layout and `:root:not(.dark)` light-mode override is gone too. Pills now sit flat in flow for lighter hierarchy.
- **Screen reader users now hear the reveal result announced.** The previous design had `role="alert"` on the CORRECT/WRONG badge, which was removed when the badge was collapsed into the new reveal block. Added `role="status" aria-live="polite" aria-atomic="true"` on the `<app-question-reveal>` container plus a visually-hidden "Correct." / "Wrong. The correct answer is X." announcement span, so VoiceOver and TalkBack users get parity with sighted users. Regression-tested via `question-reveal.spec.ts`.

## [0.8.6.0] - 2026-04-19

### Fixed
- **Solo Ranked and Blitz rendered an empty screen after "Start Playing" — the question card never appeared.** Root cause in the shared `<app-screen>` primitive: `screen.html` had two default `<ng-content>` slots, one in each branch of the `@if (mode() === 'padded') / @else` block. Angular's content projection resolves slot → content at **template compile time**, not at runtime — when two `<ng-content>` tags share the same selector (default), only one wins, the other is permanently dead. Whichever branch Angular picked as "the" default slot, the other mode's consumers lost their projected children entirely. On `/solo` and `/blitz`, that meant the padded-mode body projection was the dead slot: signals were correct (`phase === 'question'`, `currentQuestion` populated, timer ticking), but `.screen__body` rendered with zero child nodes — not even @if anchor comments. Fix: gave padded-mode body an explicit named selector `<ng-content select="[screen-body]">`, left the bleed `<ng-content>` as the default, and wrapped the game-content `@if` blocks in both `solo.html` and `blitz.html` with `<ng-container ngProjectAs="[screen-body]">` (zero DOM cost, no layout drift). Bleed lobby untouched. Verified on dev: solo START PLAYING → question card + timer + input all render; blitz START → timer + 4 choices all render; `.screen__body` now projects 9 (solo) / 4 (blitz) child nodes. Regression introduced by #62 (`fbd7bb6`) which first extracted the `<app-screen>` primitive.

### Hardened (adversarial `/review` pass)
- **Dev-mode assertion in `ScreenComponent`.** Added `ngAfterViewInit` that warns (dev only) when `<app-screen mode="padded">` renders with no projected body content. Named-slot projection silently drops unwrapped children — this catches the next contributor who forgets `<ng-container ngProjectAs="[screen-body]">` before they ship an empty screen to users. Zero prod cost.
- **Regression test** `screen.spec.ts` with 3 specs locking in the contract: padded-mode body projects through the named slot, bleed-mode body projects through the default slot, and unwrapped padded-mode content is intentionally dropped. Any future refactor that regresses the projection pattern breaks a test instead of silently emptying /solo + /blitz again.
- **a11y — focus management on solo `finished` phase.** When the phase transitions `question → finished`, focus now moves to the session-complete `<h2>` (`tabindex=-1`, `#finishedHeading` ViewChild + effect + `queueMicrotask` for post-render focus). Before this fix the projection bug meant the finished UI never rendered for real users, so the focus gap was latent. Surfaced by the adversarial review that flagged the now-activated code path.
- **Inline bleed-branch comment** in `screen.html` explicitly forbids adding a second default `<ng-content>` anywhere in the template so this bug class can't resurface.

## [0.8.5.10] - 2026-04-19

### Fixed
- **`/news` anon sign-in regression introduced by v0.8.5.8.** The earlier fix skipped the AuthGuard-only `getQuestions()` call for anonymous visitors to silence the 401 log, but that 401 was load-bearing — `error.interceptor.ts:26-27` catches `status === 401` and calls `authModal.open()`, which was the *only* sign-in affordance for anon users on `/news` (the `empty` phase template has just a "Back to Home" button). Silencing the log also silenced the sign-in modal. Now the `!auth.isLoggedIn()` branch explicitly calls `authModal.open()` before dropping into `empty`, restoring the CTA deliberately rather than relying on an error-side effect. Surfaced by the `/review` adversarial pass.
- **Battle-hero dead-button edge: `mode.locked === true && mode.trialRemaining === 0` made the button fully non-interactive (no click handler, no sign-in modal).** v0.8.5.5 bound `[disabled]` to `mode.trialRemaining === 0` alone, so any mode that was BOTH locked AND trial-exhausted lost its click path. Tightened the binding to `[disabled]="!mode.locked && mode.trialRemaining === 0"` — locked buttons stay clickable (they open the sign-in modal via `lockedModeClick`), only the genuinely-exhausted-and-logged-in case disables. Rare edge state but a strict regression; surfaced by the `/review` adversarial pass.

## [0.8.5.9] - 2026-04-19

### Fixed
- **Branding case sweep — the rest of "Stepover" → "StepOver".** v0.8.5.1 fixed the HTML `<title>` + OG/Twitter meta, but the pre-landing review caught remaining surfaces that real users see on native and on legal pages. Swept: `frontend/public/manifest.webmanifest` (`name` + `short_name` — shown as the home-screen label on Android PWA/TWA installs), `frontend/src/app/features/legal/privacy.html` (3 user-facing mentions), `frontend/src/app/features/legal/terms.html` (9 user-facing mentions), `frontend/src/app/shared/page-header/page-header.html:19` (screen-reader alt text), and `frontend/src/app/shared/battle-hero/battle-hero.ts:25` (default subtitle, also updated "8-Player" → "20-Player" to match v0.8.5.2). Left untouched intentionally: `stepover_sound`/`stepover_haptic` localStorage keys (lowercase key convention) and `stepover-logo-white-bg.png` asset filename (filesystem convention). Surfaced by the /ship pre-landing review (informational finding escalated to auto-fix).

## [0.8.5.8] - 2026-04-19

### Fixed
- **`/api/news/mode/questions` logged a 401 for every anonymous visitor and raced signed-in users on cold loads.** `news-mode.ts:loadRound` unconditionally called `newsApi.getQuestions()` whenever `metadata.round_id && metadata.questions_remaining > 0`. The backend route is `@UseGuards(AuthGuard)` (`news.controller.ts:55-58`), so anonymous visits always 401'd, and signed-in users who landed on `/news` before Supabase restored the session from storage also 401'd (their `accessToken` signal was `null` at request time). Two fixes in `loadRound`: (1) `await this.auth.sessionReady` before any fetches so auth-dependent calls always see the restored session; (2) guard `getQuestions()` with `if (!this.auth.isLoggedIn()) { set 'empty'; return; }` so anonymous visitors fall through to the existing empty state cleanly — the auth modal overlay is the correct gate for anon users, not a background 401. Re-verified via `/qa`: anonymous load on `/news` now shows `/api/news/metadata → 200` with no follow-up `/mode/questions` call. Surfaced by full-app `/qa` (ISSUE-001, 2026-04-19).

## [0.8.5.7] - 2026-04-19

### Fixed
- **Duel lobby H2H stats inflated with local and online 2-player games.** `duel-lobby.ts:loadWinStats` reduced `matchHistory.getHistory(userId)` while only excluding `match_mode === 'battle_royale'`. The `match_mode` enum (`match-history.controller.ts:21`) is `'local' | 'online' | 'duel' | 'battle_royale' | 'team_logo_battle'`, so local same-device 2-player games, online 2-player board games, and team_logo battles all counted toward the 1v1 Duel H2H card. QA account showed "2W · 7D · 1L · 20% H2H WIN RATIO" on `/duel` even though 11 of the 13 underlying matches were `match_mode='local'`. Flipped the filter to an allowlist: `m.match_mode !== 'duel' → skip`. Now only actual online Duels count. Surfaced by full-app `/qa` (ISSUE-008, 2026-04-19).

## [0.8.5.6] - 2026-04-19

### Fixed
- **Malformed Apple-logo SVG path triggered a console parse error on every sign-in modal render.** `auth-modal.html:117` shipped a hand-tweaked Apple glyph whose second subpath (`M11.395 2.754c…2.679-1.49z`) contained 26 relative coordinates after the cubic `c` command. `c` requires groups of 6, so the renderer parsed four full curves, got two stray numbers (2.679, -1.49), then hit `z` where it expected another number and logged `<path> attribute d: Expected number, "…-.705 2.679-1.49z"`. The visual output rendered close enough to look correct, but every open of the auth modal added another console error. Replaced the path with the canonical Simple Icons Apple glyph (`viewBox="0 0 24 24"`, fully validated) — the rendered size stays at 18×18 via the explicit `width`/`height` attributes. Surfaced by full-app `/qa` (ISSUE-005, 2026-04-19).

## [0.8.5.5] - 2026-04-19

### Fixed
- **Logo Quiz mode buttons advertised `aria-disabled="true"` while still being clickable.** On the home Logo Quiz hero, the Duel 1v1 and Team PvP buttons render with `battle-hero__mode-btn--locked` when logged out and fire `lockedModeClick` → open the sign-in modal. This is correct behavior (the button IS actionable via the sign-in path), but `aria-disabled="true"` told assistive tech the opposite. Removed the `aria-disabled` binding for the locked state — the existing `aria-label` already spells out " - Sign in to unlock" so screen readers know what tapping does. For the "trial exhausted" state (`trialRemaining === 0`) the button has no meaningful click path, so replaced `aria-disabled` with the native `disabled` attribute, which short-circuits the click and implicitly sets `aria-disabled` for a11y. `battle-hero.ts:onModeClick` already skipped emitting `modeClick` when `trialRemaining === 0`, so the native-disabled change is defense-in-depth, not a behavioral flip. Surfaced by full-app `/qa` (ISSUE-006, 2026-04-19).

## [0.8.5.4] - 2026-04-19

### Fixed
- **`IapService` browser-mode warning spammed the console on every upgrade-modal open.** `initialize()` checked `if (this.initialized()) return;` before doing anything, but the browser-mode early-return at `:57-59` emitted the warning and bailed without ever setting `initialized.set(true)`. `upgrade-modal.ts:37-39` calls `iap.initialize()` every time the paywall opens when `!initialized()`, so each open produced a fresh `"cordova-plugin-purchase not available (browser mode)"` warning — /qa captured 30+ entries in a single session. Now set `initialized.set(true)` in the browser-mode branch so the warning fires exactly once. Callers who need to know whether IAP actually works already check `products().length` or fall back to hardcoded prices (`upgrade-modal.ts:57-58`), so flipping `initialized()` in browser mode is safe. Surfaced by full-app `/qa` (ISSUE-007, 2026-04-19).

## [0.8.5.3] - 2026-04-19

### Fixed
- **Casual NEWS card labeled "HOURLY" but content is daily.** `language.service.ts:258` had `newsDailyBadge: 'HOURLY'` (the key itself hints at the intent drift), and `btnNewsHint` read "Latest football headlines • Hourly updates". The `/news` route says "New questions drop **daily** from the latest football headlines" and the countdown is ~13h (time-to-midnight). Changed the badge to `'DAILY'` and the hint to "Daily updates" so all three surfaces agree. Surfaced by full-app `/qa` (ISSUE-003, 2026-04-19).

## [0.8.5.2] - 2026-04-19

### Fixed
- **Home "Battle Royale" card advertised 8 players; actual room size is 20.** `battle-royale.service.ts:222` hardcodes `maxPlayers: 20` and the `/battle-royale` lobby subtitle already said "20 players · 10 questions · Live leaderboard" — only the home `<app-mode-card>` was stale. First-time users tapped in expecting 8 and hit a 20-player lobby. Updated `home.html:49-50` (hint + tag label) and `tag-colors.ts:16,35` (color/icon keys) so the single home card now matches the rest of the app. Surfaced by full-app `/qa` (ISSUE-002, 2026-04-19).

## [0.8.5.1] - 2026-04-19

### Fixed
- **HTML `<title>` case: "Stepover" → "StepOver".** Browser tab, bookmark text, Open Graph title, and Twitter card title all inherited from `frontend/src/index.html` rendered the brand with a lowercase middle "o", contradicting the canonical "StepOver" casing used everywhere else in the app. Corrected across five locations in the same file. Surfaced by the full-app `/qa` pass (ISSUE-004, 2026-04-19).

## [0.8.5.0] - 2026-04-19

### Added
- **Battle Royale player ranks in lobby.** Each player in the BR waiting lobby now displays their global ELO rank as a `#N` badge next to their name. Mode-aware: classic BR rooms show solo ELO rank (`getSoloRank`), team_logo rooms show logo-quiz ELO rank via the new `getLogoQuizRank(userId)` in `supabase.service.ts`. Backend enrichment is per-player via `Promise.all` against the existing 60s Redis-cached rank functions, so 8–20 players costs at most one fresh DB count per player on cold cache. New `profileRank?: number | null` field on `BRPlayerEntry` (kept separate from in-room `rank` to preserve live-leaderboard semantics); `null` means the player is unranked in that mode (e.g. zero logo games played) and the badge is hidden. Refactored existing `getLogoQuizLeaderboardEntryForUser` to delegate to `getLogoQuizRank` so there is a single source of truth for logo rank computation.

### Fixed
- **Logo-quiz rank cache invalidation gap.** `logo-quiz.service.ts` now invalidates `rank:logo:{userId}` after a logo-quiz answer commit, mirroring `SupabaseService.updateElo`'s existing solo-rank invalidation pattern. Without this fix, BR Logo lobby badges showed stale rank for up to 60s after a player finished a logo game. Hardcore-mode invalidation deferred until `getLogoQuizHardcoreRank` exists. Surfaced by the `/ship` pre-landing review.
- **Battle Royale rank lookup observability.** `getRoom` enricher's `.catch(() => null)` now logs `Logger.warn` so a Redis outage or Supabase 500 surfaces as a structured warning rather than silently rendering players as "unranked." Genuinely-unranked players still produce no log line.
- **4 pre-existing test failures** that had been silently broken on `main`. None caused by the rank-display work; surfaced by `/ship`'s test triage and fixed inline so the suite returns to fully green (234/234 backend, 20/20 frontend).
  - `online-game.service.spec.ts`: `SupabaseService` mock missing `saveMatchResult`. Added `jest.fn().mockResolvedValue(true)`.
  - `llm.service.spec.ts`: NestJS DI failed because the test module didn't provide `RedisService` (LlmService injects it). Added a stubbed provider.
  - `mayhem.service.spec.ts`: NestJS DI failed because the test module didn't provide `MayhemStatGuessGenerator`. Stubbed as `{ generate: jest.fn().mockResolvedValue([]) }`.
  - `app.spec.ts`: scaffold-leftover test still checked for the `ng new` placeholder `<h1>Hello, football-quizball-frontend</h1>` and built `App` without `HttpClient` / router providers (App uses `ConfigApiService`). Rewritten to provide `provideRouter([])`, `provideHttpClient()`, `provideHttpClientTesting()` and assert that `<router-outlet>` renders.

### Removed
- **Dead `supabase/*.repository.ts` files (≈643 LOC).** `elo.repository.ts`, `leaderboard.repository.ts`, and `profile.repository.ts` were registered as Nest providers in `supabase.module.ts` but never injected anywhere — every method duplicated one already on `SupabaseService`. Likely abandoned mid-refactor (split-the-god-service plan that never landed). Files deleted; module providers/exports trimmed to just `SupabaseService`. Verified zero callers across `backend/src` before deletion.

### Why "Quick Join" stays hidden in BR Logo mode
- Investigated user-reported asymmetry: classic BR exposes Quick Join, team_logo BR does not. **This is intentional, not a bug.** Three layers gate it (`battle-royale-lobby.html:109` `@if (!isTeamLogoMode())`, `battle-royale-lobby.ts:54` skips public-room polling, and `battle-royale.service.ts:129` hardcodes `joinQueue` to `.eq('mode', 'classic')`). The product call is that team-vs-team play depends on balanced sides — random matchmaking would frequently produce 1v3 splits — so team_logo is invite-only. Documented here for future archeology; no code change.

## [0.8.4.3] - 2026-04-19

### Fixed
- **Battle Royale "Failed to load room" after leaving as last player.** When the last player left a BR room, the room was destroyed (correct) and the user was redirected to `/battle-royale` (correct), but the destroyed `/battle-royale/:id` URL was pushed onto browser history. Pressing back returned to that dead URL, re-invoked `BattleRoyalePlayComponent.ngOnInit()` → `store.loadRoom()`, which 404'd and parked the user on a generic "Failed to load room" error card. Two complementary fixes: (1) `battle-royale-play.ts:leaveRoom()` now navigates with `replaceUrl: true` so the destroyed game URL is replaced in history instead of pushed on top, and (2) `battle-royale.store.ts:loadRoom()` now distinguishes 404 from other errors — on 404 it surfaces a "This room no longer exists" message for 2s then redirects to the lobby with `replaceUrl: true`, mirroring the existing `refreshRoom()` 404 handler at `:91-98`. Defends against the bookmark / forward-nav / shared-link cases too.

## [0.8.4.2] - 2026-04-18

### Removed
- **`question_pool.mode_compatibility` column dropped.** Introduced in the taxonomy PR (#59, 2026-04-16) as an optional array describing which game modes a question was safe to draw for. The classifier prompt told Gemini the field was optional and "empty is fine" (`question-classifier.service.ts:199`); the LLM obliged, `pool-seed.service.ts:727-729` coerced empty arrays to `NULL`, and **1091 / 1092** new rows (99.9%) ended up `NULL`. Confirmed no read path depended on it — zero RPCs, views, analytics, or frontend references. Product decision is that taxonomy powers user-facing analytics ("top X% on UCL questions"), not mode routing, so the field is not needed. Cleaner to drop than to repair a prompt we don't want. New migration `20260418201736_drop_mode_compatibility.sql` drops the column + GIN index; classifier output type, system prompt, Raw type, validator branch, `GameMode` + `ALLOWED_MODES` consts, pool-seed writer, and backfill display/write are all removed. Applied to prod Supabase on 2026-04-18; Railway cron temporarily paused (`DISABLE_POOL_CRON=1`) to prevent old main code from crashing against the now-missing column. Flip back to `0` after this PR merges + Railway redeploys.

## [0.8.4.1] - 2026-04-18

### Fixed
- **Landing page 404s.** All 16 landing assets (logomark, 6 mode icons, 2 store badges, hero phone, 5 screenshots) were 404ing because they lived under `frontend/src/assets/landing/` but `angular.json` only declares `public/` as the static-asset input. Moved the folder to `frontend/public/assets/landing/` so the existing `assets/landing/...` references in `landing.html` resolve. The 6 PNGs (hero-phone, screenshot-1..5) that were `.TODO` sentinels are now real images generated via Vertex AI; replace with real gameplay captures before production launch.

### Added
- **Landing-asset Vertex generator.** New `backend/scripts/vertex-generate-landing-assets.js` mirrors the pattern of `vertex-generate-game-bg.js`. Idempotent (skips existing PNGs unless `--force`), sharded (`--only <name>` regenerates one asset at a time), writes directly to `frontend/public/assets/landing/` and clears the matching `.TODO` sentinel on success. Prompts describe UI as shape-language with no readable text to sidestep the image model's garbled-glyph failure mode.

## [0.8.4.0] - 2026-04-18

### Added
- **CI build gate.** New `.github/workflows/ci.yml` runs `nest build` + `ng build --configuration production` on every PR and push to `main`, using Node 22 with per-lockfile caching. Replaces the prior no-gate auto-deploy where a broken build could hit Railway/Vercel directly. Does not yet run test suites (opt-in follow-up).
- **Remote feature-flag / kill-switch.** New `GET /api/config/feature-flags` endpoint reads `app_settings.feature_flags` and merges user overrides with defaults, with a runtime type guard against malformed admin writes. Frontend consumes via `ConfigApiService.loadFeatureFlags()` as a signal, wired into app bootstrap. Lets us disable a broken mode on shipped native builds by upserting a row in Supabase — no store re-review. Defaults to everything enabled so misconfigured or empty `app_settings` is safe.
- **Universal Links + App Links scaffolding.** `frontend/ios/App/App/App.entitlements` declares Sign in with Apple + `applinks:stepovr.com` associated domains. `AndroidManifest.xml` adds an `android:autoVerify="true"` intent-filter scoped to `/join`, `/duel`, `/battle-royale`, `/logo-quiz` path prefixes so marketing URLs stay in the browser. `frontend/public/.well-known/apple-app-site-association` + `assetlinks.json` shipped with TODO placeholders for Apple Team ID and SHA-256 cert fingerprint. `vercel.json` excludes `/.well-known/*` from the SPA rewrite and sets `Content-Type: application/json` on `apple-app-site-association`.
- **Username moderation.** New `backend/src/profile/username-moderation.ts` with a curated reserved-patterns list (admin/support/staff/official + brand impersonation covering stepov/stepovr/stepove/stepover) and a seed slur deny-list using normalized leetspeak matching. Wired into `PATCH /api/profile/username` alongside a `@Throttle(5/hr)` decorator to cap impersonation spam.
- **Sentry setup guide.** New `docs/sentry-setup.md` — complete backend + frontend wire-up instructions intentionally deferred from code so builds don't break until `@sentry/nestjs` + `@sentry/angular` are installed.
- **Age-rating submission guide.** New `docs/age-rating-submission.md` documents the exact App Store Connect and Google Play IARC questionnaire answers to land StepOver at a defensible 12+/Teen rating under Path A (rate app 13+ + disclose in ToS, no in-app age gate). Cross-checked against existing `terms.html` §3 and `privacy.html` §9 which already declare the 13+ requirement.
- **Signup legal footer.** Added a muted legal footer to `auth-modal.html` with links to `/terms` and `/privacy` and an explicit "You must be 13 or older to use StepOver" notice. Belt-and-suspenders against the ToS claim; copy is mode-neutral so it reads correctly on both Sign In and Sign Up tabs.

### Changed
- **Stale `pre-production.md` bundle-ID references corrected.** Three `com.stepover.app` occurrences updated to `com.stepovr.app` to match the actual iOS bundle ID / Android package name used everywhere in the code.

## [0.8.3.0] - 2026-04-17

### Added
- **Marketing landing page at `/` behind `environment.landingMode` flag.** New `LandingComponent` (`frontend/src/app/features/landing/`) renders a 6-section marketing page (hero, feature grid, screenshots, how-it-works, final CTA, footer) with device-aware App Store / Play Store CTAs via a pure `detectPlatform()` UA utility. When `landingMode` is `true` in `environment.prod.ts`, the app swaps from the full routes array to a landing-only routes array — `/`, `/terms`, `/privacy` resolve; every other path redirects to `/`. When `landingMode` is `false` (dev default), everything behaves as before. Launch-day cutover is a single boolean flip plus replacement of placeholder store URLs and assets. iOS smart-banner meta tag (`apple-itunes-app`) added to `index.html`; Android `related_applications` array added to `manifest.webmanifest` (informational only). `prefer_related_applications: true` is intentionally deferred to launch day — activating it now would surface a broken install banner to current Android web-app users since the Play Store listing does not yet exist. Visual direction is "Hybrid" — dark background, gold-glass accent panels matching the in-app Pro Arena vocabulary, but marketing-scale typography (hero H1 72px desktop / 44px mobile) and 96px section padding on desktop. All static copy lives in `content.ts` to keep the template lean. Unit tests assert all 6 sections render, feature grid has exactly 6 cards, how-it-works has exactly 3 steps, footer links resolve to `/terms` and `/privacy`, and both store URLs come from `environment.stores`. Placeholder assets and store URLs are marked with `TODO` and `.TODO` sentinel files so the launch checklist can grep-verify readiness.

## [0.8.2.2] - 2026-04-17

### Fixed
- **Stacking-context regression in `app-game` fixed before it could trap in-game modals.** `v0.8.2.0`'s `game.css` used `isolation: isolate` on `.game-shell` to confine the floodlit-BG `::before`/`::after` pseudo-elements below z:0 content. That created a new stacking context, which trapped any descendant overlay — specifically `<app-confirm-modal>` inside `<app-board>` (z:100) — at `.game-shell`'s z:auto level in the root context. The fixed `.bottom-nav` at z:40 in root would then paint over the bottom portion of the end-game confirm modal, occluding its action buttons. Dropped `isolation: isolate`; the BG pseudos at z:-2/-1 now render in the body stacking context where they compose correctly with all higher-z overlays, and `.game-shell`'s solid `background-color: var(--color-bg)` remains the visual fallback in case any browser culls the negative-z pseudos.
- **PLAYER_ID question safety fallback.** `v0.8.2.0` removed the `question_text` hint from the PLAYER_ID template, leaving the career path as the whole puzzle. That assumed `career_path` is always populated. Added an `@else` branch that renders the question's `question_text` if `career_path` is missing or empty (legacy questions, LLM generation failures, DB integrity issues), so the player always has SOMETHING to answer instead of a blank card with a name input below. The happy-path display is unchanged — the hint only appears when there's literally no career data.
- **Battle Royale `leaveRoom()` now always navigates, even on backend failure.** `v0.8.2.1` fixed the `team_logo` mode preservation when leaving a BR room, but `await this.store.leaveRoom()` could still throw (network error, stale session), and the uncaught throw meant `router.navigate` never ran — the user would be stuck on the BR play screen with cleared local state but no route change. Wrapped the await in `try/finally` so navigation fires unconditionally. The backend failure is still swallowed (intentional — the user clicked leave, respect it), but the user always lands back in the lobby.

## [0.8.2.1] - 2026-04-17

### Fixed
- **Battle Royale: leaving a `team_logo` room now returns you to `/battle-royale?mode=team_logo`, not the classic lobby.** Previously, `leaveRoom()` in `battle-royale-play.ts` and the 404 "room deleted" redirect in `battle-royale.store.ts` both hardcoded `router.navigate(['/battle-royale'])` with no query params, dropping `?mode=team_logo` and sending team-logo players to the wrong lobby. Both sites now read `store.roomView()?.mode` (already populated from the backend's `BRPublicView.mode`) and pass `{ queryParams: { mode: 'team_logo' } }` when appropriate. The "no roomId" guard redirect in `ngOnInit` stays unchanged — no mode context to preserve when the URL itself is malformed.

## [0.8.2.0] - 2026-04-17

### Changed
- **Board phase gets an Arena Scoreboard redesign on a floodlit-stadium backdrop.** The 2-Player score cards (`app-board`) were flat `--color-surface-low` boxes relying on a 3px turn strip and a tinted name to carry all player identity — calm but visually boring, and the score numeral (36px) lost hierarchy to the 50/50 and 2x chips. Redesigned following `ui-ux-pro-max`'s recommendation for competitive-gaming UIs: **Vibrant & Block-based + Comparative Analysis** patterns, duotone blocks, high contrast (7:1+), large display type. The active player's card now **floods with their color** via a 135° gradient wash, lifts 2px, runs a subtle 3.2s scoreboard-style sheen across the surface, and widens its left-edge identity stripe from 4px → 6px — so "whose turn is it" reads from across the room instead of relying on a tiny text tint. The score numeral is now **64px Alfa Slab One** (stadium-jumbotron slab-serif, already loaded for brand use) with tabular numerals, a 2px hard drop-shadow, and a color-matched glow when active. The `TURN` pill became a hard white block with a 1.8s bob; powerups are solid duotone chips; the armed `2x` chip pulses white-ringed **electric magenta** (`#ec4899`, scoped to this single state — unique to the 2x multiplier, deliberately not a reusable token) so it can't be confused with P1 blue, P2 orange, success green, or the battle-royale purple already in use; the `Use 2x` CTA is a chunky color button with a 3px hard-shadow base and `min-height: 44px` for Apple HIG / Material touch-target compliance; the streak/accuracy stat chip gained a green-glowing success dot. The "VS" divider is now a **hexagonal chrome coin** (CSS `clip-path`) instead of a muted gray label. `app-game` now renders the whole in-game screen on a freshly generated **floodlit stadium** background (`/game-bg.webp`, 42 KB, 1080×1920) sitting behind a radial vignette that guarantees UI contrast; a slow 24s `transform: scale(1→1.04)` breathe keeps the stadium feeling alive without distracting, disabled under `prefers-reduced-motion`. The BG image was generated via Vertex AI (`gemini-3-pro-image-preview`, service-account auth) by a new one-shot script `backend/scripts/vertex-generate-game-bg.js` that reuses the existing `gen-lang-client-0272230126` project — no new credentials, no new services. CSS budget untouched (board.css ~11 KB, well under the 14 KB per-component limit). Score card DOM is byte-for-byte identical. Two small behavior changes in the question flow: (1) the back-to-home button in `app-game` is now hidden during the `question` phase (in addition to `loading`/`finished`), so users can't accidentally bail out mid-question and lose committed state — the phase's own flow (answer or timeout) is the only exit; (2) the `PLAYER_ID` question template no longer renders the `question_text` hint (e.g. "Which player had this career?") above the career-path timeline — the career path is now the whole puzzle, clean and unguided, matching the "read the clubs, guess the player" spirit of the category.

## [0.8.1.2] - 2026-04-17

### Changed
- **LCP optimization: 2-Player card background preloads.** Added `priority` to the `<img ngSrc>` inside `.two-player-card` on the home page. Angular's `NgOptimizedImage` now emits a `<link rel="preload">` for `/2-player-mode.png`, so the image starts downloading in the HTML parse phase instead of waiting for Angular bootstrap and layout. On mid-range mobile, the 2-Player card's hero image was a plausible LCP candidate below the fold of taller screens but above the fold on most. Preloading it shaves typical LCP by 200–400ms on cold loads. No behavior change.

## [0.8.1.1] - 2026-04-17

### Fixed
- **Production build unblocked.** Raised Angular `anyComponentStyle` error budget from 20 kB to 25 kB in `frontend/angular.json`. `profile.css` (20.02 kB after organic growth over several PRs) had tipped 24 bytes past the old limit, breaking every Vercel deploy on `main` regardless of what the PR changed. No CSS was removed; this is a deliberate budget adjustment to match how the profile page has actually grown. Per-component budgets remain tight enough to catch runaway bloat (warning still fires at 14 kB).

## [0.8.1.0] - 2026-04-17

### Added
- **+262 football club logos across 5 new countries.** Logo Quiz and Team Duel now draw from a much richer pool: **Argentina** (+24), **Brazil** (+24), **France** (+35), **Italy** (+71), **Portugal** (+108). Every new logo ships with two difficulty variants: **easy** (team text removed via Gemini 3 Pro Image) and **hard** (text removed + flipped + desaturated). The hard variant is now correctly derived from the text-erased easy source instead of the original, so hard is genuinely harder than easy. Total production pool: **1,661 logos across 60 countries** (from 1,399). Users will see new clubs immediately in solo Logo Quiz, Logo Duel (`/duel?mode=logo`), and Team Logo Battle Royale (`/battle-royale?mode=team_logo`). 290 logos were AI-generated, manually reviewed via `review.html`, and 28 rejected for quality (3 cup/trophy logos — Coupe de France, Coppa Italia, Taça de Portugal — removed at pre-merge review because "what team is this?" has no valid answer for a competition trophy). Previously approved countries (England, Spain, Germany, Netherlands, Greece, Albania) also had their hard variants regenerated from text-erased sources to fix the same latent issue.

## [0.8.0.1] - 2026-04-17

### Added
- **Level-up flash trigger activated in `TopNavComponent.ngOnInit`.** The previously-scaffolded CSS animations (`top-nav__xp-progress--leveling` flash + level number pop) were dormant until a trigger effect was written. Added a signal `effect()` that watches `level()` for real in-session increments and toggles `levelingUp` for 600ms to fire the animation. First-load policy is **strict**: the effect skips the initial transition from the signal default (1) to the loaded profile value by waiting for `statsLoading()` to clear and then anchoring `lastSeenLevel` on the first real value, so the flash never fires on a page refresh, only when a user actually gains a level mid-session. Reuses `this.injector` for the effect registration and `prefers-reduced-motion` is already honored at the CSS layer.

## [0.8.0.0] - 2026-04-17

### Added
- **Top navigation XP progress bar.** Replaced the 4-chip mode-stats row (Solo ELO + Logo ELO + W/L% + Level) with a single full-flex XP progress pill that shows `Lv N  ████████░░  X XP to N+1` and links to the profile page. The XP bar is the clearest engagement signal the nav can carry: it changes every game and creates visible progress toward the next level, so every session ends with a visible Zeigarnik/goal-gradient pull back. Uses floodlight cyan (`#06b6d4 → #67e8f9`) as the fill gradient, matching stadium atmosphere and deliberately avoiding the purple/violet "AI slop" palette. On narrow mobile (`<420px`) the username and XP suffix hide so the bar stays readable.
- **Level-up flash + number pop animation** (class `top-nav__xp-progress--leveling`). When the `level()` signal increments during a session, the pill flashes cyan glow for ~600ms and the level number scales 1→1.28→1 for ~500ms. Both honor `prefers-reduced-motion`. Trigger effect is scaffolded in `top-nav.ts:ngOnInit` with a TODO for the first-load-vs-increment debounce policy (currently dormant until that 5-line effect is written).

### Changed
- **Username moved from center to the identity cluster next to the avatar.** Previously sat awkwardly before the mode chips, now reads as "avatar + name" — the standard persistent-chrome identity pattern. Brightened from 70% to 85% opacity now that it's the written name of the identity anchor. Truncates to 5rem max-width and hides on narrow mobile.
- **Avatar bumped from 36×36 to 40×40, border from 2.5px to 3px, tier glow strengthened** (`0 0 10px tierGlow 40` vs `0 0 8px tierGlow 33`). Tier identity now lives entirely in the avatar ring and glow — the old standalone tier progress bar was redundant with the new XP bar.
- **Top-nav spacing switched from arbitrary rem values to `--space-*` tokens.** Header padding, left cluster gap, center padding, right cluster gap, and XP pill padding all reference the defined scale now.

### Removed
- **Compact logo icon from the logged-in nav** (`top-nav__logo-icon--compact`). Redundant with the avatar as identity anchor, sub-44px touch target, and home navigation is already reachable via the bottom-nav pill. Logged-out state keeps its full wordmark — brand presence belongs there.
- **Tier progress bar below the header** (`top-nav__tier-bar` + `top-nav__tier-bar-fill` + `tn-pulse` keyframe). Two parallel progress bars (tier-by-ELO + XP-by-games) couldn't coexist without confusing users. XP won — it changes every game; tier identity stays communicated via the avatar border color.
- **Dead signals in `TopNavComponent`**: `elo`, `logoQuizElo`, `blitzBest`, `rank`, `sessionDelta`, `correctStreak`, `tierPct`, `tierLabel`, `eloDisplay`, `streakDisplay`. All were defined but had no template references after the redesign.

## [0.7.5.1] - 2026-04-17

### Changed
- **WORKFLOW.md** — added blank lines after section headings for consistent markdown rendering across viewers.
- **`backend/scripts/vertex-easy-flcc.js`** — `--country=` flag now accepts a comma-separated list (e.g. `--country=gr,tr,cy`) so one invocation can batch multiple countries. Single-country syntax still works.

## [0.7.5.0] - 2026-04-17

### Changed
- **ELO tier ladder renamed from metal names to football-native names.** The old League-of-Legends-style ladder (Iron → Bronze → Silver → Gold → Platinum → Diamond → Challenger) always felt borrowed. Replaced with a ladder that reads like a football career arc every fan recognises instantly: **Sunday League → Academy → Substitute → Pro → Starting XI → Ballon d'Or → GOAT**. ELO thresholds, K-factors, and progression logic are unchanged — only tier keys, labels, achievement display names, and achievement emoji (🎒 Academy, 🪑 Substitute, ⚽ Pro, 🎽 Starting XI, 🥇 Ballon d'Or, 🐐 GOAT) are updated. Internal tier keys changed too (`challenger` → `goat`, `diamond` → `ballon_dor`, `platinum` → `starting_xi`, `gold` → `pro`, `silver` → `substitute`, `bronze` → `academy`, `iron` → `sunday_league`) — keys are not persisted anywhere, so no data migration needed for user records. DB migration `20260613000000_football_tier_rename.sql` updates achievement `name`, `description`, and `icon` in place; achievement IDs (`elo_750`, `elo_1000`, …) are unchanged so `user_achievements` rows are untouched.
- **Tier color palette refreshed to match the football semantics.** The old palette was metal-themed (amber, cyan, purple). Three tiers now recolor to fit the new ladder: **Pro** `#f59e0b` amber → `#10b981` emerald (on-pitch green), **Starting XI** `#06b6d4` cyan → `#2563eb` royal blue (elite captaincy), **Ballon d'Or** `#a855f7` purple → `#eab308` gold (the iconic golden ball). Sunday League, Academy, Substitute, and GOAT colors are unchanged — they already fit. Result: the color progression reads gray → brown → slate → pitch green → royal blue → gold → electric glow, matching the career-arc narrative.
- **Leaderboard ELO legend overlay** updated with the new names, ranges, colors, and football-native icons (🐐 GOAT, 🥇 Ballon d'Or, 🎽 Starting XI, ⚽ Pro, 🪑 Substitute, 🎒 Academy, 🥾 Sunday League). Footer now reads "All players start at Substitute (1000 ELO)".

## [0.7.4.1] - 2026-04-17

### Added
- **Achievements x/y stat in profile hero.** Fourth slot in the hero stat row shows `earned / total` so users see their completion progress at a glance without scrolling to the Achievements section. Reuses the existing `achievementsEarned()` and `achievements()` computed signals — no new state.

### Fixed
- **Solo Ranked lobby (idle phase) now has a back button.** Previously wrapped in `<app-screen mode="bleed">` which only emits a back button in `padded` mode, so the screen had no nav affordance. Added `<app-lobby-header (back)="goHome()" />` inside the bleed container (same pattern duel and battle-royale lobbies use).
- **Lobby header back button now renders correctly across all lobbies.** Root cause: `<app-lobby-header>` had no `:host { display: block }`, so browsers defaulted the custom element to `display: inline`, collapsing its host box to zero height inside the parent flex column. The inner `.lobby-header` div still painted but could end up clipped by the absolute-positioned `.hero-bg`. Fix lifts duel, battle-royale, and solo in one change.

### Changed
- **"Buy Me a Coffee" top-nav link now renders amber by default.** Promoted the hover styling (amber bg/border, `#fbbf24` text) to the base rule so the link reads as branded on first paint — critical on mobile where hover essentially doesn't exist. Kept `:hover` as a subtle amplification for desktop users.

## [0.7.3.1] - 2026-04-17

### Fixed
- **"View full analytics" link no longer hidden behind ELO sparkline gate.** The Pro-only analytics entry point lived inside `@if (sparklineData())`, so users with fewer than 2 ELO-history entries couldn't see it even when their Pro status was active. Lifted the `@if (isOwnProfile() && pro.isPro())` block out of the sparkline section into its own standalone block between ELO Progression and Mode Stats. Added `.analytics-link--standalone` modifier for centered spacing when it renders on its own.

## [0.7.3.0] - 2026-04-17

### Changed
- **2-Player setup: "How it works" legend replaces the single-line footer.** The old `{{ lang.t().howToPlay }}` footer ("7 categories · Up to 3 difficulties · 2 lifelines each") was decorative but didn't actually teach the rules. Replaced with a proper `<aside>` legend above the player-name card, using a definition list (Turns, Points, 50-50, 2x multiplier, Win). Reads like a quick-reference card, sits in the player's eyeline before they enter names, and explains the 2x-must-be-armed-first nuance that players consistently missed.

### Removed
- `lang.howToPlay` translation key — now unused after the legend replaces the footer.

## [0.7.2.0] - 2026-04-17

### Added
- **Onboarding sampler (5-category tasting menu)** — first-run tutorial now pulls one EASY question per category (Logo Quiz, Higher or Lower, Geography, History, Player ID) directly from `question_pool`, so every new user gets a live taste of every mode instead of 5 random daily questions. Fixed order: visual hook → binary → warm-up → history → finisher.
- **Onboarding lobby screen** — welcome screen before the quiz with hero emoji, 5-category preview row, and `<app-primary-btn variant="accent" size="lg">` "Let's go" CTA. Questions are prefetched in the background during lobby, so the Start tap is zero-latency when the fetch completes in time.
- **Logo crest reveal on answer** — LOGO_QUIZ reveal now shows the original (un-obscured) crest on a white plate inside the flash overlay, sourced from `question.meta.original_image_url` (same pattern as live Logo Quiz mode).
- **Category label chip** — each onboarding question displays its mode name above the prompt (e.g. "🛡️ Logo Quiz", "📊 Higher or Lower") so users connect the sampler to real modes they'll see on the home screen.
- **New backend module** `backend/src/onboarding/` — `OnboardingController`, `OnboardingService`, `OnboardingQuestion` type, registered in `app.module.ts`. Exposes `GET /api/onboarding/questions` (no auth). Draws non-destructively from `question_pool` (plain SELECT, not `draw_questions` RPC) so onboarding doesn't deplete the pool.
- **Cross-question distractor fallback** — for categories where pool rows have empty `wrong_choices` (LOGO_QUIZ and PLAYER_ID use fuzzy text matching in real gameplay), distractors are borrowed from sibling rows' `correct_answer` values in the same category. Fixes the single-choice MC bug.
- **`onboarding_question_answered` analytics event** — fires per answer with `category` + `correct`, enabling per-category funnel analysis.

### Changed
- **Onboarding now fetches from `/api/onboarding/questions` instead of `/api/daily/questions`** — `DailyApiService` is no longer used for onboarding. Dropped the 5-item slice of generic daily questions in favor of category-typed MC.
- **"Tap to continue" hint visible on correct answers too** — previously only shown on wrong. Correct answers still auto-advance at 1.5s; the hint just makes the manual-advance affordance discoverable.

### Fixed
- **Onboarding no longer renders single-button MC questions** — some pool rows (LOGO_QUIZ, PLAYER_ID) had empty `wrong_choices`, which caused the UI to render only the correct answer as a choice. Donor-pool augmentation + 2-choice requirement for HIGHER_OR_LOWER eliminates this.

## [0.7.1.0] - 2026-04-17

### Added
- **`<app-screen>` primitive** — canonical screen shell with two modes: `bleed` (full-viewport lobby) and `padded` (max-width content with back-button header and `[screen-title]` / `[screen-action]` slots). Replaces duplicated `bg-background flex flex-col page-stagger` wrappers and ad-hoc back-button header rows.
- **`<app-primary-btn>` primitive** — canonical CTA with `accent` / `purple` / `ghost` variants and `md` / `lg` sizes. Handles loading and disabled state internally; emits `pressed` only when actionable. Replaces the `lobby-start-btn` + per-screen `-start-btn` family.

### Changed
- **Blitz mode migrated to shared primitives** — `blitz.html` idle state uses `<app-screen mode="bleed">` + `<app-primary-btn size="lg">`. Non-idle state uses `<app-screen mode="padded" showBack>` with the "⚡ Blitz" title in the canonical header slot.

### Fixed
- **Solo mode no longer references undefined components on main.** Since v0.7.0.0, `solo.html` used `<app-screen>` and `<app-primary-btn>` but neither the component files nor the `solo.ts` imports existed — production main failed to compile the Solo route. This PR adds the missing components and imports.

## [0.7.0.0] - 2026-04-17

### Changed
- **2-Player game visual redesign (all 6 phases)** — realigned every game phase to the Floodlit Arena design system (DESIGN.md, 2026-03-24). The entire game flow had drifted to a pre-redesign "premium glass" aesthetic using lime `rgba(204,255,0,*)` instead of the brand accent iOS blue `#007AFF`.
  - **Question**: CSS rewritten from 555 to 139 lines. Glass-on-everything replaced with tonal surfaces. 4 idle infinite animations removed (shimmer, player-glow, double-armed-glow, corner blobs). Skeuomorphic Higher/Lower buttons flattened. Question text upgraded to Inter title-lg (1.375rem/600).
  - **Setup**: matchday poster composition. Full-bleed stadium pitch background with atmospheric overlay. Bold STEPOVR. brand moment in Alfa Slab One italic. "STARTING LINEUP" eyebrow in Lexend. Decorative chrome removed (logo badge, wordmark duplicate, VS divider, ball emoji).
  - **Board**: tokenized end-to-end. Score numbers in Space Grotesk tabular-nums, turn badges in Lexend. End-game button bumped to 44px touch target.
  - **Result (per-question)**: Continue button aligned to iOS blue gradient. Score cards use blue/orange tokens.
  - **Finals**: stadium pitch background (game ends where it started). Trophy glows iOS blue. "Final Results" heading upscaled to Space Grotesk 2.5rem. Non-winner player cards demoted from glass to flat surface.
  - **Loading**: spinning football emoji replaced with branded pulsing StepOver mark.
- **Player identity unified** — P1 = `--color-accent` (iOS blue), P2 = `--color-warning` (orange) across all 6 phases. Previously used hardcoded `#3b82f6` / `#ef4444`.
- **Token system extended** — 10 new CSS custom properties: `--color-border-ghost`, `--color-accent-bg-subtle`, `--color-accent-border-soft/-med`, `--color-warning-bg-subtle/-border-soft/-med`, `--duration-pulse`, `--shadow-text-subtle`. Light-theme glass override via `:root:not(.dark)`.
- **Shared `.loading-tile`** — extracted to `styles/components/_loading.css`. Replaces emoji spinners in game loading, solo, and logo-quiz.
- **Emoji removed from copy** — "Kick Off! ⚽" → "Kick Off", "Play Again ⚽" → "Play Again", "🤝 It's a Draw!" → "It's a Draw".
- **Theme toggles removed** from game phases (board, setup, loading).

### Fixed
- **Question screen black band + overflow scroll** — question page had its own background color that conflicted with the game wrapper, creating a visible black band at top. Replaced `min-h-screen` with `flex-1` inside the now-flex game wrapper.
- **Setup card anchored to top** — `flex-1` couldn't resolve a concrete height. Fixed with explicit `min-height: calc(100dvh - 9.5rem)`.
- **A11y hardened across all game phases** — labels linked to inputs via `for`/`id`, visually-hidden `<h1>` headings on every phase for screen-reader orientation, `role="alert"` on error banners, `role="status"` on result cards, `aria-label` on board question circles ("Geography, 100 points, unanswered"), `aria-describedby` on disabled Kick Off with helper hint, `focus-visible` rings on all interactive elements, back button minimum 44px touch target. All animations respect `prefers-reduced-motion`.

## [0.6.2.1] - 2026-04-16

### Fixed
- **Notifications show real publish time** — frontend-synthesized News and Daily notifications no longer stamp `createdAt` at fetch time (which always displayed "Just now"). Backend now returns `round_created_at` (News) and `publishedAt` (Daily from `daily_questions.created_at`); the notifications service uses those, falling back to `expires_at/resetsAt − 24h` if null. Touches `backend/src/news/news.service.ts`, `backend/src/daily/daily.service.ts`, `frontend/src/app/core/{news,daily,notifications}-api.service.ts`.

## [0.6.2.0] - 2026-04-16

### Added
- **`wipe-account.mjs`** — dev utility to fully reset a user account (profile stats, ELO, XP, level, match_history, user_achievements, user_mode_stats, xp_history, elo_history, duel_games). Reads target credentials from `WIPE_EMAIL` / `WIPE_PASSWORD` env vars (never hardcoded). Verifies the wipe with a post-reset profile read.
- **`backend/scripts/delete-medium-erasures.ts`** — one-shot storage cleanup: scans `logo-quiz/erasures/{slug}/` folders and removes the now-unreferenced `medium.webp` files. Supports `--dry-run`. (Already executed — removed 654 files.)
- **E2E sim match-history writes** — `e2e-game-sim.mjs` now POSTs to `/api/match-history` after duel and battle royale games so simulated runs populate the match history view (mirrors the existing 2P save).

### Changed
- **Chart.js registration** (`frontend/src/main.ts`) — register `CategoryScale`, `LinearScale`, `PointElement`, `LineElement`, `BarElement`, `BarController`, `LineController`, `Title`, `Tooltip`, `Legend` at bootstrap. Fixes "is not a registered scale/controller" errors on the analytics dashboard.
- **2P sim wrong answers** (`e2e-game-sim.mjs`) — replaced placeholder `definitely_wrong_{random}` strings with a pool of realistic filler answers (`unknown`, `nobody`, `idk`, etc.) so match history shows readable `given_answer` values.
- **2P sim peek fallback** — surface 401/unreachable peek failures with an explicit warning and fall through to a pool of common football answers instead of silently using `'random guess'`.

### Security
- **`e2e-game-sim.mjs`** — `ADMIN_KEY` no longer defaults to a hardcoded admin token; when `ADMIN_API_KEY` is unset, the admin-peek path fails closed and the sim falls through to fuzzy answers.

### Removed
- **52 broken entries in `footy-logos.json`** — legacy rows that had a `real_image_url` but no EASY/HARD erasure URLs (unusable as quiz questions). Dropped one fully-empty competition (`uefa-champions-league`).
- **654 orphaned `medium.webp` files** from Supabase storage (unreferenced since the MEDIUM tier was removed in 0.6.1.0).

## [0.6.1.0] - 2026-04-16

### Added
- **Logo Quiz — 283 new teams** from football-logos.cc across England, Spain, Netherlands, Germany, Greece, Albania (7 synthetic per-country competitions). Seeded into `question_pool` as 566 new rows (EASY + HARD).
- **`vertex-easy-flcc.js`** — Vertex AI (gemini-3-pro-image-preview) batch script for text-removal erasures from crawled PNGs. Includes proactive pacing (`--delay`), hard request timeout (90s via `AbortController`-style `req.destroy`), bounded rate-limit retries (10x cap), and league/competition filter (skips league logos that Gemini garbles).
- **`generate-hard-flip-desaturate.ts`** — generates HARD variants (horizontal flip + desaturate) from the Gemini EASY outputs so both difficulty tiers share the same text-removed base.
- **`ingest-flcc-approved.ts`** — reads manual approve/reject decisions, uploads originals + erasures to Supabase storage, appends to `footy-logos.json`, seeds `question_pool`. Dry-run supported.
- **`review.html`** — local review UI for the flcc batch. Shows original / EASY / HARD side-by-side with keyboard-free approve/reject, localStorage persistence, and export to `decisions.json`.

### Changed
- **`footy-logos.json` schema** — dropped `medium_image_url` field; only EASY and HARD variants are supported going forward.

## [0.6.0.0] - 2026-04-16

### Added
- **Structured taxonomy on every question** — 15 new columns on `question_pool` (`subject_type/id/name`, `competition_id`, `question_style`, `answer_type`, `mode_compatibility`, `concept_id`, `popularity_score`, `time_sensitive`, `valid_until`, `tags`, `solve_rate`, `avg_time_ms`, `nationality`). Every future mode (themed quizzes, concept mastery, adaptive difficulty, geo-filtering) can now be built without more schema migrations.
- **`QuestionClassifierService`** — new service that tags every generated question against a reviewed canonical entity list (1,122 players / teams / leagues / trophies / managers / stadiums / countries). Strict validation prevents slug drift.
- **`competition_metadata` table** — single source of truth for league / trophy / award facts (tier, type, country, founded/defunct years). 84 competitions seeded + reviewed.
- **Auto-classification on new questions** — `PoolSeedService` now runs the classifier before every INSERT, so new pool entries land fully tagged.
- **Logo-quiz cache invalidation** — `seed-logo-questions.ts` now busts the team-names Redis cache after seeding, so newly-seeded logos appear in the select immediately instead of after a 1-hour TTL.

### Changed
- `league_id` renamed to `competition_id` — column now accepts either a league slug (`premier-league`) or a trophy/tournament slug (`uefa-champions-league`) so questions scoped to cups / continental comps are queryable.
- `era` converted to a `GENERATED ALWAYS AS STORED` column derived from `event_year`. Self-maintaining, no write path, analytics unchanged.
- `league_tier` and `competition_type` now auto-fill from `competition_metadata` via the `sync_question_pool_competition_meta` trigger. Generator-provided overrides still win via COALESCE.
- Trigger emits `RAISE WARNING` when a question is written with an unknown `competition_id`, so silent drift is visible in Supabase logs.

### Backfill
- 2,128 / 2,128 non-logo questions backfilled. 87.8% `subject_id` coverage, 71.6% `competition_id`, 99.7% `concept_id`, 98.5% `popularity_score`, 83% `nationality` on applicable subjects.

## [0.5.2.0] - 2026-04-15

### Added
- **Mode picker on `/analytics`** — switch between Solo Ranked, Logo Quiz, and Hardcore views. Each mode shows its own Current ELO, Peak ELO, trajectory, and breakdowns instead of blending all three into one misleading chart.

### Fixed
- Analytics no longer mixes ELO events from different ranked modes. Previously, users who played Logo Quiz and Solo would see a trajectory jumping between two different ELO systems on the same line; now each mode is isolated.

## [0.5.1.0] - 2026-04-15

### Added
- **Category strengths & weaknesses** now appear on your Pro Analytics dashboard — see which question types you dominate and which need work, with sample sizes so you know when to trust the numbers.
- **Accuracy by era** — see how you stack up on 90s, 2000s, 2010s, and 2020s football trivia.
- **Accuracy by league tier** — separate views for Top-5 EU leagues, other European top flights, and the rest.

### Changed
- Removed the "Coming soon" placeholder card on `/analytics` now that all three breakdowns are live.
- Solo and Logo Quiz rounds now record which question was rated, so future analytics can join rich question metadata.

## [0.5.0.0] - 2026-04-15

### Added
- **Personal Performance Analytics (Pro)** — a new `/analytics` page showing your ranked journey. See how many questions you've answered, your accuracy %, current and peak ELO, days active, an ELO trajectory line chart, and accuracy broken down by difficulty tier.
- **"View full analytics" link** on your profile (Pro only) routes straight to the dashboard.
- **"Personal Performance Analytics"** bullet added to the Pro upgrade modal feature list.
- **Question metadata tagging pipeline** — newly LLM-generated questions now carry structured tags (league tier, era, competition type, event year, nationality) stored on `question_pool`. These power richer breakdowns coming soon.

### Changed
- Free users visiting `/analytics` see a blurred teaser with an "Unlock with Pro" CTA that opens the existing subscription sheet.
- Analytics dashboard gracefully handles zero-games state with clear empty messages per widget.

### Security
- `/api/analytics/me` now requires an explicit Pro subscription check (was previously relying on a permissive shared guard).

## [0.4.0.0] - 2026-04-13

### Added
- **Pro subscribers now see their last 100 matches** in match history, instead of the last 10 that free users see.
- **Pro subscribers can review every question after any match.** Tap any match and see the question text, the correct answer, and each player's actual answer, across Duel, Battle Royale, and 2-Player modes.
- **2-Player match cells are now tappable**, opening a detail popover (Pro) or prompting to upgrade (free).
- Free users tapping a locked question section see a clear "Unlock question review with Pro" upgrade prompt that opens the existing subscription sheet.

### Changed
- Battle Royale matches now persist each player's answers per question, so post-match review shows what you answered and whether it was correct.
- Duel matches now persist each player's typed answer, so both players can see what the other actually entered.
- Match history endpoint now authenticates the requester; viewing another user's profile returns the standard (non-Pro) match list depth regardless of the viewer's subscription.

### Fixed
- Previously, stripped question payloads could leak to free clients through the nested `detail_snapshot` field. Questions are now stripped server-side at every level before the response is sent.

## [0.3.3.0] - 2026-04-13

### Changed
- **Share buttons now open the native iOS/Android share sheet** instead of the browser's Web Share fallback, so duel, online 1v1, and Battle Royale invites flow through the OS share UI users expect.
- **Invite messages now include a tap-to-open deep link plus a copy-paste code**, so recipients can either tap the link (if installed) or paste the code into the app.

### Fixed
- Sharing no longer dumps the invite text into the clipboard when the user cancels the share sheet.
- Recipients no longer see the invite link appear twice in WhatsApp/iMessage previews.

### Added
- `stepovr://` URL scheme registered on iOS and Android. Tapping `stepovr://duel/CODE`, `stepovr://game/CODE`, `stepovr://br/CODE`, or `stepovr://invite` opens the app and routes to the matching screen.

## [0.3.2.0] - 2026-04-13

### Changed
- **Consistent back button across all screens** — lobbies (Online 1v1, Duel, Battle Royale), Notifications, Terms, Privacy, and Match Details now share a single header component with identical styling, touch-target size, and icon rendering.
- **Duel lobby now has a back button** — previously the only lobby without one.

### Fixed
- Online 1v1 lobby back arrow now renders correctly (previously the arrow icon was invisible due to a font-subset mismatch).
- Bottom navigation now auto-hides during active gameplay across Solo Ranked, Blitz, Mayhem, and Daily — preventing accidental taps that could abort a timed question. Previously only Logo Quiz had this behavior.

## [0.3.1.0] - 2026-04-12

### Changed
- **Online 1v1 lobby redesign** — rebuilt to match the premium lobby pattern used across the app. New hero image, atmospheric spotlight lighting, glass-surface active-game cards, and a bottom sheet for Create / Random Opponent / Join-by-Code actions.
- Restored back button in the top nav
- Active-game cards now show turn status with clearer color-coded badges (Your Turn / Their Turn / Waiting / Queued)

### Added
- Empty state on the online lobby when you have no active games
- Dedicated `/online-mode.png` hero asset (decoupled from the duel image)

### Fixed
- Long opponent usernames now truncate with ellipsis instead of breaking the card layout
- Bottom sheet is now keyboard-accessible: Escape dismisses, focus is trapped inside while open, and focus returns to the trigger on close
- All contrast ratios now meet or exceed WCAG AA (most AAA)
- Reverted an over-broad `.gitignore` rule (`docs/*`) that would have excluded project documentation

## [0.3.0.0] - 2026-04-12

### Added
- **XP & Leveling system** — earn XP on every correct and wrong answer, streak bonuses up to +30 for 15+ consecutive correct, +50 on duel wins, +75 on Battle Royale wins, +20 on Solo session completion, +15 on Blitz round completion, and +25 for your daily streak. Level up with an animated celebration overlay.
- Level badge in the top-nav next to Solo/Logo/W-L chips
- XP progress bar on the profile page showing progress to next level and total XP earned
- Floating "+XP" gain feedback in Solo mode (with separate styling for streak bonuses)
- `profiles.xp` and `profiles.level` columns, plus new `xp_history` audit table
- Server-side `award_xp` RPC with atomic row-lock, search_path hardening, and service-role-only execute

### Changed
- `updateDailyStreak` now centrally awards the daily-streak XP once per day across all game modes (not just Solo)
- Solo and Mayhem sessions track a dedicated `consecutiveCorrect` counter for accurate streak bonuses (resets on wrong/timeout)

## [0.2.0.0] - 2026-04-09

### Added
- **Online 2-Player Board Game** — play the full 7x5 board game remotely with a friend via invite code, with live spectating of your opponent's turn including wrong attempts and Top 5 slot fills in real-time
- Backend OnlineGameService with full game lifecycle: create, join, ready-up, select question, answer, Top 5 guessing, 50-50 lifeline, and turn timeout cron
- REST API at /api/online-games with 12 endpoints (all auth-guarded)
- Supabase Realtime subscriptions for live opponent state sync
- Spectating view: see opponent's question, wrong answer attempts, and Top 5 progress as they play
- CAS-guarded game mutations to prevent race conditions (join, answer, ready-up, continue)
- Turn timeout cron (2-minute turns, 5-minute check interval with Redis lock)
- ELO ranking legend overlay on leaderboard page, auto-shown on first visit
- Force-update banner system with soft and hard update modes
- Wrong-shake animation on incorrect answers across all game modes

### Changed
- LLM model names moved from hardcoded constants to environment-configurable properties
- Logo quiz header and news mode UX improvements

### Fixed
- Replaced test AdMob App ID with production credentials to fix crash on launch
- Top 5 meta data stripped from spectating player's view to prevent answer leaking
- Race condition in continueToBoard where both players clearing result simultaneously could cause one to miss it

## [0.1.1.0] - 2026-04-08

### Added
- Tablet layout support up to 1200px with 3-tier responsive system
- Global `:focus-visible` and `prefers-reduced-motion` baselines for all interactive elements
- 39 tag color tokens extracted to design token system

### Changed
- Home page mode cards: 2-col grid (tablet), 3-col grid (large tablet)
- Game question options: 2-col grid on tablet
- Battle hero title: per-character wave → staggered entrance + ambient glow
- Background drift: GPU-friendly transform (was animating layout properties)
- Tag color variants use shared tokens (was 70+ hard-coded hex values)
- Fluid typography via clamp() on hero and 2-player titles
- Default tag text contrast bumped to ~5:1 ratio

### Fixed
- Mode card overlays and duel active game row now keyboard-accessible (div → button)
- Duplicate aria-label removed from battle-hero title
- Section header and mode-card-container now have visible focus indicators

## [0.1.0.0] - 2026-04-08

### Changed
- Redesigned ELO system with 7 tiers (Iron/Bronze/Silver/Gold/Platinum/Diamond/Challenger) using expanding tier gaps for gradual progression
- Added EXPERT difficulty level for 1800+ ELO players with 20s time limit and elite-level questions
- Updated K-factor bands to 40/32/24/16 aligned with 4 difficulty zones (EASY/MEDIUM/HARD/EXPERT)
- Raised ELO floor from 100 to 500 so players can't fall into an unrecoverable hole
- Shortened provisional multiplier period (1.5x for first 30 questions, 1.25x for 30-99, settled at 100+)
- Aligned bot skill thresholds to the 7-tier system (0.20-0.70 range)
- Aligned minority scale and difficulty ranges to new ELO breakpoints
- Updated frontend tier display with Platinum tier and new thresholds (500/750/1000/1300/1650/2000/2400)

### Added
- New ELO tier achievements (Bronze 750, Silver 1000, Gold 1300, Platinum 1650, Challenger 2400)
- EXPERT difficulty scoring threshold in question difficulty scorer (raw score 0.62+)
- ELO service unit tests (12 tests covering difficulty mapping, K-factors, provisional multiplier, floor)
- ELO floor migration bumping all existing players below 500 to the new floor
