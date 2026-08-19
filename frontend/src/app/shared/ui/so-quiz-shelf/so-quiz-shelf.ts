// so-quiz-shelf — full-bleed horizontal rail of so-quiz-tiles.
// Scroll-snap x, a 2px progress bar instead of a native scrollbar, and an
// optional "Browse all" terminal tile. The rail opts out of the app's
// tab-swipe gesture (data-no-swipe) ONLY while it actually overflows —
// a single stretched tile keeps tab-swiping alive (home-redesign contract).

import {
  Component,
  ChangeDetectionStrategy,
  ElementRef,
  NgZone,
  OnDestroy,
  AfterViewInit,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { SoQuizTileComponent, SoQuizShelfItem } from '../so-quiz-tile/so-quiz-tile';

@Component({
  selector: 'so-quiz-shelf',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, SoQuizTileComponent],
  templateUrl: './so-quiz-shelf.html',
  styleUrl: './so-quiz-shelf.css',
})
export class SoQuizShelfComponent implements AfterViewInit, OnDestroy {
  items = input.required<readonly SoQuizShelfItem[]>();
  /** When set, the rail ends in a terminal tile (e.g. "Browse all 9"). */
  browseAllLabel = input<string>();
  browseAllSub = input<string>();

  itemPressed = output<SoQuizShelfItem>();
  browseAllPressed = output<void>();

  private scroller = viewChild.required<ElementRef<HTMLElement>>('scroller');
  private zone = inject(NgZone);
  private resizeObserver: ResizeObserver | null = null;

  /** True while the rail overflows — gates data-no-swipe + the progress bar. */
  scrollable = signal(false);
  thumbWidthPct = signal(100);
  thumbOffsetPct = signal(0);

  /** Entrance stagger: 200ms lets the section's own vertical stagger land first. */
  tileDelay(index: number): string {
    return `${200 + index * 40}ms`;
  }

  ngAfterViewInit(): void {
    const el = this.scroller().nativeElement;
    // Scroll events fire constantly during momentum scrolling — keep them
    // outside Angular; the signal writes still propagate under OnPush.
    this.zone.runOutsideAngular(() => {
      el.addEventListener('scroll', this.recompute, { passive: true });
    });
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.recompute);
      this.resizeObserver.observe(el);
      // The inner row grows/shrinks when items change (chip filters) without
      // resizing the scroller itself — observe it too.
      if (el.firstElementChild) this.resizeObserver.observe(el.firstElementChild);
    }
    this.recompute();
  }

  ngOnDestroy(): void {
    this.scroller().nativeElement.removeEventListener('scroll', this.recompute);
    this.resizeObserver?.disconnect();
  }

  private recompute = (): void => {
    const el = this.scroller().nativeElement;
    const overflow = el.scrollWidth - el.clientWidth;
    this.scrollable.set(overflow > 1);
    if (overflow > 1) {
      this.thumbWidthPct.set(Math.max(8, (el.clientWidth / el.scrollWidth) * 100));
      this.thumbOffsetPct.set((el.scrollLeft / el.scrollWidth) * 100);
    } else {
      this.thumbWidthPct.set(100);
      this.thumbOffsetPct.set(0);
    }
  };
}
