import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * <gq-armed-banner> — "2× armed" decoration.
 *
 *   <gq-armed-banner />
 *
 * Sits BELOW the body in the shell so the question stays in view.
 * Decoration only — no interaction; the host owns the armed lifecycle
 * and removes this when the multiplier is consumed or the question
 * resolves.
 */
@Component({
  selector: 'gq-armed-banner',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="gq-ab" role="status">
      <span class="gq-ab__badge">2×</span>
      <div class="gq-ab__copy">
        <div class="gq-ab__title">Double armed</div>
        <div class="gq-ab__sub">Next correct answer scores double points.</div>
      </div>
    </div>
  `,
  styleUrl: './gq-armed-banner.component.scss',
})
export class GqArmedBannerComponent {}
