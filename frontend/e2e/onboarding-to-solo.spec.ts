// FIXME(e2e): full happy-path requires seeded backend. This bootstrap test
// only verifies the harness boots and the shell renders.
//
// The onboarding lobby phase is visible at '/' for unauthenticated users.
// Stable selectors used: the brand wordmark "STEPOVER" and the lobby h1
// "Prove you know football." (both present in onboarding.html lobby phase).

import { test, expect } from '@playwright/test';

test('app loads onboarding shell', async ({ page }) => {
  await page.goto('/');

  // Body must be visible — basic sanity that the harness connected and
  // the Angular app bootstrapped without a blank-screen error.
  await expect(page.locator('body')).toBeVisible();

  // Brand wordmark is always present in lobby/finished phases.
  await expect(page.locator('.brand-wordmark')).toBeVisible();
});
