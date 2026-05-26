# Launch Checklist

> Pre- and post-launch verification steps that cannot be exercised in CI or
> TestFlight and must be confirmed against the live App Store-distributed
> build before announcing a release. New entries should reference the
> originating plan or RFC.

## Push notifications — verify production APNs delivery

**Origin:** M8 Step 7 — iOS entitlements build-config split
(`.claude/plans/m8-push-delivery.plan.md`, locked decision **C2**).

**Why this is needed:** iOS uses two completely separate APNs environments
(sandbox / `development` vs. production / `production`). The entitlement
`aps-environment` baked into the .ipa at archive time decides which one a
device registers against. Until M8 Step 7, both Debug and Release build
configurations pointed at the same `App.entitlements` (value:
`development`), meaning any App Store archive would silently register for
sandbox APNs and receive zero pushes on store installs. Step 7 split the
files: `App.Release.entitlements` (production) is wired to the Release
build configuration, which is what the archive scheme uses. The only
authoritative test that this is correctly wired through Apple's signing
pipeline is to install the store-distributed binary and watch a real push
arrive.

### Pre-launch — before submitting to App Review

- [ ] In Xcode Organizer, locate the archive that will be submitted.
- [ ] Right-click → **Show in Finder** → Show Package Contents → drill into
      `Products/Applications/App.app`.
- [ ] Run `codesign -d --entitlements - App.app` in Terminal.
- [ ] Confirm the printed entitlements include
      `<key>aps-environment</key><string>production</string>` (NOT
      `development`). If this prints `development`, the Release build
      configuration is not picking up `App.Release.entitlements` — STOP
      and re-check `frontend/ios/App/App.xcodeproj/project.pbxproj`
      around the `Release` XCBuildConfiguration block before submitting.
- [ ] Same check via the Distribute App flow: Export → Ad Hoc or
      Development export creates an .ipa whose embedded entitlements can be
      inspected the same way; for the actual store binary, use the archive
      bundle as above.

### Smoke push via admin endpoint

After the TestFlight build installs on a real device and you've signed in (so a `device_tokens` row exists for the test account):

```powershell
curl -X POST `
  https://football-quizball-production.up.railway.app/api/admin/push-test `
  -H "x-admin-key: $env:ADMIN_API_KEY" `
  -H "Content-Type: application/json" `
  -d '{"userId":"<your-test-user-uuid>","title":"Smoke","body":"hello","route":"/profile"}'
```

Expect: `{ tokensFound: N, successCount: N, failureCount: 0 }` AND the push arrives on the device within 30s AND the Railway log shows `[PushService] sendPush ... successCount: N, failureCount: 0`.

If `tokensFound: 0`, the device never registered — re-check that the app actually got past `requestPermissions` (look for `[PushNotifications]` warnings in the iOS device console via Console.app).

### Post-launch — after App Store approval, before announcing

- [ ] The build is live on the App Store. Install it on a real iOS device
      directly from the **App Store** (search by name). Do **not** use
      TestFlight, do **not** use a development sideload, do **not** use a
      simulator — none of those exercise the production APNs path.
- [ ] Sign in on the freshly-installed app. Grant push permission when
      prompted.
- [ ] Verify in Supabase that a row was inserted in `device_tokens` for this
      user with `platform='ios'` and a non-empty token.
- [ ] From a second account on a separate device, queue a duel reservation
      that targets the first account.
- [ ] Background the app on the first device.
- [ ] Confirm the push notification arrives on the first device with the
      correct title/body and that tapping it opens the correct deep link.
- [ ] Tail Railway prod logs and confirm one
      `[PushService] sendPush ... successCount: 1, failureCount: 0`
      log entry (introduced in M8 Step 6).
- [ ] If the push does not arrive within ~30 seconds, do not announce launch.
      Capture the Railway log lines for that user ID and route to M8 Phase 4
      verification — the most likely failure is wrong `aps-environment`
      reaching production despite the entitlements split.

## How to add to this checklist

Append a new `## ` section per launch-blocking verification step. Each
section must:

1. Name the originating plan, RFC, or decision.
2. Explain why the check cannot be done earlier (TestFlight, CI, simulator).
3. Provide a runnable checklist using `- [ ]` items, each independently
   verifiable.
