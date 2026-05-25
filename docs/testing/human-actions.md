# Human Actions — Cross-Cutting Follow-Ups

> A living registry of items that **only you can do** because they touch external systems (Supabase dashboard, Railway/Vercel/App Store consoles, GitHub repo settings) or require product/policy/account decisions.
>
> The duel-mode tracker that used to live at this path has moved to [`duel-mode-actions.md`](./duel-mode-actions.md). This file is the wider app-level one.
>
> Maintained by Claude. Last audit: 2026-05-25 (post-PR #264 merge).

---

## Priority 1 — Supabase security advisor blockers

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

### P2-3. Wire Sentry (the deferred scaffolding from `docs/sentry-setup.md`)

That doc has been parked since at least 2026-04-20. Step-by-step is already written; the blocker is purely that you need to:
1. Create a Sentry account + two projects (`stepovr-backend`, `stepovr-frontend`).
2. Add `SENTRY_DSN` (backend) and `SENTRY_DSN_FRONTEND` (frontend) env vars on Railway + Vercel respectively.
3. `npm install --save @sentry/nestjs @sentry/profiling-node` in backend.
4. `npm install --save @sentry/angular` in frontend.
5. Follow the wiring in `docs/sentry-setup.md`.

**Cost**: free tier covers 5K errors/month.

### P2-4. Vercel `live: false` — re-verified, production URL is publicly accessible

Re-verified 2026-05-25: `https://football-quizball.vercel.app/` returns **HTTP 200** to unauthenticated users, and `latestDeployment.readyState = READY` (no longer CANCELED). The `live: false` flag in the project metadata is cosmetic / tied to a "Production Domain" verification step and does not gate public access. **No action required** unless you want the dashboard to show green — in which case: Vercel dashboard → Project → Settings → Domains → set `football-quizball.vercel.app` as the verified production domain.

### P2-6. GitHub Actions secrets — needed only when starting P4-2

`gh api repos/mnkprs/football-quizball/actions/{secrets,variables}` returns `{"total_count": 0}` for both. No workflow currently references `secrets.*` or `vars.*`. Backend/frontend CI is pure npm + mocked tests, so this is fine for the current `ci.yml` — but E2E expansion (P4-2) cannot start without these secrets.

**Required for P4-2 (E2E matchmaking handshake) — see `duel-mode-actions.md#B1`–`#B2` for the full procedure**:

| Secret | Source | Purpose |
|---|---|---|
| `E2E_HOST_EMAIL` | created in B1 (Supabase Auth) | host-player login fixture |
| `E2E_HOST_PASSWORD` | set in B1 | ^ |
| `E2E_GUEST_EMAIL` | created in B1 | guest-player login fixture |
| `E2E_GUEST_PASSWORD` | set in B1 | ^ |
| `SUPABASE_URL` | existing project URL | needed by `frontend/e2e/fixtures/auth.ts` (B4) |
| `SUPABASE_ANON_KEY` | existing publishable key | ^ |

**Action**: Repo Settings → Secrets and variables → Actions → New repository secret. Mirror them in a gitignored `.env.test` for local runs. **Do not start B2 until B1 is done** (the secrets are useless without the Supabase users).

**Optional future secrets** (only if you take the related P-item):
- `SENTRY_AUTH_TOKEN` + `SENTRY_DSN_BACKEND` / `SENTRY_DSN_FRONTEND` — if P2-3 happens.

**Don't add**: `RAILWAY_TOKEN`, `VERCEL_TOKEN`, `FIREBASE_SERVICE_ACCOUNT_JSON` (all handled outside Actions).

---

## Priority 3 — Firebase / mobile

### P3-1. Decide whether to consolidate the two Firebase projects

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

### P4-2. Step 5 E2E matchmaking handshake (Supabase test users + fixtures + scenarios + CI wiring)
The full B1–B7 sequence from `duel-mode-actions.md#B`. 4–8 hours, multi-session. Blocked on user creating two test users in Supabase Auth (B1) and adding the six secrets from P2-6.

---

## Autonomy audit (2026-05-25)

For each open item, what Claude can do vs what still needs you:

| Item | Claude can do | Still needs you | Notes |
|---|---|---|---|
| **P1-4** Enable HIBP leaked-password protection | ❌ | Manual toggle in Supabase Auth settings | No MCP for this auth config |
| **P1-5** Move `vector` / `pg_trgm` to `extensions` schema | Migration + apply | Authorize apply | Doc says defer — low priority |
| **P1-6** Switch Supabase Auth DB connections to percentage | ❌ | Supabase dashboard → Auth → DB connections | No MCP exposes this setting |
| **P2-3** Wire Sentry | Install packages + wire the code per `docs/sentry-setup.md` | Create Sentry org/projects + add DSN env vars on Railway/Vercel | Half + half |
| **P2-4** Vercel `live: false` | ✅ Re-verified — production URL returns HTTP 200; flag is cosmetic | Optional dashboard tidy-up | |
| **P3-1** Firebase project consolidation decision | ❌ | Product/policy call only you can make | |
| **P3-2** Add Crashlytics SDK to Capacitor | Code + plugin wiring | Build + verify events on device | |
| **P3-3** Register Android release SHA-256 | ❌ | Needs the release keystore | |
| **P3-4** Verify `FIREBASE_SERVICE_ACCOUNT_JSON` content on Railway | ❌ | Value is masked from MCP | |
| **P3-5** App Store / Play Store launch checklist | ❌ | External accounts + multi-week work | |
| **P4-2** E2E B1–B7 sequence | B4 (auth fixture), B5 (cleanup helper), B6 (scenarios), B7 (CI yaml) | B1 (Supabase users), B2 (set the 6 GH secrets from P2-6), B3 if you pick Option 2 | |

---

## Recently closed (kept for one more audit, then prune)

- **P0-1** GameModule DI bug — fixed in PR #235, production deploys healthy. Closed 2026-05-24.
- **P0-2** AchievementsModule DI bug — fixed in PR #264 (merged 2026-05-25 13:57 UTC). `/api/health` returns 200. Closed 2026-05-25.
- **P1-1** Supabase security migrations (drop `_phase2c_id_remapping`, revoke `get_user_id_by_email`) — applied via MCP 2026-05-24, advisor ERROR count 1→0.
- **P1-2** `storage.avatars` listing locked to authenticated — `apply_migration lock_avatars_listing_to_authenticated` 2026-05-25. Advisor `public_bucket_allows_listing` resolved.
- **P1-3** Revoke EXECUTE on the 54 SECURITY DEFINER RPCs — `apply_migration revoke_anon_security_definer_execute` 2026-05-25. Advisor `anon_security_definer_function_executable` 54→0 and `authenticated_security_definer_function_executable` 54→0. Triage in `docs/testing/p1-3-security-definer-triage.md`.
- **P2-1** `MAX_WORKERS=4` on Railway — set via Railway MCP, picked up on the PR #264 redeploy.
- **P2-2** `sleepApplication=false` on Railway — set via Railway MCP, picked up on the PR #264 redeploy.
- **P2-5** Branch protection on `main` — ruleset 16825140 active with the four CI status checks required.
- **P4-1** Required CI status checks — closed by P2-5.

---

## Tracking

When you finish an item, either:
- Delete the section, or
- Replace its body with `Done YYYY-MM-DD: <PR / commit ref>`

When the file is mostly "Done", delete it. Add new items as you discover them.
