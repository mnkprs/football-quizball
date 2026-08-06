/**
 * TabNavService — View Transition lifecycle specs.
 *
 * Regression cover for the Sentry issue "TimeoutError: View transition update
 * callback timed out." (JAVASCRIPT-ANGULAR-4, iOS WKWebView, /today): a swipe
 * into a tab whose lazy chunk hadn't landed left the update callback pending
 * until the UA watchdog rejected the transition, and that rejection escaped as
 * an unhandled promise rejection.
 *
 * Router is stubbed with a Subject of events + a mutable `url` so navigation
 * can be settled (or deliberately never settled) on demand.
 */

import { TestBed } from '@angular/core/testing';
import { Router, NavigationEnd } from '@angular/router';
import { Subject } from 'rxjs';
import { vi } from 'vitest';
import { TabNavService } from './tab-nav.service';

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

function makeRouterStub(url = '/') {
  const events = new Subject<unknown>();
  const stub = {
    url,
    events,
    navigateByUrl: vi.fn((to: string) => {
      stub.url = to;
      return Promise.resolve(true);
    }),
    /** Emit the terminal event the service waits on. */
    settle: () => events.next(new NavigationEnd(1, stub.url, stub.url)),
  };
  return stub;
}

/**
 * Install a fake `document.startViewTransition`. `outcome` decides whether the
 * transition's promises resolve or reject — rejection is what a real UA does
 * when the update callback overruns its watchdog, or when a transition is
 * skipped.
 *
 * `finished` / `ready` / `updateCallbackDone` are deliberately three DISTINCT
 * promises with no handlers of their own, so a service that forgets any one of
 * them leaks a detectable unhandled rejection.
 */
function installViewTransition(outcome: 'resolve' | 'reject') {
  let captured: Promise<void> | undefined;
  const settled = () => outcome === 'resolve'
    ? Promise.resolve()
    : Promise.reject(
        new DOMException('View transition update callback timed out.', 'TimeoutError'),
      );

  const start = vi.fn((cb: () => void | Promise<void>) => {
    captured = Promise.resolve(cb() as Promise<void> | void).then(() => undefined);
    return { finished: settled(), ready: settled(), updateCallbackDone: settled() };
  });

  (document as unknown as Record<string, unknown>)['startViewTransition'] = start;
  return { start, updateCallback: () => captured! };
}

function macrotask(delay = 0): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, delay));
}

/**
 * Collect unhandled promise rejections raised while `body` runs.
 *
 * zone.js (loaded by the test setup, matching the app runtime) swaps in
 * ZoneAwarePromise, which routes unhandled rejections to its own handler
 * rather than Node's `process.on('unhandledRejection')` or the DOM
 * `unhandledrejection` event — so hooking either of those detects nothing.
 */
async function captureUnhandledRejections(body: () => Promise<void>): Promise<unknown[]> {
  const zone = Zone as unknown as {
    __symbol__: (s: string) => string;
    [k: string]: unknown;
  };
  const key = zone.__symbol__('unhandledPromiseRejectionHandler');
  const previous = zone[key];
  const caught: unknown[] = [];
  zone[key] = (e: unknown) => caught.push(e);
  try {
    await body();
    // zone.js drains its unhandled-rejection queue on a later turn.
    await macrotask(50);
  } finally {
    zone[key] = previous;
  }
  return caught;
}

describe('TabNavService — View Transition lifecycle', () => {
  let router: ReturnType<typeof makeRouterStub>;
  let service: TabNavService;

  beforeEach(() => {
    router = makeRouterStub('/');
    TestBed.configureTestingModule({
      providers: [TabNavService, { provide: Router, useValue: router }],
    });
    service = TestBed.inject(TabNavService);
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (document as unknown as Record<string, unknown>)['startViewTransition'];
    delete document.documentElement.dataset['swipeDir'];
  });

  it('finishes the update callback when the router never settles', async () => {
    vi.useFakeTimers();
    const tx = installViewTransition('resolve');

    service.swipe(1);
    expect(router.navigateByUrl).toHaveBeenCalledWith('/today');

    let done = false;
    void tx.updateCallback().then(() => { done = true; });

    // Router stays silent — the lazy chunk is still in flight.
    await vi.advanceTimersByTimeAsync(1499);
    expect(done).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it('does not leak an unhandled rejection when the transition is rejected', async () => {
    const leaked = await captureUnhandledRejections(async () => {
      installViewTransition('reject');
      service.swipe(1);
      router.settle();
    });

    expect(leaked).toEqual([]);
  });

  it('clears the in-flight lock and swipe-direction flag after a rejected transition', async () => {
    installViewTransition('reject');

    service.swipe(1);
    expect(document.documentElement.dataset['swipeDir']).toBe('forward');

    await macrotask();

    expect(document.documentElement.dataset['swipeDir']).toBeUndefined();

    // The lock is private; prove it released by observing that a second swipe
    // is no longer suppressed.
    installViewTransition('resolve');
    service.swipe(1);
    expect(router.navigateByUrl).toHaveBeenLastCalledWith('/shop');
  });
});
