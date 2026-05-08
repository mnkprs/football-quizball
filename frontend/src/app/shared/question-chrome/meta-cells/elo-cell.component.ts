import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { NgIf } from '@angular/common';

/** <so-elo-cell> — Solo Ranked & Duel ELO column. */
@Component({
  selector: 'so-elo-cell',
  standalone: true,
  imports: [NgIf],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="cell">
      <span class="cell__label">ELO</span>
      <span class="cell__value">{{ elo() }}</span>
      <span *ngIf="delta()" class="cell__sub"
            [class.cell__sub--up]="delta()! > 0"
            [class.cell__sub--down]="delta()! < 0">
        {{ delta()! > 0 ? '+' : '' }}{{ delta() }} session
      </span>
    </div>
  `,
  styleUrls: ['./cells.shared.scss'],
})
export class EloCellComponent {
  readonly elo = input.required<number>();
  readonly delta = input<number | null>(null);
}
