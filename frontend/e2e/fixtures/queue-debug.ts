import { test as base, expect } from '@playwright/test';

/**
 * Playwright fixture that opts the queue widget's debug driver IN for the
 * current page, regardless of build configuration.
 *
 * Background (#265): `QueueStateService` exposes `window.__queueDebug` only
 * when `!environment.production` OR when an external opt-in flag is set
 * before the app boots. CI builds use `--configuration production`, which
 * tree-shakes the env check to `false`; without the flag, the four
 * queue-widget visual-contract tests can't drive the widget.
 *
 * This fixture sets the flag via `addInitScript()` so the service exposes
 * the API on its very first construction — no separate `--configuration ci`
 * needed, no test.skip in CI.
 *
 * Usage:
 *   import { test, expect } from './fixtures/queue-debug';
 *   test('…', async ({ page }) => { … });
 */
export const test = base.extend({
  page: async ({ page }, use) => {
    await page.addInitScript(() => {
      (window as { __exposeQueueDebug?: boolean }).__exposeQueueDebug = true;
    });
    await use(page);
  },
});

export { expect };
