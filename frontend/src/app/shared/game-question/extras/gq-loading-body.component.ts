import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { LanguageService } from '../../../core/language.service';

/**
 * <gq-loading-body> — renders inside the shell body slot when the host
 * is fetching the next question.
 *
 *   <gq-loading-body [label]="lang.t().questionLoadingNext" />
 *
 * Pulsing brand mark · localized loading copy · animated dot ellipsis.
 * Identical visuals across all chrome — by living at body-slot level
 * we keep the shell chrome on screen so users see their score / timer
 * stay anchored between questions.
 */
@Component({
  selector: 'gq-loading-body',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `
    <div class="gq-lb">
      <div class="gq-lb__mark" aria-hidden="true">
        <img src="/stepover-logo-white-bg.png" alt="" width="48" height="48"/>
      </div>
      <div class="gq-lb__label">{{ label() || 'Next question…' }}</div>
      <div class="gq-lb__dots" aria-hidden="true">
        <span></span><span></span><span></span>
      </div>
    </div>
  `,
  styleUrl: './gq-loading-body.component.scss',
})
export class GqLoadingBodyComponent {
  readonly lang = inject(LanguageService);
  readonly label = input<string>('');
}
