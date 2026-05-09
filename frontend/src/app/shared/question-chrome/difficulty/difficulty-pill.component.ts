import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { Difficulty } from '../types';

/** <so-difficulty-pill> — coloured EASY / MEDIUM / HARD chip. */
@Component({
  selector: 'so-difficulty-pill',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="pill" [style.color]="palette().fg"
          [attr.aria-label]="'Difficulty: ' + readable()">
      <span class="pill__dot" [style.background]="palette().fg"></span>
      {{ value() }}
    </span>
  `,
  styles: [`
    .pill {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 5px 10px; border-radius: 9999px;
      background: rgba(255, 255, 255, 0.04);
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06);
      font-family: var(--font-numeric); font-size: 10px;
      font-weight: 600; letter-spacing: 0.18em;
      text-transform: uppercase;
    }
    .pill__dot { width: 6px; height: 6px; border-radius: 50%; }
  `],
})
export class DifficultyPillComponent {
  readonly value = input.required<Difficulty>();
  readonly palette = computed(() => {
    switch (this.value()) {
      case 'EASY':   return { fg: 'var(--color-success)' };
      case 'MEDIUM': return { fg: 'var(--color-warning)' };
      case 'HARD':   return { fg: 'var(--color-error)' };
    }
  });
  readonly readable = computed(() =>
    this.value().charAt(0) + this.value().slice(1).toLowerCase()
  );
}
