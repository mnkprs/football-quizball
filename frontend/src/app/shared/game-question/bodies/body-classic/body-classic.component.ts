import { ChangeDetectionStrategy, Component, computed, input, output, signal, effect } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { QuestionRevealComponent } from '../../../question-reveal/question-reveal';
import type { QuestionData, RevealResult } from '../../game-question.types';

/**
 * <so-body-classic> — text-input body for CLASSIC questions.
 *
 *   <so-body-classic
 *     [question]="q"
 *     [reveal]="reveal()"
 *     [revealResult]="result()"
 *     [submitting]="submitting()"
 *     (submit)="submit($event)"
 *     (nextClicked)="next()"
 *   />
 *
 * Question card · text input · submit. On reveal, swaps in the
 * shared <app-question-reveal> block which shows correctness, the
 * accepted answer, explanation and ELO delta.
 *
 * Uses ngModel — the typed answer lives in a local signal so the parent
 * doesn't need to reach in. The shell only sees the final string.
 */
@Component({
  selector: 'so-body-classic',
  standalone: true,
  imports: [FormsModule, QuestionRevealComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `
    <div class="so-bc__card"
         [attr.data-correct]="reveal() && revealResult()?.correct ? 'true' : null">
      <h2 class="so-bc__text">{{ question().question_text }}</h2>
    </div>

    @if (!reveal()) {
      <div class="so-bc__compose">
        <input
          class="so-bc__input"
          type="text"
          [(ngModel)]="answerText"
          (keyup.enter)="trySubmit()"
          [disabled]="submitting()"
          placeholder="Type your answer"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="words"
          spellcheck="false"
          aria-label="Your answer"/>

        <button type="button"
                class="so-bc__submit"
                (click)="trySubmit()"
                [disabled]="!canSubmit() || submitting()">
          @if (submitting()) {
            <span class="so-bc__spinner" aria-hidden="true"></span>
            <span>Submitting…</span>
          } @else {
            <span>Submit</span>
          }
        </button>
      </div>
    }

    @if (reveal() && revealResult(); as r) {
      <app-question-reveal
        renderMode="text"
        [correct]="r.correct"
        [userAnswer]="r.user_answer ?? answerText()"
        [correctAnswer]="r.correct_answer"
        [explanation]="r.explanation"
        [eloChange]="r.score_change ?? r.elo_change"
        (nextClicked)="nextClicked.emit()"/>
    }
  `,
  styleUrl: './body-classic.component.scss',
})
export class BodyClassicComponent {
  readonly question = input.required<QuestionData>();
  readonly reveal = input<boolean>(false);
  readonly revealResult = input<RevealResult | null>(null);
  readonly submitting = input<boolean>(false);

  readonly submit = output<string>();
  readonly nextClicked = output<void>();

  readonly answerText = signal<string>('');
  readonly canSubmit = computed(() => this.answerText().trim().length > 0);

  constructor() {
    // Reset whenever the question changes
    effect(() => {
      this.question();
      this.answerText.set('');
    });
  }

  trySubmit(): void {
    if (!this.canSubmit() || this.submitting() || this.reveal()) return;
    this.submit.emit(this.answerText().trim());
  }
}
