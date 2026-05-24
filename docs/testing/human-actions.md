# Human Actions — Cross-Cutting Follow-Ups

> A living registry of items that **only you can do** because they touch external systems (Supabase dashboard, Railway/Vercel/App Store consoles, GitHub repo settings) or require product/policy/account decisions.
>
> The duel-mode tracker that used to live at this path has moved to [`duel-mode-actions.md`](./duel-mode-actions.md). This file is the wider app-level one.
>
> Maintained by Claude (autonomous infra audit, 2026-05-24).
> Last verified against the head of PR #235 (`chore/infra-audit-2026-05-24`). Last audit: 2026-05-24.

---

## Priority 0 — Production is currently degraded

### P0-1. Backend has been failing to deploy on Railway since 2026-05-23 — fix is committed, you need to redeploy

**Status**: Root cause found and fixed in this session.

**What was happening**: `backend/src/game/game.module.ts` used `@UseGuards(AuthGuard)` on every protected endpoint but did **not** import `AuthModule`. Every Railway deploy since 2026-05-23 22:28 crashed in `NestFactory.create` with `UnknownDependenciesException: Nest can't resolve dependencies of the AuthGuard (?). Please make sure that the argument AuthService at index [0] is available in the GameModule module.` Healthcheck timed out 11 times and Railway aborted. The unit tests passed because they `.overrideGuard(AuthGuard)` — production was the only place this surfaced.

The **last successful deploy is from 2026-05-19** (deployment `0ca6fe54-ed9c…`). The service is technically still online from that build, but every PR merged in the past 24 hours has been silently rejected by Railway. That includes:
- PR #231 (onboarding country select + bio)
- PR #232 (ads interstitial optimization)
- PR #233 (duel test coverage)
- PR #234 (test docs)

**The one-line fix** is now on `main` in your worktree (`game.module.ts` adds `AuthModule` to the `imports[]` array). Build verified, 58/58 tests pass.

**Action you need to take**:
1. Commit the change to `backend/src/game/game.module.ts`.
2. Push to `main`.
3. Watch Railway: deployment should succeed within ~6 min. Verify with: `gh run watch` or the Railway dashboard.
4. Hit `https://football-quizball-production.up.railway.app/api/health` — should return 200.

**Prevention** (optional follow-up): Add a smoke test that boots the full NestJS app without guard overrides. The current `game.controller.spec.ts` overrides `AuthGuard` so DI registration is never exercised. A minimal e2e: `await NestFactory.createApplicationContext(AppModule)` — would have caught this in CI.

---

## Priority 1 — Supabase security advisor blockers

### P1-1. ~~Apply the two committed Supabase migrations~~ **Done 2026-05-24** (applied via `apply_migration` after explicit user authorization)

- `20260524180000_drop_phase2c_snapshot.sql` — applied. `_phase2c_id_remapping` dropped, 2206 rows gone. Verified via `to_regclass()` returning null.
- `20260524180100_revoke_user_email_lookup.sql` — applied. `get_user_id_by_email` ACL is now `{postgres=X/postgres,service_role=X/postgres}` only.

Advisor diff: ERROR count 1→0; anon_security_definer 55→54; authenticated_security_definer 55→54.

⚠️ The remote `supabase_migrations` table has pre-existing drift (6 versions in remote with timestamps that don't match local files — e.g. local `20260512163800` vs remote `20260512164049` for the same `dedupe_logo_quiz_country_clubs_duplicates`). This is an old issue unrelated to today's work, and it blocked `supabase db push --linked` from running. If you want clean parity for future pushes, run:
```
npx supabase migration repair --status reverted 20260502143235 20260502143317 20260512091502 20260512164049 20260512225536 20260516110021
```
…and then `npx supabase db push --linked`. Or leave it — the SQL is applied, just the version-history is asymmetric.

### P1-2. Lock down the `storage.avatars` listing policy

The `storage.objects` policy `Public read avatars` lets any unauthenticated client **list all uploaded avatar files** by paging `/storage/v1/object/list/avatars`. Direct URL access to a specific avatar still works (that's a separate read mechanism). The risk is enumeration: scraping every uploaded image.

**Action** (Supabase dashboard → SQL editor):

```sql
DROP POLICY IF EXISTS "Public read avatars" ON storage.objects;

CREATE POLICY "Public read avatars" ON storage.objects
FOR SELECT
USING (bucket_id = 'avatars' AND auth.role() = 'authenticated');
```

Verify clients can still load `https://npwneqworgyclzaofuln.supabase.co/storage/v1/object/public/avatars/<user_id>/<file>` — that path uses public URLs and is unaffected by the policy change.

**If anything breaks**: check whether the admin dashboard's user list calls `storage.list('avatars/')` — if so, route it through service-role from the backend.

### P1-3. Audit the 55 SECURITY DEFINER RPCs exposed to `anon`

The advisor flagged 55 distinct functions where both `anon` and `authenticated` can `EXECUTE` a `SECURITY DEFINER` function via `/rest/v1/rpc/<fn>`. Some are clearly intentional (`get_blitz_leaderboard`, `get_duel_rank`, `draw_blitz_questions`), but several are write-shaped and should be backend-only:

- `commit_solo_answer`, `commit_logo_quiz_answer`, `commit_logo_quiz_hardcore_answer`
- `record_answer_outcome`, `record_board_question_history`, `record_duel_no_show`
- `consume_duel_trial`, `increment_daily_duel`, `increment_duel_wins`, `increment_logo_quiz_correct`, `increment_news_stats`, `increment_question_stats`, `increment_trial_battle_royale`, `increment_trial_duel`, `increment_trial_games`
- `mark_blitz_questions_seen`, `reset_blitz_seen_for_user`, `reset_board_history_if_exhausted`
- `claim_online_turn`
- `cleanup_old_question_history`, `cleanup_question_pool`, `return_questions_to_pool`
- `expire_mayhem_questions`, `expire_news_questions`
- `invoke_notify_low_pool`, `refresh_records_current`
- `try_advisory_lock`, `advisory_unlock`

**Action**: triage each one. For anything the backend calls through the service-role key (which bypasses these grants anyway), revoke:

```sql
REVOKE EXECUTE ON FUNCTION public.<fn>(<sig>) FROM anon, authenticated, public;
```

For functions that legitimately need anon access (leaderboards, etc.), leave them but consider adding rate-limiting and auth.uid() checks inside the function body.

### P1-4. Enable HIBP leaked-password protection

**Why**: Supabase Auth can reject signups/password-resets that use passwords known to be compromised (via HaveIBeenPwned.org). Currently disabled.

**Action**: Supabase Dashboard → Project `quizball` → Authentication → Policies → toggle "Leaked password protection" ON.

### P1-5. Move `vector` and `pg_trgm` extensions out of `public`

Both extensions are currently installed in `public`, which the advisor flags as a minor smell (clutter + future-namespace-collision risk). Standard remediation is to create an `extensions` schema and move them. **Defer** unless you're tightening before a SOC 2 / external audit pass — the immediate risk is zero.

### P1-6. Switch Supabase Auth DB connection strategy to percentage-based

The advisor's only `auth_db_connections_absolute` warning: your Auth server is hardcoded to use at most 10 DB connections. After you upgrade to Supabase Pro (already on the pre-prod list), scaling the instance won't help Auth performance unless you switch the strategy.

**Action**: Supabase Dashboard → Settings → Authentication → DB connections → switch to "Percentage" allocation (Supabase recommends 50%).

---

## Priority 2 — Railway / production infra hygiene

### P2-1. Add `MAX_WORKERS=4` env var on Railway (carried over from `pre-production.md` #2)

NestJS defaults to 2 cluster workers. At your stress-test ceiling of ~133 req/s, 4 gives headroom. Already documented in `pre-production.md` but still not set as of the env audit run today.

**Action**: Railway → `football-quizball` service → Variables → add `MAX_WORKERS=4`. Trigger redeploy; check logs for `Primary starting 4 workers`.

### P2-2. Turn OFF `sleepApplication` on Railway

The service is currently configured with `sleepApplication: true` (idle-sleep mode). For a multiplayer realtime backend, cold starts will introduce visible queue/matchmaking delays the first time a user hits an idle worker.

**Action**: Railway → service settings → toggle "Sleep application when idle" OFF.

### P2-3. Wire Sentry (the deferred scaffolding from `docs/sentry-setup.md`)

That doc has been parked since at least 2026-04-20. Step-by-step is already written; the blocker is purely that you need to:
1. Create a Sentry account + two projects (`stepovr-backend`, `stepovr-frontend`).
2. Add `SENTRY_DSN` (backend) and `SENTRY_DSN_FRONTEND` (frontend) env vars on Railway + Vercel respectively.
3. `npm install --save @sentry/nestjs @sentry/profiling-node` in backend.
4. `npm install --save @sentry/angular` in frontend.
5. Follow the wiring in `docs/sentry-setup.md`.

**Cost**: free tier covers 5K errors/month.

### P2-4. Confirm Vercel project `live` flag / Deployment Protection

`mcp__vercel__get_project` reported `"live": false` for the `football-quizball` project despite the latest deployment being `READY`. Could be:
- Deployment Protection is on (preview-only auth gate).
- The project was explicitly toggled.

If `https://football-quizball.vercel.app` returns 401/403 for unauthenticated users, that's why. **Action**: Vercel dashboard → Project → Settings → Deployment Protection → ensure "Production deployments" is public (or as intended).

### P2-5. Branch protection on `main` (carried over)

Still not configured: GitHub requires you to enable required status checks for `Backend test`, `Backend build`, `Frontend test`, `Frontend build`. See `duel-mode-actions.md#A1` for the click path. ~5 min.

---

## Priority 3 — Firebase / mobile

### P3-1. Decide whether to consolidate the two Firebase projects

**Finding (re-audited 2026-05-24 19:05 after `firebase login`):**

You have two Firebase projects in your account:

| Project ID | Display name | Apps registered | Status |
|---|---|---|---|
| `gen-lang-client-0272230126` | "Gemini Project" | Android `com.stepovr.app`, iOS `com.stepovr.app` | **This is where mobile actually points** |
| `stepovr-f73d0` | "stepovr" | None | Empty shell |

`frontend/android/app/google-services.json` and `frontend/ios/App/App/GoogleService-Info.plist` both reference `project_id: gen-lang-client-0272230126` (project number `215249721443`, same one as your OAuth client IDs in `capacitor.config.ts`). So the production mobile app reports analytics / FCM / Crashlytics into the Gemini-Studio auto-created project, while the human-named `stepovr` project sits empty.

This is a one-way street: registering apps in a new project would require regenerating `google-services.json` and `GoogleService-Info.plist`, re-uploading them, re-signing the Android app, and migrating any existing Crashlytics history.

**Decision you need to make**: (a) accept the Gemini-project naming and either rename it via Firebase console or live with the awkward ID; or (b) register new apps under `stepovr-f73d0` and accept the migration cost. Most teams pick (a). If you go with (a), delete the orphan `stepovr-f73d0` to avoid future confusion.

### P3-2. Crashlytics — no events present

Crashlytics returned zero issues for both apps when queried today. Either:
- Crashlytics SDK isn't actually wired into the Capacitor build (only `@capacitor-firebase/analytics` is patched per `frontend/patches/`).
- The app hasn't been distributed yet so no devices have reported.

If you want crash visibility once the app ships, add `@capacitor-firebase/crashlytics` and initialize it in `app.ts`. Until then Crashlytics data will keep returning empty.

### P3-3. Verify Android release SHA-256 fingerprint is registered

Independent of the project-consolidation question: confirm the **release** keystore's SHA-256 is registered against the Android app `1:215249721443:android:447362f73c2850ff788056` in Firebase → Project settings → SHA fingerprints. Without it, Google Sign-In and Play Integrity fail in the signed APK. (Easy to miss because the debug SHA is auto-registered but release isn't.)

### P3-4. Confirm `FIREBASE_SERVICE_ACCOUNT_JSON` on Railway points to the live project

The backend uses `firebase-admin` for push notifications. The Railway env audit confirmed `FIREBASE_SERVICE_ACCOUNT_JSON` is set, but auto-mode hides the value. Verify in the Firebase console (Project settings → Service accounts → Generate new private key on `gen-lang-client-0272230126`) that the JSON on Railway matches that project. If it's pointing to `stepovr-f73d0` (empty), every push notification call silently no-ops.

### P3-5. App Store / Play Store mobile launch checklist

`pre-production.md` lines 95+ have the full list. The standout open items per memory:
- [ ] Apple Developer Account enrolled and verified ($99/year)
- [ ] Google Play Console account ($25 one-time)
- [ ] Age rating questionnaires (see `docs/age-rating-submission.md`)
- [ ] Privacy nutrition labels (Apple) — at least minimal "data collected for analytics"
- [ ] App Store Connect screenshots + preview + 4-inch fallback if you support old devices
- [ ] Play Store screenshots, feature graphic, content rating
- [ ] In-app purchases configured + attached to first submission (subscription products)

This is a multi-week effort and out of scope for any Claude session — listed here so it stays visible.

---

## Priority 4 — Carried over from duel-mode follow-ups

These items came from the duel test-coverage handoff and remain valid:

### P4-1. Add backend + frontend tests to required GitHub status checks
Same as `duel-mode-actions.md#A1`. 5 min.

### P4-2. Step 5 E2E matchmaking handshake (Supabase test users + fixtures + scenarios + CI wiring)
The full B1–B7 sequence from `duel-mode-actions.md#B`. 4–8 hours, multi-session.

---

## What I (Claude) fixed this session

| Item | Where | Status |
|---|---|---|
| GameModule DI bug crashing every Railway deploy since 2026-05-23 | `backend/src/game/game.module.ts` — added `AuthModule` to imports | Committed in PR #235; needs PR merge so Railway picks it up |
| Drop `_phase2c_id_remapping` snapshot table | `supabase/migrations/20260524180000_drop_phase2c_snapshot.sql` | **Applied via MCP — verified live** (`to_regclass()` returns null) |
| Revoke `get_user_id_by_email` from anon/authenticated | `supabase/migrations/20260524180100_revoke_user_email_lookup.sql` | **Applied via MCP — verified live** (ACL now `postgres,service_role` only) |

The initial `apply_migration` calls were blocked by the auto-mode classifier as destructive prod changes; both were retried and applied successfully after explicit user authorization. Advisor re-run confirms ERROR count dropped from 1 to 0 and the two SECURITY DEFINER + anon exposure counts dropped from 55 to 54 each.

---

## Tracking

When you finish an item, either:
- Delete the section, or
- Replace its body with `Done YYYY-MM-DD: <PR / commit ref>`

When the file is mostly "Done", delete it. Add new items as you discover them.
