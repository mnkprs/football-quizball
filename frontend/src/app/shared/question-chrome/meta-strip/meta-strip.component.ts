import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * <so-meta-strip> — three-column meta card with the timer in the center.
 * Left and right columns are projected via [left] / [right] slots.
 */
@Component({
  selector: 'so-meta-strip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ms">
      <div class="ms__col"><ng-content select="[left]"/></div>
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

      <div class="ms__divider"></div>
      <div class="ms__col"><ng-content select="[right]"/></div>
    </div>
  `,
  styleUrl: './meta-strip.component.scss',
})
export class MetaStripComponent {
  readonly timer = input.required<number>();
  readonly totalTime = input<number>(15);

  readonly pct = computed(() =>
    Math.max(0, Math.min(1, this.timer() / this.totalTime())) * 100
  );
  readonly lowTime = computed(() => this.timer() <= 5);
}
