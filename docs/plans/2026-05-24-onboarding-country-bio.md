# Implementation Plan: Country Select + Bio Field in Username Modal

**Date**: 2026-05-24
**Owner**: Manos
**Scope**: Add a required country `<select>` and an optional bio textarea to the post-signup username modal. Persist atomically alongside the username.

---

## Requirements

When the post-signup username modal pops up, also collect:
1. **Country** — proper `<select>`, ISO 3166-1 alpha-2, **required**.
2. **Bio** — free-text textarea, max 160 chars, **optional**.

The modal currently submits username only and routes to `PATCH /api/profile/username`. We extend the modal, the API client, and a backend route/column to handle the two new fields atomically.

## Pre-existing State

| Item | Status |
|---|---|
| `country_code` column on `profiles` | Exists (`supabase/migrations/20260601000000_add_country_to_profiles.sql`) |
| `PATCH /api/profile/country` | Exists, validates `/^[A-Z]{2}$/` |
| `bio` column | Missing |
| Backend bio endpoint | Missing |
| `SupabaseService.updateBio` | Missing |
| Top-nav still uses 2-letter text-input for country | Out of scope here |

## Key Decision — Atomic Onboarding Completion

The modal must succeed-or-fail as a unit. Three sequential PATCHes leave the user half-set up if the tab closes mid-flow. Introduce a single `PATCH /api/profile/onboarding-complete` accepting `{ username, country_code, bio }` and writing all three atomically. The existing per-field endpoints remain for the top-nav edit menu.

## Dependency Waves

- **Wave 1** (parallel): Step 1, Step 4
- **Wave 2** (parallel): Step 2, Step 3
- **Wave 3**: Step 5
- **Wave 4**: Step 6
- **Wave 5**: Step 7

---

## Step 1 — Database migration

**Intent**: Add a `bio` column to `profiles`. TEXT, nullable, `char_length<=160`, idempotent (`ADD COLUMN IF NOT EXISTS`).

**Files**
- `supabase/migrations/20260623000000_add_bio_to_profiles.sql` (new)

**Acceptance**
- Migration adds the column with a length check.
- Re-running the migration is a no-op.
- No data backfill required (column defaults to NULL).

**Out of scope**
- Surfacing `bio` on the public profile page.

**Orchestrate command**:
```bash
/orchestrate custom "tdd-guide,database-reviewer,typescript-reviewer" "[Plan: docs/plans/2026-05-24-onboarding-country-bio.md#step-1] Add bio column to profiles via new migration supabase/migrations/20260623000000_add_bio_to_profiles.sql: TEXT, nullable, CHECK (char_length(bio) <= 160), use ADD COLUMN IF NOT EXISTS for idempotency. Acceptance: column created with length check; re-running migration is a no-op; no backfill needed. Out of scope: surfacing bio on the public profile page"
```

---

## Step 2 — Backend endpoint (TDD)

**Intent**: New `PATCH /api/profile/onboarding-complete` validates and atomically writes username, country_code, and bio. Free-text bio is a security-sensitive write path.

**Files**
- `backend/src/profile/profile.controller.spec.ts` (extend — RED first)
- `backend/src/profile/profile.controller.ts` (extend)
- `backend/src/supabase/supabase.service.ts` (extend — `updateProfileSetup`, `updateBio`)
- `backend/src/common/interfaces/profile.interface.ts` (extend — `bio: string | null`)

**Acceptance**
- Spec covers: dup username (409), invalid country (400), bio > 160 chars (400), null/empty bio (success), happy path (204), throttle.
- `updateProfileSetup` writes all three columns plus `username_set=true` in one statement.
- Throttle: `{ limit: 5, ttl: 3600000 }` matching username route.

**Out of scope**
- Bio profanity filter (defer to v2).

**Orchestrate command**:
```bash
/orchestrate custom "tdd-guide,typescript-reviewer,security-reviewer" "[Plan: docs/plans/2026-05-24-onboarding-country-bio.md#step-2] Implement PATCH /api/profile/onboarding-complete writing username, country_code, bio atomically via SupabaseService.updateProfileSetup; add updateBio for future; extend Profile interface with bio: string | null; reuse alpha2 validator; bio max 160 chars trim; @Throttle 5/3600000. Acceptance: spec covers dup-username 409, invalid country 400, bio>160 400, null bio 204, happy 204; one UPDATE writes all fields plus username_set=true. Out of scope: bio profanity filter"
```

---

## Step 3 — Frontend API client

**Intent**: Add `setProfileSetup({ username, country_code, bio })` to `ProfileApiService` calling the new endpoint with bearer token. Keep existing `setUsername`.

**Files**
- `frontend/src/app/core/profile-api.service.ts` (extend)

**Acceptance**
- New method calls `PATCH /api/profile/onboarding-complete` with bearer token.
- Returns void on 204; throws on non-2xx.

**Orchestrate command**:
```bash
/orchestrate custom "tdd-guide,typescript-reviewer" "[Plan: docs/plans/2026-05-24-onboarding-country-bio.md#step-3] Extend frontend/src/app/core/profile-api.service.ts with setProfileSetup({ username, country_code, bio }) that PATCHes /api/profile/onboarding-complete with bearer token from AuthService.accessToken(); leave setUsername untouched. Acceptance: returns void on 204; throws on non-2xx with server message; existing setUsername behavior unchanged"
```

---

## Step 4 — Country list utility

**Intent**: Static ISO 3166-1 alpha-2 codes mapped through `Intl.DisplayNames(['en'], { type: 'region' })`, sorted by name. No network; falls back to raw code when `Intl.DisplayNames` is unavailable.

**Files**
- `frontend/src/app/shared/username-modal/country-list.ts` (new)

**Acceptance**
- Export `COUNTRIES: ReadonlyArray<{ code: string; name: string }>`.
- ~250 entries, sorted alphabetically by display name.
- Unit test verifies sort and `Intl.DisplayNames` fallback.

**Orchestrate command**:
```bash
/orchestrate custom "tdd-guide,typescript-reviewer" "[Plan: docs/plans/2026-05-24-onboarding-country-bio.md#step-4] Create frontend/src/app/shared/username-modal/country-list.ts exporting COUNTRIES: ReadonlyArray<{ code: string; name: string }> built from a hardcoded ISO 3166-1 alpha-2 array mapped via Intl.DisplayNames(['en'], { type: 'region' }) and sorted by name; fall back to raw code if Intl.DisplayNames is unavailable; no network. Acceptance: ~250 entries; sorted alphabetically by display name; unit test covers sort and Intl fallback"
```

---

## Step 5 — Username modal UI

**Intent**: Extend the modal with a required country `<select>` (uses `COUNTRIES`) and optional bio textarea with a 160-char counter. `isValid()` requires both username and country. Submit calls `setProfileSetup`.

**Files**
- `frontend/src/app/shared/username-modal/username-modal.ts` (extend)
- `frontend/src/app/shared/username-modal/username-modal.html` (extend)
- `frontend/src/app/shared/username-modal/username-modal.css` (extend)

**Acceptance**
- `isValid()` requires username valid AND country matches `/^[A-Z]{2}$/`.
- Bio textarea shows `n/160` counter; counter goes red at >160.
- A11y: `<label>` per field, `aria-invalid`, `aria-describedby`, focus first invalid on submit.
- Analytics `username_set` event includes `has_bio: boolean` and `country: code`.

**Orchestrate command**:
```bash
/orchestrate custom "tdd-guide,typescript-reviewer" "[Plan: docs/plans/2026-05-24-onboarding-country-bio.md#step-5] Extend username-modal.ts/html/css with a required country <select> (uses COUNTRIES from country-list.ts) and optional bio textarea (160-char counter); isValid() requires username valid AND country matches /^[A-Z]{2}$/; submit calls profileApi.setProfileSetup; analytics username_set event gains has_bio and country fields. Acceptance: submit blocked until username+country valid; counter visible and turns red at >160; labels, aria-invalid, aria-describedby, focus first invalid on submit"
```

---

## Step 6 — Coverage and E2E

**Intent**: Unit spec for the modal (validation, submit happy path, server-error rendering) plus a Playwright E2E that fills all three fields, submits, reloads, and asserts persistence.

**Files**
- `frontend/src/app/shared/username-modal/username-modal.spec.ts` (new)
- `e2e/onboarding-modal.spec.ts` (new)

**Acceptance**
- Unit specs: form validation, submit happy path, server-error rendering.
- E2E: happy path + reload persists; required-country blocks submit; bio empty is OK.

**Orchestrate command**:
```bash
/orchestrate custom "tdd-guide,e2e-runner" "[Plan: docs/plans/2026-05-24-onboarding-country-bio.md#step-6] Add unit spec at frontend/src/app/shared/username-modal/username-modal.spec.ts covering form validation, submit happy path, and server-error rendering; add Playwright E2E at e2e/onboarding-modal.spec.ts that fills all three fields, submits, reloads and asserts persistence, asserts required-country blocks submit, asserts empty bio is OK. Acceptance: touched files >=80% line coverage; E2E green on the three scenarios"
```

---

## Step 7 — Security and code review

**Intent**: Audit the diff for XSS, PII logging, throttle enforcement, and bypass of the 160-char server-side check. Land one conventional commit on a feature branch.

**Acceptance**
- No CRITICAL or HIGH findings.
- Free-text bio renders escaped everywhere it is displayed.
- Single conventional commit lands on a feature branch: `feat(onboarding): country select and bio in username modal`.

**Out of scope**
- Converting the top-nav country text-input to the same select (follow-up issue).

**Orchestrate command**:
```bash
/orchestrate custom "security-reviewer,typescript-reviewer,code-reviewer" "[Plan: docs/plans/2026-05-24-onboarding-country-bio.md#step-7] Run security and generic code review on the diff: confirm no XSS sink in bio render path, no PII in server logs, throttle enforced on /api/profile/onboarding-complete, server-side 160-char check cannot be bypassed by client. Acceptance: zero CRITICAL or HIGH findings; bio renders escaped wherever displayed; single conventional commit feat(onboarding): country select and bio in username modal on a feature branch"
```
