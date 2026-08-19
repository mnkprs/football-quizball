// so-soon-strip — 44px non-interactive roadmap tease ("COMING SOON · chips").
// Replaces full disabled mode rows; deliberately has no press states.

import { Component, ChangeDetectionStrategy, input } from '@angular/core';
import { CommonModule } from '@angular/common';

@Component({
  selector: 'so-soon-strip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule],
  template: `
    <div class="so-soon">
      <span class="so-soon__label">{{ label() }}</span>
      @for (chip of chips(); track chip) {
        <span class="so-soon__chip">{{ chip }}</span>
      }
    </div>
  `,
  styles: [`
    :host { display: block; }
    .so-soon {
      display: flex; align-items: center; gap: 10px;
      min-height: 44px; padding: 0 14px; box-sizing: border-box;
      border-radius: 12px;
      background: rgba(28, 27, 27, 0.6);
    }
    .so-soon__label {
      font-family: 'Lexend', sans-serif;
      font-size: 10px; font-weight: 600; letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--color-fg-muted);
    }
    .so-soon__chip {
      font-family: 'Lexend', sans-serif;
      font-size: 9px; font-weight: 600; letter-spacing: 0.08em;
      text-transform: uppercase;
      padding: 4px 8px; border-radius: var(--radius-full);
      background: rgba(255, 255, 255, 0.06);
      color: rgba(255, 255, 255, 0.5);
      white-space: nowrap;
    }
  `],
})
export class SoSoonStripComponent {
  label = input.required<string>();
  chips = input.required<readonly string[]>();
}
