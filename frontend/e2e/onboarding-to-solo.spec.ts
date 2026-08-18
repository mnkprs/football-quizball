// FIXME(e2e): full happy-path requires seeded backend. These bootstrap tests
// only verify the harness boots and the right shell renders.
//
// Onboarding is shown AFTER login (App subscribes to AuthService.freshSignIn$),
// never on first visit — so '/' must render the home shell for a fresh,
// unauthenticated visitor, and the onboarding shell is only reachable at
// '/onboarding' directly. Stable selectors: the shell's `.bottom-nav` on home,
// and the brand wordmark "STEPOVER" in onboarding's lobby/finished phases.

import { test, expect } from '@playwright/test';

test('first visit stays on the home shell (no onboarding redirect)', async ({ page }) => {
  await page.goto('/');

  // Body must be visible — basic sanity that the harness connected and
  // the Angular app bootstrapped without a blank-screen error.
  await expect(page.locator('body')).toBeVisible();

  // The home shell's bottom nav renders for unauthenticated first-time
  // visitors. The web splash holds the root for ~2.6s, so give it headroom.
  await expect(page.locator('.bottom-nav')).toBeVisible({ timeout: 10000 });

  // The old first-visit redirect must NOT fire.
  await expect(page).not.toHaveURL(/\/onboarding/);
});

test('onboarding shell renders at /onboarding', async ({ page }) => {
  await page.goto('/onboarding');

  // Brand wordmark is always present in lobby/finished phases.
  await expect(page.locator('.brand-wordmark')).toBeVisible();
});
