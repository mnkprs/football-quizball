# Test Build Release Runbook

> What to do after `npm run cap:sync` finishes, to produce a test build of the
> iOS and Android apps and ship it to TestFlight / Play Console Internal Testing.
>
> Scope: **test phase only** (TestFlight Internal/External, Play Internal
> Testing track). Production / public store releases are out of scope.

> 🤖 **Automation (2026-08):** §§1–2 (version bumps) and §4 (Android AAB +
> Play upload) are now fastlane lanes — `fastlane bump marketing:X.Y.Z` and
> `fastlane android beta` from `frontend/`. See `frontend/fastlane/SETUP.md`.
> The manual steps below remain valid as the fallback / reference path.
> iOS §3 (Xcode Cloud) is unchanged.

---

## 0. Mental model — the three version fields

This repo has **five version surfaces**, driven from **two canonical files**
(`/MARKETING_VERSION` and `/VERSION`). They are not auto-bumped by `cap:sync`.
Knowing what each one is for prevents the "iOS and Android show different
versions in the store" trap.

> **Never read current values out of this table — run the lane.**
> `cd frontend && fastlane verify_versions` prints the live state and fails
> loudly on any mismatch. A hardcoded value column in a runbook goes stale the
> first time someone bumps without editing the doc, and then it *invents* drift
> that isn't there. (That happened: this table sat at `2.2.2`/`2.3.2` long after
> the project had been re-versioned.) The **Expected relationship** column below
> is the durable part.

| Surface | File | Expected relationship | What it controls |
|---|---|---|---|
| **Marketing version (canonical)** | `/MARKETING_VERSION` | source of truth for both stores | The single dotted-digit string `fastlane bump` / `verify_versions` propagate everywhere. |
| Internal build number | `/VERSION` | independent 4-segment counter; last segment bumped per build | Surfaced inside the app via `BUILD_INFO.buildNumber` (settings sheet footer). Read by `frontend/scripts/sync-build-info.js` during `prebuild`/`cap:sync`. |
| Android marketing version | `frontend/android/app/build.gradle` → `versionName` | **must equal** `/MARKETING_VERSION` | Shown in Play Store listing and "About" screens. |
| Android build number | `frontend/android/app/build.gradle` → `versionCode` | shared build number; **must strictly increase** per upload | Integer Play Console uses to order builds. |
| iOS marketing version | `project.pbxproj` → `MARKETING_VERSION` | **must equal** `/MARKETING_VERSION`, in *both* Debug + Release blocks | Shown in App Store listing. |
| iOS build number | `project.pbxproj` → `CURRENT_PROJECT_VERSION` | **must equal** Android `versionCode`, identical across configs | ⚠️ **Vestigial for TestFlight**: Xcode Cloud overrides it with its own run counter at archive time (which is why ASC shows 3xx while this file says something else). Kept in sync by `fastlane bump` for repo consistency only. |

`fastlane verify_versions` asserts every relationship in that column and runs
first on store uploads. `fastlane bump [marketing:X.Y.Z] [build:N]` is the only
supported way to change them — it validates the whole tree *before* mutating
anything, so a rejected bump never leaves a half-edited repo.

**State as of 2026-08-06** (illustrative — re-run the lane, don't trust this
line): marketing `1.0`, shared build number `320`, internal `/VERSION`
`0.10.1.3`, all surfaces in sync.

`frontend/package.json` also has a `version` field — that's an npm
artifact, not a store-facing number. Don't bother bumping it for releases.

---

## 1. Before `npm run cap:sync`

Bump the **repo-root `/VERSION`** file. This is the only "marketing-agnostic"
number that ships into the JS bundle so you can tell builds apart from inside
the app.

Conventions used so far: `MAJOR.MINOR.PATCH.BUILD` — bump the last segment for
every test build, the third for shipped fixes, etc.

```bash
# example: 0.10.1.1 -> 0.10.1.2
$EDITOR VERSION   # or: nano VERSION — or let `fastlane bump` do it (see banner)
```

Then run the sync:

```bash
cd frontend
npm run cap:sync
```

`cap:sync` will:
1. Regenerate `src/app/core/build-info.ts` from `/VERSION`.
2. Run `ng build --configuration production`.
3. Run `npx cap sync` to copy the bundle into `ios/App/App/public` and
   `android/app/src/main/assets/public`.
4. Patch `ios/App/Podfile` for the `CapacitorFirebaseAnalytics/Analytics`
   subspec workaround.
5. Run `pod install` in `ios/App`.

If `pod install` fails (CocoaPods version, signing, Ruby), fix that before
moving on — the Xcode archive step will fail otherwise.

---

## 2. Bump native version numbers

Do this **after** `cap:sync` but **before** opening the native IDEs. Both
stores reject re-uploads of the same build number, so you must bump on every
attempt.

### 2a. Android (`frontend/android/app/build.gradle`)

```gradle
defaultConfig {
    applicationId "..."
    versionCode 34          // was 33 — increment by 1
    versionName "2.3.3"     // re-sync release: bump from 2.2.2 to match iOS
    // ...
}
```

Rules:
- `versionCode` **must strictly increase** vs. any build ever uploaded to Play.
- `versionName` is a display string — keep it in sync with iOS `MARKETING_VERSION`.
- If you re-upload after a Play Console rejection without changing
  `versionCode`, Play will reject the upload. Bump even on re-uploads.

### 2b. iOS (`frontend/ios/App/App.xcodeproj/project.pbxproj`)

> Either edit `project.pbxproj` directly, or open the project in Xcode
> (`npx cap open ios` from `frontend/`) and set Version / Build in the App
> target → General tab. `fastlane bump` (see `frontend/fastlane/SETUP.md`)
> updates both occurrences automatically.

Open `frontend/ios/App/App.xcodeproj/project.pbxproj` and search for both keys.
**Each appears twice** (once for Debug, once for Release configuration) — you
must bump **both occurrences**.

```diff
- MARKETING_VERSION = 2.3.2;
+ MARKETING_VERSION = 2.3.3;
- CURRENT_PROJECT_VERSION = 29;
+ CURRENT_PROJECT_VERSION = 30;
```

Sanity check before committing:

```bash
# Should print 2 lines for each key
grep -nE 'MARKETING_VERSION|CURRENT_PROJECT_VERSION' \
  frontend/ios/App/App.xcodeproj/project.pbxproj
```

Both lines per key should show your new values. If only one line shows the new
value, you missed the second build configuration and the archive job will
build with the *old* version.

> 💡 Recommended convention: align iOS `CURRENT_PROJECT_VERSION` to the
> Android `versionCode`. One mental model for both stores.

---

## 3. iOS — Xcode Cloud → TestFlight

Xcode Cloud is **already wired up** in this repo (one-time Mac setup done).
The Mac runner reproduces the local `npm run cap:sync` pipeline via
`frontend/ios/App/ci_scripts/ci_post_clone.sh`:

| Step | What the runner does | Local equivalent |
|---|---|---|
| 1 | `npm ci` in `frontend/` (applies `patch-package` patches) | (postinstall) |
| 2 | `npm run build -- --configuration production` (auto-runs `prebuild` → `sync-build-info.js` → reads `/VERSION`) | `ng build` |
| 3 | `npx cap sync ios` | (inside `cap:sync`) |
| 4 | `sed` patch on `Podfile` → `CapacitorFirebaseAnalytics/Analytics` subspec | (inside `cap:sync`) |
| 5 | `pod install` in `ios/App/` | (inside `cap:sync`) |
| 6 | Xcode Cloud archives, signs, and uploads to TestFlight | (Xcode Organizer) |

> 💡 You do **not** need to run `npm run cap:sync` locally just for an iOS
> build — the runner does it. Run it locally only when you want to test the
> Angular build locally before burning Xcode Cloud minutes, or when you're
> *also* building Android in the same push (Android Studio packages whatever
> is in `android/app/src/main/assets/public` *as-is*, so for Android you do
> need a fresh local sync).

### 3a. Trigger a build (auto on push to `main`)

> ✏️ **Corrected 2026-08:** the "manual trigger only" claim that used to live
> here is stale. The Xcode Cloud **TestFlight** workflow has a Branch Changes
> start condition on `main` — every push auto-builds and uploads. A second
> **App Store** workflow also auto-builds (consider setting that one to
> manual: two workflows archiving every push doubles Xcode Cloud usage).
> **Start Build** in App Store Connect remains available for manual runs.

Also note: **Xcode Cloud stamps its own build number** (its run counter)
onto the archive — the `CURRENT_PROJECT_VERSION` you bump in Step 2b never
reaches TestFlight. Keep bumping it anyway (fastlane `verify_versions`
keeps the repo internally consistent), but when hunting a build in
TestFlight, go by the Cloud build number shown in the Xcode Cloud tab.

To kick off a build:

1. Push the version-bump commit to `main` (Steps 1–2 above + `git push`).
2. Open https://appstoreconnect.apple.com → your app → **Xcode Cloud** tab.
3. Pick your workflow → **Start Build** → confirm the source is `main`
   (or the branch you just pushed) → **Start**.
4. Watch the live log stream in the browser (~10–15 min for archive +
   upload).

> 💡 If you'd rather have pushes to `main` auto-trigger builds later (to
> save the manual click), edit the workflow in App Store Connect →
> Xcode Cloud → workflow → **Settings** → **Start Conditions** → add a
> **Branch Changes** condition for `main`. You can keep the manual button
> alongside the auto-trigger.

### 3b. What must be committed before pushing

The Mac runner only sees what's in the git push. Before pushing:

- [ ] `/VERSION` bumped (Step 1)
- [ ] `frontend/ios/App/App.xcodeproj/project.pbxproj` — both
      `MARKETING_VERSION` and `CURRENT_PROJECT_VERSION` bumped in **both**
      Debug + Release blocks (Step 2b)
- [ ] Any new Capacitor plugins must be in `package.json` (the runner runs
      `npm ci` — anything only in your local `node_modules` won't be on the
      Mac)
- [ ] No edits to `ci_post_clone.sh` itself unless you've tested them — a
      broken script silently produces an empty-webview .ipa

### 3c. Monitor + distribute

1. App Store Connect → **Xcode Cloud** → workflow run page. Live log streams
   to the browser (~10–15 min total).
2. On success, the archive appears in **TestFlight** → **iOS Builds** with
   status *Processing* (another 5–30 min on Apple's side).
3. Set **Export Compliance** once per `MARKETING_VERSION` ("Uses non-exempt
   encryption: No" or fill out the form). Subsequent builds with the same
   `MARKETING_VERSION` inherit the answer.
4. Confirm the build is attached to your **Internal Testing** group (this
   should be automatic if your workflow's post-action includes TestFlight
   distribution — verify in the workflow settings).
5. Testers see it on-device within ~1 minute.

Sanity check on-device:
- Open the app → Settings → footer should show **build `0.10.1.x`** matching
  the `/VERSION` you bumped in Step 1.

---

## 4. Android — build AAB & upload to Play Console Internal Testing

```bash
cd frontend
npm run cap:android   # opens android/ in Android Studio
```

> 💡 The Android Studio GUI path below is the manual fallback —
> `fastlane android beta` does the build + upload headlessly
> (see `frontend/fastlane/SETUP.md`).

In Android Studio:

1. Let Gradle sync finish. If it complains about missing SDK packages, accept
   the prompts to install.
2. **Build → Generate Signed App Bundle / APK** → choose **Android App
   Bundle (`.aab`)** (Play wants AAB, not APK).
3. **Key store:** point at the upload keystore you used for previous test
   uploads. Keep it out of git — `frontend/android/` should have it
   gitignored. If this is the **first ever upload**, generate a new keystore
   and back it up immediately (lose it = you can never update this app id
   again).
4. **Build variant:** select `release`. Signature version: V1 + V2 (default
   is fine).
5. AAB is written to
   `frontend/android/app/release/app-release.aab`.

Upload:

1. Play Console → **Internal testing** track → **Create new release**.
2. Drop the `.aab` into the upload zone.
3. Fill out **Release notes** (even one line — Play requires non-empty).
4. **Review release** → **Start rollout to Internal testing**.
5. Internal testers will see the update in Play Store within 10–60 minutes.

Sanity check on-device:
- Settings → footer build number matches the bumped `/VERSION`.
- Sign-in with Google works (single most likely thing to silently break
  across Play signing changes).

---

## 5. Commit & tag the bump

After both stores accept their uploads:

```bash
git add VERSION frontend/android/app/build.gradle \
        frontend/ios/App/App.xcodeproj/project.pbxproj
git commit -m "chore(release): bump test build to <VERSION>"
git tag "test-<VERSION>"          # e.g. test-0.10.1.2
git push origin main --tags
```

Why tag: when a tester reports a bug "in the build from yesterday", you want
`git checkout test-0.10.1.2` to give you the exact bundle they were running.

> ⚙️ **CI note (2026-08):** the `android-release` GitHub Actions workflow
> builds + uploads on its own whenever a `versionCode` bump lands on `main`
> (and on any `test-*` tag). If you already uploaded this code from your
> laptop via §4 above, the CI run will notice the duplicate on Play and end
> green with "nothing to upload" — that's expected, not a failure. Going
> forward you rarely need §4 at all: merge the bump PR and both stores build.

---

## 6. Smoke test checklist (per build, both platforms)

Quick sanity — anything below this line catches the boring regressions that
break test builds before testers ever notice them.

- [ ] App launches past splash screen.
- [ ] Settings footer shows the new build number (matches `/VERSION`).
- [ ] Sign-in (Google on Android, Apple on iOS) completes.
- [ ] Push notification permission prompt appears on first launch (iOS),
      or token registers (Android).
- [ ] At least one duel round runs end-to-end (matchmaking → answer → result).
- [ ] No crash on backgrounding + foregrounding the app.

---

## 6.5 Smoke push delivery on the new build

Once Step 6 confirms the build launches and sign-in works:

1. Find your `user_id` in Supabase → Auth → Users (filter by the email you signed in with).
2. Run the admin push-test curl from `docs/runbooks/launch-checklist.md` § Smoke push via admin endpoint.
3. Confirm the push arrives on the device within 30s and the Railway log line shows `successCount: N, failureCount: 0`.

If push fails on this step, do NOT promote the build to External Testing — fix and ship a new test build instead.

---

## 7. Common failure modes

| Symptom | Likely cause | Fix |
|---|---|---|
| Xcode Cloud archive fails on signing | App's bundle ID / team in `project.pbxproj` doesn't match what's registered in App Store Connect | Confirm `DEVELOPMENT_TEAM` and `PRODUCT_BUNDLE_IDENTIFIER` in `project.pbxproj` match the team + bundle ID in App Store Connect → App Information |
| Xcode Cloud `ci_post_clone.sh` exits non-zero | `npm ci` failed (e.g. native build deps), or `pod install` choked on a stale `Podfile.lock` | Check the live log in App Store Connect → Xcode Cloud → run page. Reproduce locally on a Mac before re-pushing |
| App Store Connect: "build number already exists" | Forgot to bump `CURRENT_PROJECT_VERSION` (both Debug + Release blocks) | Bump it in **both** occurrences in `project.pbxproj`, re-push, re-trigger workflow |
| Xcode Cloud build succeeds but app launches to blank/white webview | `ci_post_clone.sh` was modified and Angular build step silently failed, OR a new plugin wasn't added to `package.json` | Re-check the runner's `npm run build` output in the Xcode Cloud log for warnings/errors; confirm all `@capacitor/*` and Capacitor community plugins are in `frontend/package.json` |
| Play Console: "Version code 33 has already been used" | Forgot to bump `versionCode` | Bump it, regenerate AAB, re-upload |
| Push notifications don't arrive on TestFlight build | `App.Release.entitlements` not wired to Release config | See `docs/runbooks/launch-checklist.md` § Push notifications |
| Settings footer shows old build number after Xcode Cloud install | `/VERSION` wasn't bumped, or bump wasn't committed/pushed | Confirm `git log -p VERSION` shows the bump in the commit Xcode Cloud built from |
| Android: Settings footer shows old build number | `prebuild` skipped or local `cap:sync` not run | Re-run `npm run cap:sync` before regenerating the AAB — never run `ng build` directly without the prebuild step |

---

## Quick reference — the whole loop in 6 commands

```bash
# 0. or skip steps 1-2 entirely: `cd frontend && fastlane bump marketing:X.Y.Z`

# 1. bump /VERSION (manual edit)
$EDITOR VERSION   # or: nano VERSION

# 2. bump native version fields (manual edits — see Step 2)

# 3. build + sync
cd frontend
npm run cap:sync

# 4a. Android: open, generate signed AAB, upload to Play (Android Studio UI)
npm run cap:android

# 4b. iOS: commit version bumps + push to main
#     Xcode Cloud picks up the push, ci_post_clone.sh rebuilds the JS bundle
#     on the Mac runner, archives, and uploads to TestFlight automatically.
#     Monitor at https://appstoreconnect.apple.com → Xcode Cloud.

# 5. commit + tag
git add VERSION frontend/android/app/build.gradle frontend/ios/App/App.xcodeproj/project.pbxproj
git commit -m "chore(release): bump test build to <VERSION>"
git tag "test-<VERSION>"
git push origin main --tags
```
