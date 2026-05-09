import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** <so-score-cell> — Duel head-to-head score "2 – 1". */
@Component({
  selector: 'so-score-cell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="cell">
      <span class="cell__label">SCORE</span>
      <span class="cell__value">
        <span [class.up]="leading() === 'me'" [class.down]="leading() === 'opp'">{{ me() }}</span>
        <span class="dash">–</span>
        <span class="opp">{{ opp() }}</span>
      </span>
    </div>
  `,
  styles: [`
    .cell { display: flex; flex-direction: column; gap: 4px; align-items: center; }
    .cell__label {
      font-family: var(--font-numeric);
      font-size: 9px; font-weight: 500;
      letter-spacing: 0.20em; color: var(--color-fg-muted);
      text-transform: uppercase;
    }
    .cell__value {
      font-family: var(--font-numeric);
      font-size: 22px; font-weight: 700; line-height: 1;
      color: var(--color-fg);
      font-variant-numeric: tabular-nums;
    }
    .up   { color: var(--color-success); }
    .down { color: var(--color-error); }
    .opp  { color: var(--color-fg-variant); }
    .dash { color: var(--color-fg-muted); margin: 0 4px; }
  `],
})
export class ScoreCellComponent {
  readonly me = input.required<number>();
  readonly opp = input.required<number>();
  readonly leading = computed<'me' | 'opp' | 'tie'>(() =>
    this.me() > this.opp() ? 'me' : this.me() < this.opp() ? 'opp' : 'tie'
  );
}
