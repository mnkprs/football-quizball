import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * <so-meta-strip> — three-column meta card with the timer in the center.
 * Left and right columns are projected via [left] / [right] slots.
 *
 * Modes:
 *   • Timed (default): renders left | timer | right with dividers.
 *   • Untimed: pass `[timer]="null"`. Center column + leading divider
 *     collapse; the strip renders just left | right. Used by modes
 *     without a per-question timer (e.g. 2P phase-board where pacing
 *     is social, not clock-driven).
 */
@Component({
  selector: 'so-meta-strip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ms" [class.ms--no-timer]="!hasTimer()">
      <div class="ms__col"><ng-content select="[left]"/></div>

      @if (hasTimer()) {
        <div class="ms__divider"></div>

        <div class="ms__col ms__col--timer">
          <span class="ms__label">TIME</span>
          <span class="ms__value" [class.ms__value--warn]="lowTime()">
            {{ timer() }}<span class="ms__unit">s</span>
          </span>
          <div class="ms__bar" role="progressbar"
               [attr.aria-valuenow]="timer()"
               [attr.aria-valuemax]="totalTime()">
            <div class="ms__bar-fill"
                 [class.ms__bar-fill--warn]="lowTime()"
                 [style.transform]="'scaleX(' + (pct() / 100) + ')'"></div>
          </div>
        </div>
      }

      <div class="ms__divider"></div>
      <div class="ms__col"><ng-content select="[right]"/></div>
    </div>
  `,
  styleUrl: './meta-strip.component.scss',
})
export class MetaStripComponent {
  /** Seconds remaining. Pass `null` to render the strip without a timer column. */
  readonly timer = input<number | null>(null);
  readonly totalTime = input<number>(15);

  readonly hasTimer = computed(() => this.timer() !== null);

  readonly pct = computed(
    () => Math.max(0, Math.min(1, (this.timer() ?? 0) / this.totalTime())) * 100,
  );
  readonly lowTime = computed(() => (this.timer() ?? Infinity) <= 5);
}
