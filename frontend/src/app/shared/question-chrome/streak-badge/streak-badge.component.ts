import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** <so-streak-badge> — bolt icon + streak count. */
@Component({
  selector: 'so-streak-badge',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="badge">
      <svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor"
           aria-hidden="true">
        <path d="M13 2L4 13h6l-1 9 9-12h-6l1-8z"/>
      </svg>
      STREAK {{ count() }}
    </span>
  `,
  styles: [`
    .badge {
      display: inline-flex; align-items: center; gap: 5px;
      font-family: var(--font-numeric); font-size: 11px; font-weight: 700;
      color: var(--color-warning);
      letter-spacing: 0.12em; text-transform: uppercase;
    }
  `],
})
export class StreakBadgeComponent {
  readonly count = input.required<number>();
}
