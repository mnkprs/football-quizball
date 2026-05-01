import { Directive, ElementRef, OnDestroy, OnInit, inject } from '@angular/core';
import { TabNavService } from '../../core/tab-nav.service';

/**
 * Detects horizontal swipes on the host element and forwards them to
 * TabNavService as left/right tab navigation.
 *
 * Rules:
 *   - Only single-pointer touch/pen swipes count (mouse drags ignored to
 *     avoid clashing with text selection).
 *   - Swipe must be predominantly horizontal (|dx| > |dy| * 1.5) to avoid
 *     hijacking vertical scroll and the existing pull-to-refresh gesture.
 *   - Must clear ~60px of horizontal travel and ~250px/s velocity to fire.
 *   - Skipped if the gesture started inside an element opted out via
 *     `data-no-swipe` (e.g., horizontal carousels, sliders, charts).
 */
@Directive({
  selector: '[soTabSwipe]',
  standalone: true,
})
export class SoTabSwipeDirective implements OnInit, OnDestroy {
  private host = inject(ElementRef<HTMLElement>);
  private tabs = inject(TabNavService);

  private startX = 0;
  private startY = 0;
  private startT = 0;
  private tracking = false;
  private skip = false;
  private activePointerId: number | null = null;

  // Tuneables — kept conservative so the gesture never fires on accidental
  // diagonal scrolls. Adjust here, not at the call site.
  private readonly DIST_THRESHOLD = 60;       // px
  private readonly VELOCITY_THRESHOLD = 0.25; // px/ms
  private readonly DOMINANCE = 1.5;           // |dx| must beat |dy| by this factor

  ngOnInit(): void {
    const el = this.host.nativeElement;
    el.addEventListener('pointerdown', this.onDown, { passive: true });
    el.addEventListener('pointermove', this.onMove, { passive: true });
    el.addEventListener('pointerup', this.onUp, { passive: true });
    el.addEventListener('pointercancel', this.onCancel, { passive: true });
  }

  ngOnDestroy(): void {
    const el = this.host.nativeElement;
    el.removeEventListener('pointerdown', this.onDown);
    el.removeEventListener('pointermove', this.onMove);
    el.removeEventListener('pointerup', this.onUp);
    el.removeEventListener('pointercancel', this.onCancel);
  }

  private onDown = (e: PointerEvent): void => {
    if (this.activePointerId !== null) return;          // ignore secondary touches
    if (e.pointerType === 'mouse') return;              // touch/pen only
    if (this.startedInsideOptOut(e.target)) {
      this.skip = true;
      return;
    }
    this.activePointerId = e.pointerId;
    this.tracking = true;
    this.skip = false;
    this.startX = e.clientX;
    this.startY = e.clientY;
    this.startT = e.timeStamp;
  };

  private onMove = (e: PointerEvent): void => {
    if (!this.tracking || e.pointerId !== this.activePointerId) return;
    // Cancel as soon as the gesture is clearly vertical so pull-to-refresh
    // and normal scrolling proceed unhindered.
    const dx = e.clientX - this.startX;
    const dy = e.clientY - this.startY;
    if (Math.abs(dy) > 24 && Math.abs(dy) > Math.abs(dx)) {
      this.reset();
    }
  };

  private onUp = (e: PointerEvent): void => {
    if (!this.tracking || e.pointerId !== this.activePointerId) {
      this.reset();
      return;
    }
    const dx = e.clientX - this.startX;
    const dy = e.clientY - this.startY;
    const dt = Math.max(1, e.timeStamp - this.startT);
    const horizontal = Math.abs(dx) > Math.abs(dy) * this.DOMINANCE;
    const farEnough = Math.abs(dx) >= this.DIST_THRESHOLD;
    const fastEnough = Math.abs(dx) / dt >= this.VELOCITY_THRESHOLD;

    if (horizontal && farEnough && fastEnough && !this.skip) {
      // Swipe LEFT (dx < 0) → next tab; swipe RIGHT (dx > 0) → previous tab.
      this.tabs.swipe(dx < 0 ? 1 : -1);
    }
    this.reset();
  };

  private onCancel = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointerId) return;
    this.reset();
  };

  private reset(): void {
    this.tracking = false;
    this.skip = false;
    this.activePointerId = null;
  }

  private startedInsideOptOut(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return target.closest('[data-no-swipe]') !== null;
  }
}
