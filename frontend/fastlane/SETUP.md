# fastlane — Stepover release automation

> ⚠️ Don't document anything in `fastlane/README.md` — fastlane regenerates it
> on every run. This file is the human-maintained one.

Automates the hand-work in `docs/runbooks/test-build-release.md`: version
bumping across all five version surfaces, the Android AAB build + Play
Internal-testing upload, and App Store listing metadata. The iOS
archive/TestFlight path intentionally **stays on Xcode Cloud**
(`ios/App/ci_scripts/ci_post_clone.sh`) — no `gym`/`match` here today.

Run everything from `frontend/`:

| Command | What it does |
|---|---|
| `fastlane verify_versions` | Fails if `/MARKETING_VERSION`, gradle `versionName`/`versionCode`, pbxproj `MARKETING_VERSION`/`CURRENT_PROJECT_VERSION` disagree. Runs automatically before any store upload. |
| `fastlane bump marketing:2.3.6` | One command owns all versions: bumps `/VERSION` (last segment), writes `/MARKETING_VERSION`, reruns `scripts/sync-build-info.js` to fan it out, and sets **one shared build number** (`versionCode` == `CURRENT_PROJECT_VERSION`, max+1). `build:N` overrides the number; omit `marketing:` to keep the current version and only bump build numbers (re-upload case). *Note: the iOS side of the number is repo-consistency only — Xcode Cloud stamps its own run counter on TestFlight archives; Play uses `versionCode` for real.* |
| `fastlane android build` | Production web build → `cap sync android` → signed release AAB. Replaces the Android Studio GUI steps (runbook §4). |
| `fastlane android beta` | `android build` + upload to Play **Internal testing**. Checks the versionCode against Play *before* building so "version code already used" fails in seconds, not after a 5-minute build. |
| `fastlane ios metadata` | Pushes `fastlane/metadata/` listing text to App Store Connect (no binary, no screenshots). First run: `fastlane deliver init --api_key_path ~/secrets/asc-api-key.json` to download the current listing (see the ASC section below — standalone `deliver` ignores the `ASC_*` env vars). |

## Install

```bash
brew install fastlane
```

(Homebrew's build bundles its own Ruby — the macOS system Ruby 2.6 is too old.)

## One-time credential setup

Real values go in `frontend/fastlane/.env` (gitignored) — copy the variable
names from `.env.default`. Keep key **files** outside the repo, e.g. `~/secrets/`.

### Android signing (needed by `android build`/`beta`)

`android/app/build.gradle` reads:

- keystore file at `~/keystore.jks`, alias `upload`
- `STEPOVER_KEYSTORE_PASSWORD`, `STEPOVER_KEY_PASSWORD` env vars

The original upload keystore lived on a now-retired Windows machine
(2026-08). Because the app uploads AABs, it is enrolled in **Play App
Signing**: Google holds the real app-signing key, the local keystore is only
the *upload key*, and a lost upload key is replaceable from the console:

1. Generate a fresh upload keystore (JDK's keytool):
   ```bash
   keytool -genkeypair -v -keystore ~/keystore.jks -alias upload \
     -keyalg RSA -keysize 2048 -validity 9125
   ```
2. Export its certificate:
   ```bash
   keytool -export -rfc -keystore ~/keystore.jks -alias upload \
     -file ~/secrets/upload_certificate.pem
   ```
3. Play Console → **Setup → App signing → Request upload key reset** →
   upload the `.pem`. Google emails when it's active (typically 1–2 days);
   until then Play uploads are blocked, everything else works.
4. Put the two passwords in `frontend/fastlane/.env`.
5. **Back up `~/keystore.jks` + passwords in a password manager now** — a
   reset is always possible, but it costs days of waiting each time.

### Play service account (needed by `android beta`)

1. Play Console → **Setup → API access** → link a Google Cloud project.
2. In that GCP project: **IAM & Admin → Service accounts → Create** (e.g.
   `fastlane-supply`), no GCP roles needed.
3. Keys → **Add key → JSON** → save as `~/secrets/stepovr-play-service-account.json`.
4. Back in Play Console API access: **Grant access** to the service account →
   app permissions for Stepover → at minimum *Releases: create and edit* on
   testing tracks.
5. `SUPPLY_JSON_KEY=$HOME/secrets/stepovr-play-service-account.json`
6. Validate without uploading anything: `fastlane run validate_play_store_json_key json_key:$SUPPLY_JSON_KEY`

### App Store Connect API key (needed by `ios metadata`)

1. App Store Connect → **Users and Access → Integrations → App Store Connect API**.
2. Generate a **Team key**, role **App Manager**.
3. Download the `.p8` (one-time download) → `~/secrets/AuthKey_<KEYID>.p8`.
4. Set `ASC_KEY_ID` (10-char key id), `ASC_ISSUER_ID` (UUID at the top of the
   Integrations page), `ASC_KEY_P8_PATH`. The `ios metadata` lane uses these.
5. **Also** create the fastlane API-key JSON file — standalone `deliver`
   commands (`fastlane deliver init` / `download_metadata`) do **not** read
   the `ASC_*` vars and would otherwise fall back to interactive Apple ID +
   2FA login. Save as `~/secrets/asc-api-key.json`:

   ```json
   {
     "key_id": "<ASC_KEY_ID>",
     "issuer_id": "<ASC_ISSUER_ID>",
     "key": "-----BEGIN PRIVATE KEY-----\n<.p8 contents, newlines as \\n>\n-----END PRIVATE KEY-----",
     "in_house": false
   }
   ```

   Then bootstrap the metadata dir once:
   `fastlane deliver init --api_key_path ~/secrets/asc-api-key.json`

Never use Apple ID + password auth — 2FA prompts make it useless for automation.

## Typical release loop (replaces runbook §§1–2 and §4)

```bash
cd frontend
fastlane bump marketing:2.3.6   # or plain `fastlane bump` for a re-upload
git add ../VERSION ../MARKETING_VERSION android/app/build.gradle \
        ios/App/App.xcodeproj/project.pbxproj \
        src/environments/environment.ts src/environments/environment.prod.ts \
        src/app/core/build-info.ts
git commit -m "chore(release): bump test build to $(cat ../VERSION)"
# Open a PR and merge it. Landing the versionCode bump on `main` builds BOTH
# stores automatically: Xcode Cloud (Branch Changes on main → TestFlight) and
# the `android-release` GitHub Actions workflow (→ Play Internal testing).
```

Both CI paths key off the same push, so a merged bump PR is the whole
release trigger. Escape hatches, in order of preference:

- **Re-run / one-off upload of a commit that's already on `main`:** push a
  `test-*` tag at it — `git tag test-$(cat ../VERSION) <sha> && git push
  origin test-…`. Don't tag a commit whose merge already auto-built; the
  second run waits on the concurrency group and then fails the Fastfile's
  duplicate-versionCode guard.
- **Actions tab → Android release → Run workflow** (same thing, plus the
  `draft` release-status choice for a never-published app).
- **Local `fastlane android beta`** — still works as the fallback when CI is
  down; it needs `~/keystore.jks` + the service-account JSON on this Mac.

A `build.gradle` change that does *not* touch `versionCode` (dependency or
plugin bump) is skipped by the workflow's `preflight` job — it never reaches
the Play upload, so it can't leave a failed deployment behind.

> **2026-08 App Review resubmission:** the decided values are
> `fastlane bump marketing:1.0 build:320` — iOS must exceed ASC build 319 on
> the existing 1.0 record, and Play happily accepts the jump from 41 to 320
> (versionCode only has to increase). See
> `docs/runbooks/app-review-resubmission-2026-08.md` § Decision.

Then run the smoke checklist (runbook §6/§6.5) before promoting anything.

## Gotchas

- **`metadata/review_information/demo_password.txt` is gitignored** (real App
  Review demo credentials). It exists locally, so uploads from this machine
  include it — but on a fresh clone recreate it before running `ios metadata`,
  or deliver may blank the demo password in App Store Connect.

- **First-ever Play rollout**: an app that has never been published only
  accepts `release_status: draft` — set `STEPOVER_PLAY_RELEASE_STATUS=draft`
  for that one run, then roll out manually in the console and unset it.
- **`deliver` + IAP precheck**: precheck can't inspect in-app purchases when
  authenticated with an API key; the `ios metadata` lane already sets
  `precheck_include_in_app_purchases: false`. Don't remove it — this app has IAPs.
- **Stale web bundle**: `android build` always reruns the Angular build +
  `cap sync android`; never invoke gradle directly for a store build.
- **CI later**: the lanes are CI-ready (no interactive prompts). For GitHub
  Actions, base64 the keystore + JSON key into secrets and recreate them in a
  setup step; Android runs on `ubuntu-latest`, `ios metadata` too (no Xcode
  needed for deliver).
