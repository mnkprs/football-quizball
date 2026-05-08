import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { NgClass } from '@angular/common';

import type { AccentTone } from '../types';

/** <so-stat-cell> — generic numeric meta cell. */
@Component({
  selector: 'so-stat-cell',
  standalone: true,
  imports: [NgClass],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="cell">
      <span class="cell__label">{{ label() }}</span>
      <span class="cell__value" [ngClass]="'cell__value--' + tone()">{{ value() }}</span>
    </div>
  `,
  styleUrls: ['./cells.shared.scss'],
})
export class StatCellComponent {
  readonly label = input.required<string>();
  readonly value = input.required<number | string>();
  readonly tone = input<AccentTone>('fg');
}
