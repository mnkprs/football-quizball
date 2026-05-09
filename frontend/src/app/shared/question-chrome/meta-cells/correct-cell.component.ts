import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** <so-correct-cell> — Solo Ranked correct count. */
@Component({
  selector: 'so-correct-cell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="cell">
      <span class="cell__label">CORRECT</span>
      <span class="cell__value cell__value--fg">{{ correct() }}</span>
    </div>
  `,
  styleUrls: ['./cells.shared.scss'],
})
export class CorrectCellComponent {
  readonly correct = input.required<number>();
}
