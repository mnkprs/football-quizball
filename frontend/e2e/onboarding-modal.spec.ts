import { test, expect } from '@playwright/test';

/**
 * Onboarding modal (username + country + bio) — E2E specs.
 *
 * Strategy: The UsernameModalService opens the modal only when an
 * authenticated user has no username set. There is no existing
 * `window.__debug*` hook to force it open without real auth. Following the
 * repo convention established in queue-widget.spec.ts, real-auth and
 * multi-user flows are deferred as `test.skip` skeletons. A single
 * placeholder test keeps the file green in CI.
 *
 * To enable the skipped tests, see TODOS.md → "Playwright auth fixtures"
 * and add a Supabase test-user fixture that completes sign-up but leaves
 * the `username` column NULL, plus a `window.__openUsernameModal` debug
 * hook in UsernameModalComponent (dev-only, like __queueDebug).
 */

// ---------------------------------------------------------------------------
// Placeholder — keeps the file green in CI without real auth
// ---------------------------------------------------------------------------

test('placeholder — onboarding modal E2E suite is registered', () => {
  // All functional tests in this file require real Supabase auth and are
  // therefore skipped (see skeletons below). This sentinel keeps Playwright
  // from reporting an empty / failing file.
  expect(true).toBe(true);
});

// ---------------------------------------------------------------------------
// Skipped skeletons — real-auth flows (TODO: needs Supabase test-user fixture)
// ---------------------------------------------------------------------------

test.describe.skip('onboarding-modal — authenticated user flows (TODO: needs fixtures)', () => {
  test('fills username + country + bio, submits, reloads, all three persist', async ({ page }) => {
    // Requires a Supabase test user whose `profiles.username` is NULL.
    // 1. Sign in as that user via a Playwright storageState fixture.
    // 2. Navigate to any protected page; the modal should open automatically.
    // 3. Fill the username input, select a country from the <select>, and type
    //    a short bio.
    // 4. Click Submit; assert the modal closes and the top-nav shows the new username.
    // 5. Reload the page; assert username, country badge, and bio are still shown.
    void page;
  });

  test('submit is blocked when country not selected', async ({ page }) => {
    // Requires the same auth fixture as above.
    // 1. Open the modal (via auth fixture or future __openUsernameModal hook).
    // 2. Fill a valid username, leave the country <select> at its blank default.
    // 3. Click Submit; assert the modal stays open and a country-required error
    //    message is visible.
    // 4. Optionally assert the Submit button has aria-disabled or is disabled.
    void page;
  });

  test('bio counter goes red past 160 chars and submit is blocked', async ({ page }) => {
    // Requires the same auth fixture as above.
    // 1. Open the modal.
    // 2. Fill valid username and select a country.
    // 3. Type 161 characters into the bio textarea.
    // 4. Assert the character counter element has the "over-limit" CSS class
    //    (or turns red), and that the Submit button is disabled / form invalid.
    // 5. Delete one character; assert counter returns to its normal style and
    //    Submit becomes enabled.
    void page;
  });
});
