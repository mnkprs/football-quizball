// so-quiz-tile — 232×140 artwork tile for horizontal shelves (quiz + ranked).
// Category/mode-toned badge top-left; the top-right slot carries either a
// dark-glass lock chip (Points cost) or a dark-glass stat chip ("4W · 2L",
// "ELO 1240") in the mode color. Dim-not-hide locked treatment. Tap always
// emits `pressed` (except `disabled` SOON tiles); the PARENT decides whether
// that routes into the mode or opens the Points unlock dialog.

import { Component, ChangeDetectionStrategy, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';

/** Badge color pair. red/cyan/mint = catalog categories (event/competition/
 *  club); gold = Solo Ranked; soon = quiet roadmap tease. */
export type SoQuizTileTone = 'red' | 'cyan' | 'mint' | 'gold' | 'soon';

/** Mode color of the stat chip's text (dark-glass background). */
export type SoQuizTileStatTone = 'red' | 'gold';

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
  /** Stat chip in the top-right slot (mutually exclusive with `locked` in
   *  practice — stat wins when both are set). Hidden when empty/undefined. */
  stat?: string;
  statTone?: SoQuizTileStatTone;
  /** SOON tile: dimmed art, no press state, no navigation. */
  disabled?: boolean;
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

  onClick(): void {
    if (!this.item().disabled) this.pressed.emit();
  }
}
