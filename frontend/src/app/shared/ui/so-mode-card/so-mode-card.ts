import { Component, ChangeDetectionStrategy, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SoChipComponent, SoChipVariant } from '../so-chip/so-chip';

@Component({
  selector: 'so-mode-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, SoChipComponent],
  templateUrl: './so-mode-card.html',
  styleUrl: './so-mode-card.css',
})
export class SoModeCardComponent {
  title    = input.required<string>();
  subtitle = input<string>();
  badge    = input<string>();
  /** Chip style for the badge. The FEATURED hero uses 'accent-glass'. */
  badgeVariant = input<SoChipVariant>('overlay');
  image    = input<string>();
  accent   = input<string>('var(--color-accent)');
  height   = input<number>(180);
  /** Flagship treatment: floodlit glow + lighter art overlay. Home hero only —
   *  the one element on the page allowed to carry --floodlit-glow. */
  glow     = input<boolean>(false);
  /** Show a locked affordance (lock chip + dim). Card still emits `pressed` so the
   *  parent decides what to do — e.g. open the Stepover Points unlock modal. */
  locked   = input<boolean>(false);
  /** Stepover Points cost shown on the lock chip when `locked`. Null hides the number. */
  cost     = input<number | null>(null);
  pressed  = output<void>();
}
