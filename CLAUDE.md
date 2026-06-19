# CLAUDE.md — football-quizball (StepOvr)

Football trivia + logo-quiz app. **Angular 20** (`frontend/`, Capacitor native iOS/Android, Vitest) + **NestJS** (`backend/`, Jest) + **Supabase** (Postgres, `supabase/migrations/`). Backend deploys on Railway; frontend on Vercel + the native shells.

---

## Monetization model (current reality)

The app is **"$4.99 one-time unlock OR ads"** — there is **no active subscription**. `frontend/src/app/core/iap.service.ts` registers exactly one product, `stepovr_pro_lifetime_v2` (a $4.99 non-consumable, launch-anchored at $9.99). Older docs that mention a `$2.99/mo` subscription are **stale**.

- **Pro** (one-time $4.99): ad-free, unlimited duels, full 1,000+ logo pool, etc.
- **Free**: ads + capped free logo pool (100 easiest by ELO) + 1 duel/day.

## Ad system (`frontend/src/app/core/ad.service.ts`)

AdMob via `@capacitor-community/admob` v8. All formats gate on `pro.isPro()` (Pro = no ads), first session (ad-free), native platform, and SDK init. Ad-unit IDs live in `frontend/src/environments/environment*.ts` (`admobInterstitial*`, `admobRewarded*`, `admobBanner*`). Test creatives are used in dev / when a platform prod-ID is missing / via the hidden debug panel's force-test-ads toggle.

| Format | Where | Notes |
|---|---|---|
| **Interstitial** | every 3rd answer + game end (`onAnswerSubmitted` / `onGameEnd`) | throttled 30s, max 4/session |
| **Banner** | end screens (solo/duel/logo-quiz `finished` phase) | adaptive, BOTTOM_CENTER. `showEndScreenBanner()`/`hideBanner()`. **Native overlay, not DOM** — every show is paired with a hide on play-again / nav / `ngOnDestroy`. Toggles `body.stepovr-has-end-banner` so the shared `endscreen-scoreboard` reserves bottom space. |
| **Rewarded** | the shared upgrade modal (`shared/upgrade-modal/`) | `showRewardedAd(trigger, { ssvUserId? })`. Reward granted only when it returns `true` (fully watched). |

### Rewarded rewards (two flows, different trust models)

Both surface as a "Watch an ad for…" CTA in `upgrade-modal` (context-driven via `pro.triggerContext`: `'logo'` | `'duel'`):

- **+10 logos (`logo_unlock_more`, context `'logo'`)** — *client-trust*. Logos are content, not a limited resource. Frontend calls `POST /api/logo-quiz/grant-bonus-logos` (auth + rate-limited). Backend: `grant_bonus_logos` RPC bumps `profiles.logo_bonus_count` (cumulative, capped 1000); `LogoQuizService.getQuestion` widens the free pool to `get_free_logo_cutoff(100 + bonus)`, with a clamp so a null cutoff never removes the cap (no "free Pro logos"). Since `20260702000000_logo_bonus_showcase.sql`, `grant_bonus_logos` ALSO returns the **newly-unlocked logos** (`{ bonus_logos, unlocked[] }`, the next-N-easiest band computed atomically); the modal hands them to `LogoShowcaseService` and `LogoQuizComponent` auto-launches a one-shot **UNRANKED** showcase of exactly those logos (`startShowcaseSession` → no ELO/streak/StepOvr-points/XP/achievements; the `endSession` `!showcaseMode()` guard enforces this — critical because `updateDailyStreak` auto-claims points on play). The pool-widening is unchanged, so the bonus logos still stay ELO-eligible in ranked solo.
- **+1 duel (`duel_extra_game`, context `'duel'`)** — *server-verified (SSV)*. A duel is server-enforced/competitive, so a client-trust grant would reintroduce the quota bypass. The frontend passes `ssv.userId`; the credit is applied **only** by AdMob's signed callback → `GET /api/ads/ssv/duel` (`backend/src/ads/`), which verifies the ECDSA signature against Google's verifier keys, dedups on `transaction_id` (`duel_ad_grants` table), and bumps a **today-only, capped-at-+1/day** `profiles.daily_duel_bonus` folded into `check_duel_quota`/`consume_duel_trial`/`increment_daily_duel` (extra ads the same day still record a dedup row but never raise the bonus past 1). **There is no client-callable duel-grant endpoint** — do not add one. SSV is async, so the modal polls `/subscription/status` briefly after the ad.

## Manual / operational steps (not done automatically)

1. **Apply the migrations** before deploying the backend: `20260624000000_logo_ad_bonus.sql`, `20260624000001_duel_ad_bonus_ssv.sql`, `20260630000000_stepovr_points.sql` (StepOvr Points: `stepovr_points` column + `user_quiz_unlocks` table + `award_stepovr_points`/`spend_points_unlock_quiz` RPCs), and `20260701000000_streak_claim_reward.sql` (`last_streak_claim_date` column + `claim_daily_streak_reward` RPC — the daily Points reward is now **claimed** via `POST /api/streak/claim`, not auto-granted in `updateDailyStreak`; XP still auto-grants on play), and `20260702000000_logo_bonus_showcase.sql` (drops/recreates `grant_bonus_logos` → returns `jsonb { bonus_logos, unlocked[] }` for the bonus-logo showcase; **return-type change, so it DROPs the old `(uuid, integer)` signature first** — apply before/with the backend that calls it with the new 3-arg `p_base_pool_size`). ⚠️ `getProfile` selects `logo_bonus_count` **and** `stepovr_points` — if the backend ships before that migration runs, **every profile read breaks**. (`last_streak_claim_date` is deliberately NOT in `getProfile`, so the claim migration lagging only disables claiming, not profile loads.) Migrate first/together.
2. **Configure AdMob SSV callback URL** on the rewarded ad unit (both iOS `…/8084587342` and Android `…/7729899558`) → Server-side verification:
   `https://football-quizball-production.up.railway.app/api/ads/ssv/duel`
   Without this, the +1-duel reward plays the ad but never credits.
3. **Set `ADMOB_DUEL_AD_UNITS`** (backend env, comma-separated) to the duel rewarded `ad_unit` value(s). AdMob's SSV verifier keys are **global across all advertisers**, so a valid signature proves Google signed the callback, not that it came from *our* ad unit — without this allowlist another AdMob account could mint duels for arbitrary users (security finding C-1). It's **opt-in**: unset → grants still work but log a warning; set it before scaling. Confirm the exact `ad_unit` string from a real callback log first (format may be the numeric id or full `ca-app-pub-…/…`).
4. **Banner ad-unit IDs**: iOS `…/8618727786`, Android `…/8197336240` (both in `environment.prod.ts`).

## Gotchas when editing

- **Supabase migrations**: every `SECURITY DEFINER` function MUST declare `SET search_path = public, pg_temp` (see `20260618000001_security_definer_search_path.sql`) — new functions aren't auto-patched.
- **`SupabaseService.getProfile`** selects an **explicit column list**, not `*`. New profile columns must be added there (and to the `Profile` interface + the dummy-user fallback) or they won't load.
- **Migration filenames** are sequential timestamps; new ones must sort after the current max (`ls supabase/migrations | tail`).
- **Tests**: frontend `npm test` (Vitest) from `frontend/`; backend `npx jest` from `backend/`. Backend `tsconfig.json` includes specs/scripts (pre-existing errors there); use `tsconfig.build.json` for a clean production typecheck.
- Component specs that inject `AdService` must stub `showEndScreenBanner`/`hideBanner` (and the other ad methods).

---

## Temporary event-quiz modes (UCL 2026, Mundial 2026, …)

Limited-time trivia modes riding a just-finished tournament. **The questions live in `question_pool`** (under an existing category, e.g. `HISTORY`) tagged with `competition_id` + `event_year` + a `generation_version` marker, so **general modes (solo/duel/blitz) draw them** AND the dedicated mode serves the themed set **read-only** via `GET /api/event-quiz/:key` (`EventQuizService`, a pure SELECT that never touches `used`, so it can't dead-end or disturb the rotation). Gameplay lives in the reusable engine `frontend/src/app/features/event-quiz/` (`<app-event-quiz [config]>`), reusing the canonical `<so-question-chrome>` + `<app-game-question hostsChrome>` so timer/reveal/particles match solo. MCQ is stored the pool way: `correct_answer` + `wrong_choices[3]` (NOT an `options` array). **No Vertex** — curated questions are inserted as-is; `embedding` stays NULL.

**Add a new event** (e.g. Mundial 2026):
1. **Questions** — produce the curated, web-verified set (NOT via Vertex) at `backend/seed-data/event-quiz/<key>.json` (`{ id, question_text, options[4], correct_answer, explanation, difficulty }`).
2. **Register + seed** — add an `EVENT_QUIZZES` entry in `backend/src/event-quiz/event-quiz.registry.ts` (`category`, `competitionType`, `competitionId`, `eventYear`, `generationVersion`), then `npm run event-quiz:gen-migration <key>` and apply the generated `supabase/migrations/*_seed_<key>_pool.sql` (idempotent via the marker; the `question_pool_enforce_jsonb_shape` trigger strips extra keys).
3. **Wire the dedicated mode** — copy `features/ucl-2026/`: a config (`questionsUrl: \`${environment.apiUrl}/api/event-quiz/<key>\``) + a thin wrapper (**`host: { style: 'display: contents' }`** keeps the engine host in the shell flex chain) + a lazy route in `app.routes.ts` + **one entry in the themed-quiz catalog** (`features/quizzes/themed-quizzes.ts`) — that single entry surfaces it on both the home **Football Quizzes** section (capped preview) and the **/quizzes** "See all" page. No `home.html`/`home.ts` edits.

**Teardown** = `DELETE FROM question_pool WHERE generation_version = '<marker>';` + delete the registry entry + `seed-data/event-quiz/<key>.json` + the wrapper folder + hero image + route + its `themed-quizzes.ts` catalog entry. The shared engine + endpoint stay.

> The Vertex web-search generator (`backend/scripts/generate-event-quiz.ts` + `event-quiz.config.ts` `EVENTS`) and the `verify-event-quiz` workflow remain as an OPTIONAL way to draft/verify a question set, but the runtime source of truth is now the DB, not a static JSON.
