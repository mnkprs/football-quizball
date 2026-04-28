import { Directive, ElementRef, Input, OnDestroy, OnInit, inject } from '@angular/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { PlatformService } from '../../core/platform.service';

/**
 * Lifts the host element above the soft keyboard on mobile.
 *
 * The soft keyboard otherwise covers fixed/absolute or near-bottom controls
 * (the "CHECK ANSWER" button in news mode is the canonical case). This directive
 * watches both the Capacitor Keyboard plugin (native) and the VisualViewport API
 * (web + native fallback) and translates the host upward by the obscured height.
 *
 * Two effects are applied to the host:
 *   1. CSS variable `--kb-height` is set to the keyboard height in px (host can
 *      consume directly, e.g. `padding-bottom: var(--kb-height)`).
 *   2. By default a `transform: translateY(-var(--kb-height))` is applied so the
 *      directive "just works" on a single button. Disable with `[soKeyboardAware]="'var-only'"`
 *      if the host already styles the variable manually.
 *
 * Modeled on the keyboard handling in shared/auth-modal/auth-modal.ts.
 */
@Directive({
  selector: '[soKeyboardAware]',
  standalone: true,
})
export class SoKeyboardAwareDirective implements OnInit, OnDestroy {
  /**
   * 'translate' (default) — apply transform: translateY(-kb) to the host.
   * 'var-only' — only set the `--kb-height` CSS variable; host styles itself.
   */
  @Input('soKeyboardAware') mode: 'translate' | 'var-only' | '' = 'translate';

  private platform = inject(PlatformService);
  private hostEl = inject(ElementRef<HTMLElement>).nativeElement;

  private keyboardHeight = 0;
  private capacitorKbHeight = 0;
  private viewportKbHeight = 0;
  private kbListeners: PluginListenerHandle[] = [];
  private viewportListenerCleanup: (() => void) | null = null;
  private kbWriteScheduled = false;
  private destroyed = false;
  private originalTransition = '';

  ngOnInit(): void {
    if (this.effectiveMode() === 'translate') {
      this.originalTransition = this.hostEl.style.transition;
      // Smooth the lift so it tracks the keyboard animation rather than snapping.
      this.hostEl.style.transition = [this.originalTransition, 'transform 0.2s ease-out']
        .filter(Boolean)
        .join(', ');
    }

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
    this.hostEl.style.removeProperty('--kb-height');
    if (this.effectiveMode() === 'translate') {
      this.hostEl.style.transform = '';
      this.hostEl.style.transition = this.originalTransition;
    }
  }

  private effectiveMode(): 'translate' | 'var-only' {
    return this.mode === 'var-only' ? 'var-only' : 'translate';
  }

  private async bindKeyboardListeners(): Promise<void> {
    try {
      const { Keyboard } = await import('@capacitor/keyboard');
      if (this.platform.isIos) {
        this.kbListeners.push(
          await Keyboard.addListener('keyboardWillShow', (info) => {
            this.capacitorKbHeight = info?.keyboardHeight ?? 0;
            this.recomputeKbHeight();
          }),
          await Keyboard.addListener('keyboardWillHide', () => {
            this.capacitorKbHeight = 0;
            this.recomputeKbHeight();
          }),
        );
      } else {
        this.kbListeners.push(
          await Keyboard.addListener('keyboardDidShow', (info) => {
            this.capacitorKbHeight = info?.keyboardHeight ?? 0;
            this.recomputeKbHeight();
          }),
          await Keyboard.addListener('keyboardDidHide', () => {
            this.capacitorKbHeight = 0;
            this.recomputeKbHeight();
          }),
        );
      }
    } catch {
      // Plugin unavailable — VisualViewport will still drive the directive.
    }
  }

  private bindVisualViewportListener(): void {
    if (typeof window === 'undefined') return;
    const vv = window.visualViewport;
    if (!vv) return;

    const update = () => {
      const obscured = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      // 50px filters address-bar fluctuations; smallest soft keyboards are ~180px.
      this.viewportKbHeight = obscured > 50 ? obscured : 0;
      this.recomputeKbHeight();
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

  private recomputeKbHeight(): void {
    const next = Math.max(this.capacitorKbHeight, this.viewportKbHeight);
    if (next === this.keyboardHeight) return;
    this.keyboardHeight = next;
    if (this.kbWriteScheduled) return;
    this.kbWriteScheduled = true;
    requestAnimationFrame(() => {
      this.kbWriteScheduled = false;
      if (this.destroyed) return;
      // setProperty is required for CSS custom properties — Renderer2.setStyle
      // silently no-ops on `--*`.
      this.hostEl.style.setProperty('--kb-height', `${this.keyboardHeight}px`);
      if (this.effectiveMode() === 'translate') {
        this.hostEl.style.transform = this.keyboardHeight > 0
          ? `translateY(-${this.keyboardHeight}px)`
          : '';
      }
    });
  }
}
