import { Injectable, inject } from '@angular/core';
import { Router, NavigationEnd, NavigationCancel, NavigationError } from '@angular/router';
import { filter } from 'rxjs';

/**
 * Ordered list of bottom-nav tabs, used by both the swipe gesture and any
 * other code that needs to reason about tab adjacency. Mirrors the visual
 * order of the shell's bottom nav: `leftTabs` + the center /shop slot +
 * `rightTabs` (Monetization v3 Phase 4 — the center slot is a real route
 * now, so it participates in swipe navigation).
 */
const TAB_ORDER = ['/', '/today', '/shop', '/leaderboard', '/profile'] as const;

export type TabPath = (typeof TAB_ORDER)[number];

/** How long the View Transition update callback waits for the router to settle
 *  before finishing anyway. Comfortably under the UA's own watchdog (~4s in
 *  Safari), which rejects the transition instead of completing it. */
const NAV_SETTLE_TIMEOUT_MS = 1500;

@Injectable({ providedIn: 'root' })
export class TabNavService {
  private router = inject(Router);

  readonly tabs: readonly TabPath[] = TAB_ORDER;

  /** Set while a View Transition is in flight; suppresses concurrent swipes
   *  so a follow-up gesture can't overwrite `data-swipe-dir` mid-animation
   *  and apply the wrong slide direction to the still-running transition. */
  private inFlight = false;

  private currentPath(): string {
    return this.router.url.split('?')[0].split('#')[0] || '/';
  }

  /** Index of the currently active tab, or -1 if the URL isn't a tab route. */
  currentIndex(): number {
    return TAB_ORDER.indexOf(this.currentPath() as TabPath);
  }

  isOnTabRoute(): boolean {
    return this.currentIndex() !== -1;
  }

  /**
   * Navigate one tab to the left (delta=-1) or right (delta=+1) of the
   * current tab. No-op if not currently on a tab route, or if the move
   * would fall off either end of the list.
   *
   * Wraps the navigation in a View Transition (when supported) so the main
   * content slides while the top/bottom nav stay put — see shell.css for
   * the keyframes scoped to view-transition-name: shell-main.
   */
  swipe(delta: -1 | 1): void {
    if (this.inFlight) return;
    const i = this.currentIndex();
    if (i === -1) return;
    const target = i + delta;
    if (target < 0 || target >= TAB_ORDER.length) return;

    const path = TAB_ORDER[target];
    const direction: 'forward' | 'back' = delta > 0 ? 'forward' : 'back';
    this.runWithTransition(direction, () => this.router.navigateByUrl(path));
  }

  private runWithTransition(direction: 'forward' | 'back', nav: () => void): void {
    const doc = document as Document & {
      startViewTransition?: (cb: () => void | Promise<void>) => {
        finished: Promise<void>;
        ready?: Promise<void>;
        updateCallbackDone?: Promise<void>;
      };
    };
    if (!doc.startViewTransition || prefersReducedMotion()) {
      nav();
      return;
    }
    this.inFlight = true;
    document.documentElement.dataset['swipeDir'] = direction;
    const tx = doc.startViewTransition(async () => {
      nav();
      await this.afterNextNavigation();
    });
    const cleanup = () => {
      this.inFlight = false;
      delete document.documentElement.dataset['swipeDir'];
    };
    // All three promises reject when a transition is skipped or its update
    // callback overruns the UA watchdog (Safari: TimeoutError, DOMException 23).
    // Nothing here awaits them for their value, so every one needs a rejection
    // handler — otherwise the rejection escapes as an unhandled promise
    // rejection and lands in Sentry, even though the navigation itself
    // succeeded (`nav()` runs synchronously at the top of the callback).
    tx.finished.then(cleanup, cleanup);
    tx.ready?.catch(() => {});
    tx.updateCallbackDone?.catch(() => {});
  }

  /** Resolves on the next terminal router event (success, cancel, or error)
   *  so the View Transition snapshot doesn't hang if a guard rejects the
   *  navigation. The extra rAF lets Angular paint the new view before the
   *  pseudo-elements are captured.
   *
   *  Also gives up after NAV_SETTLE_TIMEOUT_MS: a tab route whose lazy chunk
   *  is still in flight emits no terminal event, and rendering stays
   *  suppressed for the whole update callback — so an unbounded wait freezes
   *  the screen until the UA kills the transition. Bailing early costs at
   *  worst a mistimed slide. */
  private afterNextNavigation(): Promise<void> {
    return new Promise<void>(resolve => {
      let settled = false;
      let timer = 0;
      const settle = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        sub.unsubscribe();
        resolve();
      };
      const sub = this.router.events
        .pipe(filter(e =>
          e instanceof NavigationEnd ||
          e instanceof NavigationCancel ||
          e instanceof NavigationError
        ))
        .subscribe(() => requestAnimationFrame(settle));
      timer = window.setTimeout(settle, NAV_SETTLE_TIMEOUT_MS);
    });
  }
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && !!window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
