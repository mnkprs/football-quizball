import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from '@angular/core';
import { QuestionRevealComponent } from '../../../question-reveal/question-reveal';
import type { QuestionData, RevealResult } from '../../game-question.types';

type RevealMark = 'correct' | 'wrong' | 'correct-revealed' | null;

/**
 * <so-body-mc> — multiple-choice body.
 *
 *   <so-body-mc
 *     [question]="q"
 *     [reveal]="reveal()"
 *     [revealResult]="result()"
 *     [submitting]="submitting()"
 *     [blitzMode]="false"
 *     [hiddenOptions]="fiftyFiftyHidden()"
 *     (optionTapped)="pick($event)"
 *     (nextClicked)="next()"
 *   />
 *
 * Question card · 2–4 lettered option buttons · post-answer reveal block.
 *
 * Reveal labels match the canvas exactly:
 *   • correct pick           → "CORRECT"
 *   • wrong pick             → "YOUR PICK"
 *   • un-picked correct      → "ANSWER"
 *
 * `hiddenOptions` removes options consumed by 50/50 — the shell passes
 * the two wrong options it cleared so this body stays category-pure.
 */
@Component({
  selector: 'so-body-mc',
  standalone: true,
  imports: [QuestionRevealComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `
    <div class="so-bm__card">
      <h2 class="so-bm__text">{{ question().question_text }}</h2>
    </div>

    <div class="so-bm__options" role="radiogroup">
      @for (option of visibleOptions(); track option; let i = $index) {
        <button type="button"
                class="so-bm__option"
                [class]="optionClass(option)"
                [attr.data-correct]="revealMark(option) === 'correct' ? 'true' : null"
                (click)="selectOption(option)"
                [disabled]="submitting() || reveal()"
                [attr.aria-label]="'Option ' + letter(i) + ': ' + option"
                role="radio"
                [attr.aria-checked]="selected() === option">
          <span class="so-bm__letter">{{ letter(i) }}</span>
          <span class="so-bm__label">{{ option }}</span>

          @switch (revealMark(option)) {
            @case ('correct') {
              <span class="so-bm__chip so-bm__chip--correct">
                <span class="so-bm__icon so-bm__icon--check" aria-hidden="true"></span>
                <span class="so-bm__chip-label">CORRECT</span>
              </span>
            }
            @case ('wrong') {
              <span class="so-bm__chip so-bm__chip--wrong">
                <span class="so-bm__icon so-bm__icon--cross" aria-hidden="true"></span>
                <span class="so-bm__chip-label">YOUR PICK</span>
              </span>
            }
            @case ('correct-revealed') {
              <span class="so-bm__chip so-bm__chip--answer">
                <span class="so-bm__icon so-bm__icon--check" aria-hidden="true"></span>
                <span class="so-bm__chip-label">ANSWER</span>
              </span>
            }
          }
        </button>
      }
    </div>

    @if (reveal() && revealResult(); as r) {
      <app-question-reveal
        renderMode="options"
        [correct]="r.correct"
        [correctAnswer]="r.correct_answer"
        [explanation]="r.explanation"
        [eloChange]="r.score_change ?? r.elo_change"
        [deltaLabel]="deltaLabel()"
        (nextClicked)="nextClicked.emit()"/>
    }
  `,
  styleUrl: './body-mc.component.scss',
})
export class BodyMcComponent {
  readonly question = input.required<QuestionData>();
  readonly reveal = input<boolean>(false);
  readonly revealResult = input<RevealResult | null>(null);
  readonly submitting = input<boolean>(false);
  /** Tap fires upward immediately without a local "selected" pending state. */
  readonly blitzMode = input<boolean>(false);
  /** Options removed by 50/50 — filtered out before render. */
  readonly hiddenOptions = input<string[]>([]);
  /** Reveal delta unit — "ELO" (rating modes) or "SCORE" (solo normal). */
  readonly deltaLabel = input<string>('ELO');

  readonly optionTapped = output<string>();
  readonly nextClicked = output<void>();

  /**
   * The player's pending pick, reset whenever the question changes. The same
   * component instance is reused for every question of a session, so a plain
   * signal leaked the previous pick: an identical option string rendered
   * pre-selected on the next question, and on a timeout (where user_answer is
   * undefined) revealMark stamped "your pick" on an answer never given.
   */
  readonly selected = linkedSignal<string | undefined, string | null>({
    source: () => this.question()?.question_id,
    computation: () => null,
  });

  readonly visibleOptions = computed<string[]>(() => {
    const all = this.question().options ?? [];
    const hidden = new Set(this.hiddenOptions());
    return all.filter(o => !hidden.has(o));
  });

  letter(i: number): string { return 'ABCD'[i] ?? String(i + 1); }

  revealMark(option: string): RevealMark {
    if (!this.reveal()) return null;
    const r = this.revealResult();
    if (!r) return null;
    const isCorrectAnswer = option === r.correct_answer;
    // On a timeout there IS no user answer — never fall back to local state,
    // which would blame the player for a pick they didn't make.
    const isUserChoice =
      option === (r.user_answer ?? (r.timed_out ? null : this.selected()));
    if (r.correct && isCorrectAnswer) return 'correct';
    if (!r.correct && isUserChoice) return 'wrong';
    if (!r.correct && isCorrectAnswer) return 'correct-revealed';
    return null;
  }

  optionClass(option: string): string {
    const mark = this.revealMark(option);
    if (mark === 'correct')          return 'so-bm__option--correct';
    if (mark === 'wrong')            return 'so-bm__option--wrong';
    if (mark === 'correct-revealed') return 'so-bm__option--answer';
    if (this.reveal())                return 'so-bm__option--dimmed';
    return this.selected() === option ? 'so-bm__option--selected' : '';
  }

  selectOption(option: string): void {
    if (this.reveal() || this.submitting()) return;
    if (!this.blitzMode()) this.selected.set(option);
    this.optionTapped.emit(option);
  }

  /** @deprecated The pick now resets automatically on question change. */
  resetSelection(): void { this.selected.set(null); }
}
