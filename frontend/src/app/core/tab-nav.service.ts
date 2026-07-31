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
      startViewTransition?: (cb: () => void | Promise<void>) => { finished: Promise<void> };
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
    tx.finished.finally(() => {
      this.inFlight = false;
      delete document.documentElement.dataset['swipeDir'];
    });
  }

  /** Resolves on the next terminal router event (success, cancel, or error)
   *  so the View Transition snapshot doesn't hang if a guard rejects the
   *  navigation. The extra rAF lets Angular paint the new view before the
   *  pseudo-elements are captured. */
  private afterNextNavigation(): Promise<void> {
    return new Promise<void>(resolve => {
      const sub = this.router.events
        .pipe(filter(e =>
          e instanceof NavigationEnd ||
          e instanceof NavigationCancel ||
          e instanceof NavigationError
        ))
        .subscribe(() => {
          sub.unsubscribe();
          requestAnimationFrame(() => resolve());
        });
    });
  }
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && !!window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
