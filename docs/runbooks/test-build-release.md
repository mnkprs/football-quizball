# Test Build Release Runbook

> What to do after `npm run cap:sync` finishes, to produce a test build of the
> iOS and Android apps and ship it to TestFlight / Play Console Internal Testing.
>
> Scope: **test phase only** (TestFlight Internal/External, Play Internal
> Testing track). Production / public store releases are out of scope.

---

## 0. Mental model — the three version fields

This repo has **three separate version surfaces** that you sync **by hand**.
They are not auto-bumped by `cap:sync`. Knowing what each one is for prevents
the "iOS and Android show different versions in the store" trap.

| Surface | File | Current value | What it controls |
|---|---|---|---|
| Internal build number | `/VERSION` | `0.10.1.1` | Surfaced inside the app via `BUILD_INFO.buildNumber` (settings sheet footer). Read by `frontend/scripts/sync-build-info.js` during `prebuild`/`cap:sync`. |
| Android marketing version | `frontend/android/app/build.gradle` → `versionName` | `2.2.2` | Shown in Play Store listing and "About" screens. Should match iOS `MARKETING_VERSION`. |
| Android build number | `frontend/android/app/build.gradle` → `versionCode` | `33` | Integer Play Console uses to order builds. **Must strictly increase** for every upload. |
| iOS marketing version | `frontend/ios/App/App.xcodeproj/project.pbxproj` → `MARKETING_VERSION` | `2.3.2` | Shown in App Store listing. Should match Android `versionName`. |
| iOS build number | `frontend/ios/App/App.xcodeproj/project.pbxproj` → `CURRENT_PROJECT_VERSION` | `29` | Integer TestFlight uses to order builds. **Must strictly increase** per `MARKETING_VERSION`. |

> ⚠️ **Drift right now:** Android is on `2.2.2` and iOS is on `2.3.2`. The
> next test build is the **re-sync release** — bump **both** stores to a
> fresh shared marketing version (e.g. `2.3.3`) so the realignment is
> explicit, not silent.

`frontend/package.json` also has a `version` field — that's an npm
artifact, not a store-facing number. Don't bother bumping it for releases.

---

## 1. Before `npm run cap:sync`

Bump the **repo-root `/VERSION`** file. This is the only "marketing-agnostic"
number that ships into the JS bundle so you can tell builds apart from inside
the app.

Conventions used so far: `MAJOR.MINOR.PATCH.BUILD` — bump the last segment for
every test build, the third for shipped fixes, etc.

```powershell
# example: 0.10.1.1 -> 0.10.1.2
notepad VERSION
```

Then run the sync:

```powershell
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

Easier path: open Xcode and edit in the UI.

```powershell
cd frontend
npm run cap:ios   # opens ios/App/App.xcworkspace
```

In Xcode:
- Select the **App** target → **General** tab.
- Set **Version** (= `MARKETING_VERSION`) to match Android `versionName`.
- Set **Build** (= `CURRENT_PROJECT_VERSION`) to a value strictly greater than
  the last TestFlight upload for this marketing version.

Or edit `project.pbxproj` directly and bump both `MARKETING_VERSION` and
`CURRENT_PROJECT_VERSION` (they appear twice — once per build configuration).

> 💡 Recommended convention: align iOS `CURRENT_PROJECT_VERSION` to the
> Android `versionCode`. One mental model for both stores.

---

## 3. iOS — archive & upload to TestFlight

Pre-flight:
- You need a Mac with Xcode — archive cannot run from Windows.
- Confirm your **App Store Connect API key** or Apple ID is signed in:
  Xcode → Settings → Accounts.
- Confirm the **signing team** under target → Signing & Capabilities is the
  same team that owns the App Store Connect app record.

Steps:

1. **Select device target:** top bar → device dropdown → **Any iOS Device
   (arm64)**. Archiving against a simulator will fail.
2. **Product → Archive.** This kicks off a Release build using the
   `App.Release.entitlements` (production APNs — see
   `docs/runbooks/launch-checklist.md`). Takes 3–8 minutes.
3. When the **Organizer** window opens with the new archive:
   - **Distribute App** → **App Store Connect** → **Upload**.
   - Choose **Automatically manage signing** unless you have a reason to do
     manual.
   - **Strip Swift symbols / Upload symbols:** keep symbols enabled so
     Crashlytics symbolication works.
4. Wait for the "Upload successful" toast. The build appears in
   App Store Connect → **TestFlight** → **iOS Builds** with status
   *Processing* (5–30 minutes — Apple's queue, not yours).
5. Once processing finishes, Apple emails you. The build will then need:
   - **Export Compliance** (set "Uses non-exempt encryption: No" if true,
     otherwise fill out the encryption exemption form) — required before
     internal testers can install.
   - **Test Details** for external groups (only required for External
     Testing).
6. Add the build to your **Internal Testing** group (testers see it in
   TestFlight on-device within ~1 minute).

Sanity check on-device:
- Open the app → Settings → footer should show **build `0.10.1.x`** matching
  the `/VERSION` you bumped in Step 1.

---

## 4. Android — build AAB & upload to Play Console Internal Testing

```powershell
cd frontend
npm run cap:android   # opens android/ in Android Studio
```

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

```powershell
git add VERSION frontend/android/app/build.gradle `
        frontend/ios/App/App.xcodeproj/project.pbxproj
git commit -m "chore(release): bump test build to <VERSION>"
git tag "test-<VERSION>"          # e.g. test-0.10.1.2
git push origin main --tags
```

Why tag: when a tester reports a bug "in the build from yesterday", you want
`git checkout test-0.10.1.2` to give you the exact bundle they were running.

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

## 7. Common failure modes

| Symptom | Likely cause | Fix |
|---|---|---|
| Xcode archive: "No signing certificate" | Apple Dev account signed out, or wrong team selected | Xcode → Settings → Accounts → re-add; on target → Signing → reselect team |
| Xcode archive: missing `CapacitorFirebaseAnalytics/Analytics` symbols | `pod install` ran before the Podfile patch | Re-run `npm run cap:sync` (don't skip — the patch is part of that script) |
| App Store Connect: "build number already exists" | Forgot to bump `CURRENT_PROJECT_VERSION` | Bump it, re-archive, re-upload |
| Play Console: "Version code 33 has already been used" | Forgot to bump `versionCode` | Bump it, regenerate AAB, re-upload |
| Push notifications don't arrive on TestFlight build | `App.Release.entitlements` not wired to Release config | See `docs/runbooks/launch-checklist.md` § Push notifications |
| Settings footer shows old build number after install | `prebuild` skipped or build-info wasn't regenerated | Re-run `npm run cap:sync` — never run `ng build` directly without the prebuild step |
| `pod install` hangs on macOS | CocoaPods spec repo out of date | `pod repo update` then re-run `cap:sync` |

---

## Quick reference — the whole loop in 6 commands

```powershell
# 1. bump /VERSION (manual edit)
notepad VERSION

# 2. bump native version fields (manual edits — see Step 2)

# 3. build + sync
cd frontend
npm run cap:sync

# 4a. iOS: open, archive, upload to TestFlight (Xcode UI)
npm run cap:ios

# 4b. Android: open, generate signed AAB, upload to Play (Android Studio UI)
npm run cap:android

# 5. commit + tag
git add VERSION frontend/android/app/build.gradle frontend/ios/App/App.xcodeproj/project.pbxproj
git commit -m "chore(release): bump test build to <VERSION>"
git tag "test-<VERSION>"
git push origin main --tags
```
