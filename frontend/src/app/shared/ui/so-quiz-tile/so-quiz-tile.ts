// so-quiz-tile — 232×140 artwork tile for the horizontal quiz shelf.
// Category-toned badge top-left, dark-glass lock chip (Points cost) top-right,
// dim-not-hide locked treatment. Tap always emits `pressed`; the PARENT decides
// whether that routes into the quiz or opens the Points unlock dialog.

import { Component, ChangeDetectionStrategy, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';

/** Badge color pair, keyed to the catalog category (event/competition/club). */
export type SoQuizTileTone = 'red' | 'cyan' | 'mint';

/** View model consumed by so-quiz-tile / so-quiz-shelf. Feature code (home)
 *  maps its catalog entries into this shape so shared/ui stays decoupled. */
export interface SoQuizShelfItem {
  id: string;
  title: string;
  subtitle?: string;
  image?: string;
  badge?: string;
  tone?: SoQuizTileTone;
  locked?: boolean;
  /** Stepover Points cost shown on the lock chip when `locked`. */
  cost?: number | null;
}

@Component({
  selector: 'so-quiz-tile',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule],
  templateUrl: './so-quiz-tile.html',
  styleUrl: './so-quiz-tile.css',
})
export class SoQuizTileComponent {
  item = input.required<SoQuizShelfItem>();
  /** Single-entry shelf fallback: tile fills the full rail width. */
  stretch = input<boolean>(false);
  pressed = output<void>();
}
