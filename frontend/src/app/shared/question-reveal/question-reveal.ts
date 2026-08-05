import { Component, ChangeDetectionStrategy, computed, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';

/**
 * Shared post-answer reveal block. Used by /solo, /logo-quiz, and (future)
 * /blitz + /duel-play so the end-of-question UX stays consistent across modes.
 *
 * Two render modes:
 * - 'text'   → strikethrough user answer + connector + correct answer card
 *              (for text-input flows: CLASSIC, LOGO_QUIZ, PLAYER_ID, GUESS_SCORE)
 * - 'options' → no strikethrough pair (MC options already show correct/wrong)
 *              → footer only: explanation + ELO + NEXT
 */
@Component({
  selector: 'app-question-reveal',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './question-reveal.html',
  styleUrl: './question-reveal.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuestionRevealComponent {
  renderMode = input<'text' | 'options'>('text');
  correct = input.required<boolean>();
  userAnswer = input<string>('');
  correctAnswer = input.required<string>();
  explanation = input<string | undefined>(undefined);
  eloChange = input<number | undefined>(undefined);
  /**
   * Unit label for the delta ("ELO" for rating modes, "SCORE" for solo
   * normal's ±Score). Never "Points"/"PTS" for Score — that word is reserved
   * for the Stepover Points wallet currency.
   */
  deltaLabel = input<string>('ELO');

  /**
   * Whether the delta chip should read as a gain. A zero delta is ambiguous —
   * solo normal floors the session Score at 0, so a WRONG answer at 0 yields
   * score_change: 0 — and treating `>= 0` as a gain painted a green
   * "+0 SCORE gained" chip on a miss. Fall back to the actual outcome.
   */
  readonly deltaIsGain = computed(() => {
    const d = this.eloChange();
    if (d === undefined) return false;
    return d > 0 || (d === 0 && this.correct());
  });

  nextClicked = output<void>();

  onNext(): void {
    this.nextClicked.emit();
  }
}
