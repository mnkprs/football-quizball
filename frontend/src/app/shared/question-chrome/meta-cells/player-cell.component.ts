import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { NgClass, NgIf } from '@angular/common';

/** <so-player-cell> — 2-Player score column with active glow. */
@Component({
  selector: 'so-player-cell',
  standalone: true,
  imports: [NgClass, NgIf],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="cell" [ngClass]="cellClasses()">
      <span class="cell__name">{{ name() }}</span>
      <span class="cell__score">{{ score() }}</span>
      <span class="cell__under" *ngIf="active()"></span>
    </div>
  `,
  styles: [`
    .cell {
      display: flex; flex-direction: column; gap: 4px;
      align-items: center; padding: 0 4px; position: relative;
    }
    .cell__name {
      font-family: var(--font-numeric);
      font-size: 9px; font-weight: 700;
      letter-spacing: 0.20em; text-transform: uppercase;
      color: var(--color-fg-muted);
      transition: color 200ms ease;
    }
    .cell__score {
      font-family: var(--font-numeric);
      font-size: 26px; font-weight: 800; line-height: 1;
      color: var(--color-fg-muted);
      font-variant-numeric: tabular-nums;
      letter-spacing: -0.02em;
      transition: color 200ms ease;
    }
    .cell__under {
      width: 18px; height: 2px; border-radius: 2px;
      background: var(--color-accent);
      box-shadow: 0 0 8px var(--color-accent);
    }
    .cell--active .cell__score { color: var(--color-fg); }
    .cell--accent.cell--active .cell__name { color: var(--color-accent); }
    .cell--ember .cell__under { background: #FF6B35; box-shadow: 0 0 8px #FF6B35; }
    .cell--ember.cell--active .cell__name { color: #FF6B35; }
  `],
})
export class PlayerCellComponent {
  readonly name = input.required<string>();
  readonly score = input.required<number>();
  readonly active = input<boolean>(false);
  readonly accent = input<'accent' | 'ember'>('accent');

  readonly cellClasses = computed(() => ({
    'cell--active': this.active(),
    'cell--accent': this.accent() === 'accent',
    'cell--ember': this.accent() === 'ember',
  }));
}
