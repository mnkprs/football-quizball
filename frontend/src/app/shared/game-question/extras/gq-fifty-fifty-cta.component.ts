import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * <gq-fifty-fifty-cta> — pre-commit lifeline button.
 *
 *   <gq-fifty-fifty-cta (used)="useFiftyFifty()" />
 *
 * Sits ABOVE the body in the shell.  When tapped, the host clears two
 * wrong options on the next MC body render and reduces the question to
 * 1 pt.  Disappears once `armed` from the host's perspective.
 */
@Component({
  selector: 'gq-fifty-fifty-cta',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="gq-ff" role="region" aria-label="50/50 lifeline">
      <span class="gq-ff__badge">50/50</span>
      <div class="gq-ff__copy">
        <span class="gq-ff__line">Remove two wrong answers.</span>
        <span class="gq-ff__cost">Worth 1 pt instead of 3.</span>
      </div>
      <button type="button"
              class="gq-ff__btn"
              (click)="used.emit()"
              [disabled]="disabled()">
        Use
      </button>
    </div>
  `,
  styleUrl: './gq-fifty-fifty-cta.component.scss',
})
export class GqFiftyFiftyCtaComponent {
  readonly disabled = input<boolean>(false);
  readonly used = output<void>();
}
