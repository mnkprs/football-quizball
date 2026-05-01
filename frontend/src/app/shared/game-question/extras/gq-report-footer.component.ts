import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { ReportState } from '../game-question.types';

/**
 * <gq-report-footer> — "Report a problem" pill at the bottom of the shell.
 *
 *   <gq-report-footer
 *     [state]="reportState()"
 *     (reported)="openConfirm()"
 *   />
 *
 *  • idle       — full-opacity pill, click → emits `reported`.
 *  • cooldown   — disabled, "Reported · cooldown 30s".
 *  • submitting — disabled spinner state.
 *  • submitted  — disabled "Thanks for the report!" copy (host hides
 *                 after a few seconds).
 *
 * Confirmation modal lives outside this component — the shell or host
 * shows it in response to `reported`.
 */
@Component({
  selector: 'gq-report-footer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="gq-rf">
      <button type="button"
              class="gq-rf__btn"
              [class]="'gq-rf__btn--' + state()"
              [disabled]="state() !== 'idle'"
              (click)="reported.emit()">
        <svg class="gq-rf__icon" width="11" height="11" viewBox="0 0 14 14"
             fill="none" stroke="currentColor" stroke-width="1.5"
             aria-hidden="true">
          <path d="M3 12V2M3 2h7l-1 3 1 3H3"/>
        </svg>
        <span class="gq-rf__label">{{ label() }}</span>
      </button>
    </div>
  `,
  styleUrl: './gq-report-footer.component.scss',
})
export class GqReportFooterComponent {
  readonly state = input<ReportState>('idle');
  readonly cooldownSeconds = input<number>(30);
  readonly reported = output<void>();

  label(): string {
    switch (this.state()) {
      case 'cooldown':   return `Reported · cooldown ${this.cooldownSeconds()}s`;
      case 'submitting': return 'Submitting…';
      case 'submitted':  return 'Thanks for the report!';
      default:           return 'Report a problem';
    }
  }
}
