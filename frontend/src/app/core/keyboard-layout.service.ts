import { Injectable, OnDestroy, inject } from '@angular/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { PlatformService } from './platform.service';

/**
 * Globally tracks the soft-keyboard height and exposes it as the CSS variable
 * `--app-kb-height` on the document root.
 *
 * The strategy: rather than translating individual elements above the keyboard,
 * we extend the page's scrollable area
 * by adding `padding-bottom: var(--app-kb-height)` to the top-level
 * `.app-container`. The page becomes that much taller, so any content the
 * keyboard now overlaps can be brought into view by scrolling — the same
 * pattern native iOS apps use when `automaticallyAdjustsScrollViewInsets`
 * inflates the bottom contentInset by the keyboard frame.
 *
 * Why this is preferable for full-page forms:
 *   - One source of truth (a single CSS variable on <html>) instead of every
 *     near-bottom button needing its own keyboard-aware directive.
 *   - Doesn't fight Safari/WebKit's native scroll-into-view on focus — the
 *     extra bottom padding gives the browser room to scroll the focused input
 *     up to a comfortable position.
 *   - Plays nicely with `Keyboard.resize: 'none'` in capacitor.config (which
 *     suppresses the WebView's own resize so we control layout ourselves).
 *
 * Two signals feed the height (we take the max so neither misses an event):
 *   1. Capacitor Keyboard plugin — fires on native iOS / Android with the
 *      authoritative pixel height of the keyboard frame.
 *   2. VisualViewport API — works on web and acts as a fallback on native
 *      WebViews. We compute obscured = innerHeight - vv.height - vv.offsetTop.
 */
@Injectable({ providedIn: 'root' })
export class KeyboardLayoutService implements OnDestroy {
  private platform = inject(PlatformService);

  private capacitorKbHeight = 0;
  private viewportKbHeight = 0;
  private currentHeight = 0;
  private kbListeners: PluginListenerHandle[] = [];
  private viewportListenerCleanup: (() => void) | null = null;
  private writeScheduled = false;
  private destroyed = false;
  private initialized = false;

  /** Idempotent — safe to call from app bootstrap. */
  init(): void {
    if (this.initialized || typeof document === 'undefined') return;
    this.initialized = true;
    // Seed the variable so cascading `padding-bottom: var(--app-kb-height, 0px)`
    // resolves predictably even before the first keyboard event fires.
    document.documentElement.style.setProperty('--app-kb-height', '0px');

    if (this.platform.isNative) {
      void this.bindKeyboardListeners();
    }
    this.bindVisualViewportListener();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    for (const l of this.kbListeners) { void l.remove(); }
    this.kbListeners = [];
    this.viewportListenerCleanup?.();
    this.viewportListenerCleanup = null;
    if (typeof document !== 'undefined') {
      document.documentElement.style.removeProperty('--app-kb-height');
    }
  }

  private async bindKeyboardListeners(): Promise<void> {
    try {
      const { Keyboard } = await import('@capacitor/keyboard');
      // iOS exposes "willShow/willHide" which fire ~50-100ms before the
      // keyboard animation starts; using them keeps our padding change in
      // lockstep with the keyboard slide-up. Android only emits the "did"
      // variants reliably.
      if (this.platform.isIos) {
        this.kbListeners.push(
          await Keyboard.addListener('keyboardWillShow', (info) => {
            this.capacitorKbHeight = info?.keyboardHeight ?? 0;
            this.recompute();
          }),
          await Keyboard.addListener('keyboardWillHide', () => {
            this.capacitorKbHeight = 0;
            this.recompute();
          }),
        );
      } else {
        this.kbListeners.push(
          await Keyboard.addListener('keyboardDidShow', (info) => {
            this.capacitorKbHeight = info?.keyboardHeight ?? 0;
            this.recompute();
          }),
          await Keyboard.addListener('keyboardDidHide', () => {
            this.capacitorKbHeight = 0;
            this.recompute();
          }),
        );
      }
    } catch {
      // Plugin unavailable — VisualViewport will still drive the variable.
    }
  }

  private bindVisualViewportListener(): void {
    if (typeof window === 'undefined') return;
    const vv = window.visualViewport;
    if (!vv) return;

    const update = () => {
      const obscured = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      // 50px filters mobile-Safari address-bar fluctuations; the smallest soft
      // keyboards (Android emoji-only) are still ~180px tall.
      this.viewportKbHeight = obscured > 50 ? obscured : 0;
      this.recompute();
    };

    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    this.viewportListenerCleanup = () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
    update();
  }

  private recompute(): void {
    const next = Math.max(this.capacitorKbHeight, this.viewportKbHeight);
    if (next === this.currentHeight) return;
    this.currentHeight = next;
    if (this.writeScheduled) return;
    this.writeScheduled = true;
    // Coalesce — Capacitor + VisualViewport + window.resize can all fire in
    // close succession during keyboard inflation; one rAF write is enough.
    requestAnimationFrame(() => {
      this.writeScheduled = false;
      if (this.destroyed || typeof document === 'undefined') return;
      // setProperty is required for CSS custom properties — Renderer2.setStyle
      // silently no-ops on `--*`.
      document.documentElement.style.setProperty('--app-kb-height', `${this.currentHeight}px`);
    });
  }
}
