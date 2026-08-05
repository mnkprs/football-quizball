# Push Service Account Rotation Runbook

> Operational runbook for rotating the Firebase service-account key used by the
> backend `PushService` to authenticate to FCM / APNs. Linked from M8
> implementation plan (`.claude/plans/m8-push-delivery.plan.md`).

## When to rotate

Rotate **only** on a trigger event — there is no scheduled rotation by design
(per locked decision **A3**):

- Suspected leak (key value pasted in a log, screenshot, chat, ticket, etc.).
- Team member with access to the Railway environment leaves the org.
- Security incident involving the Firebase project, Railway account, or any
  machine that held the key.
- Firebase Console flagged the key as compromised.

There is **no time-based rotation cadence**. Routine rotation creates a
deployment window during which delivery is at risk for negligible security
gain on a single-credential, single-environment setup.

## Canonical storage

Per A3:

- **Canonical copy:** Railway production env var `FIREBASE_SERVICE_ACCOUNT_JSON`
  (single-line JSON). This is the only value that affects delivery.
- **Backup copy:** 1Password vault entry `stepovr-firebase-sa-prod-<YYYY-MM>`.
  Backup exists solely so the production env can be reconstructed if the
  Railway value is lost. It is **not** the source of truth — never edit it
  and assume Railway will pick up the change.

## Rotation procedure

### 1. Generate a new private key in Firebase Console

1. Open <https://console.firebase.google.com/>.
2. Select project **gen-lang-client-0272230126** (the Stepover Firebase project
   confirmed in M8 Step 1 audit).
3. Gear icon → **Project settings** → **Service accounts** tab.
4. Confirm "Firebase Admin SDK" is selected (default).
5. Click **Generate new private key** → **Generate key**.
6. A JSON file downloads to your machine. Keep this tab open — you will revoke
   the *old* key from here in step 6.

### 2. Convert the JSON to a single line

Railway env vars take a single-line string. From the downloaded file:

```bash
cat ~/Downloads/gen-lang-client-0272230126-*.json | jq -c .
```

Copy the resulting one-line JSON to the clipboard. Do **not** wrap it in extra
quotes; Railway stores the literal string as-is.

### 3. Update Railway production env var

1. Open the Railway project for Stepover production.
2. Service → **Variables** tab.
3. Edit `FIREBASE_SERVICE_ACCOUNT_JSON`. Replace the entire value with the new
   single-line JSON.
4. Save. Railway will not auto-deploy from a variable change by default —
   confirm whether your service redeploys automatically; if not, proceed to
   step 4.

### 4. Trigger a redeploy

- Either click **Deploy** on the latest commit in the Railway dashboard, or
- Push a no-op commit (e.g. `git commit --allow-empty -m "chore: rotate push key"`)
  if your service redeploys on push.

### 5. Verify the new key initializes cleanly

Tail logs immediately after the deploy goes live:

```bash
railway logs --service backend
```

Required positive signal (from `backend/src/push/push.service.ts`):

```
[PushService] Firebase Admin SDK initialized
```

Required absent signal:

```
[PushService] FIREBASE_SERVICE_ACCOUNT_JSON not set ...
```

If you see the warning instead of the init line, the variable did not propagate
or the JSON is malformed. Re-paste from clipboard, ensuring no line breaks
were inserted by the Railway UI, and redeploy.

Optional sanity check: hit `GET /api/admin/push-stats` (introduced in M8 Step 6,
guarded by `x-admin-key`) and confirm the counter is responsive. Send a test
push from an account to a second device; expect `successCount: 1`.

### 6. Revoke the old key

Only after step 5 succeeds:

1. Back in Firebase Console → Service accounts → **Manage service account
   permissions** (opens Google Cloud IAM).
2. Locate the `firebase-adminsdk-*@gen-lang-client-0272230126.iam.gserviceaccount.com`
   service account → **Keys** tab.
3. Identify the previous key by its key ID (visible in the old JSON file you
   are replacing — field `private_key_id`).
4. Click **Delete** on the old key. Confirm.

### 7. Update the 1Password backup

1. Create a new 1Password entry named `stepovr-firebase-sa-prod-<YYYY-MM>`
   (matching the month of rotation).
2. Attach the new JSON file. Paste the single-line value into a custom field.
3. Archive (do not delete) the previous month's entry, with a note indicating
   the rotation date and revocation confirmation.

### 8. Secure-delete the local downloaded JSON

The JSON file from step 1 holds a live secret until step 6 completes, then it
holds a dead one. Either way, do not leave it on disk:

```bash
rm -P ~/Downloads/gen-lang-client-0272230126-*.json    # macOS
shred -u ~/Downloads/gen-lang-client-0272230126-*.json # Linux
```

## Dual-key window risk

Between step 1 (new key generated) and step 6 (old key revoked), **both keys
are valid**. Either can sign FCM requests. Keep this window as short as
possible — ideally minutes, not hours. If you have to pause mid-rotation,
the safe state is "old key still active in Railway, new key not yet revoked";
do not deploy a half-pasted JSON value.

## Per-process counter caveat (B1)

The `/api/admin/push-stats` endpoint added in M8 Step 6 is a **per-worker**
in-process counter, not a cluster aggregate. The backend runs with
`MAX_WORKERS=4`, so any single counter snapshot reflects roughly one-quarter
of real production traffic. To gauge overall delivery health, poll the
endpoint several times and average, or treat it as a directional signal
rather than a precise rate. A Redis-backed shared counter is intentionally
deferred until traffic justifies it.

## Related references

- M8 plan: `.claude/plans/m8-push-delivery.plan.md`
- M8 Step 1 audit (current-state report): `.claude/plans/m8-step1-audit.md`
- Locked decisions: **A3** (no scheduled rotation, Railway canonical),
  **B1** (per-process counter, MAX_WORKERS quirk documented),
  **C2** (iOS entitlements split — see Step 7 / `push.service.ts` consumes
  the credential identically for both APNs and FCM via Admin SDK).
- Backend code: `backend/src/push/push.service.ts` (`onModuleInit` log
  strings at lines 41–56).
- iOS entitlements split: `frontend/ios/App/App/App.entitlements` (Debug /
  TestFlight, `aps-environment=development`) and
  `frontend/ios/App/App/App.Release.entitlements` (App Store,
  `aps-environment=production`). The rotated service-account key signs
  pushes to **both** APNs environments; you do not need to rotate iOS
  certificates as part of this procedure.
