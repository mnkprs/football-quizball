import { ChangeDetectionStrategy, Component, effect, input, output, signal } from '@angular/core';
import { QuestionRevealComponent } from '../../../question-reveal/question-reveal';
import { TextAnswerInputComponent } from '../../text-answer-input/text-answer-input.component';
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
 * Question card · shared <so-text-answer-input> · post-reveal block.
 * Compose row is the canonical text-answer input shared with body-logo
 * and body-player-id — no per-body input duplication.
 */
@Component({
  selector: 'so-body-classic',
  standalone: true,
  imports: [QuestionRevealComponent, TextAnswerInputComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `
    <div class="so-bc__card"
         [attr.data-correct]="reveal() && revealResult()?.correct ? 'true' : null">
      <h2 class="so-bc__text">{{ question().question_text }}</h2>
    </div>

    @if (!reveal()) {
      <so-text-answer-input
        [(value)]="answerText"
        placeholder="Type your answer"
        ariaLabel="Your answer"
        [submitting]="submitting()"
        (queryChange)="queryChange.emit($event)"
        (submit)="onTextSubmit($event)"/>
    } @else if (revealResult(); as r) {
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
  /** Bubbles the live typed value so hosts can auto-submit on timeout. */
  readonly queryChange = output<string>();

  readonly answerText = signal<string>('');

  constructor() {
    // Reset whenever the question changes
    effect(() => {
      this.question();
      this.answerText.set('');
    });
  }

  onTextSubmit(value: string): void {
    this.submit.emit(value);
  }
}
