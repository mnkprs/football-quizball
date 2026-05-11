import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { QuestionRevealComponent } from '../../../question-reveal/question-reveal';
import type { QuestionData, RevealResult, Top5State } from '../../game-question.types';

/**
 * <so-body-top-5> — TOP_5 body.
 *
 *   <so-body-top-5
 *     [question]="q"
 *     [reveal]="reveal()"
 *     [revealResult]="result()"
 *     [submitting]="submitting()"
 *     [state]="top5State()"           // {filledSlots, wrongGuesses, …}
 *     [livesMax]="2"
 *     [canBank]="state.filledCount >= 1 && state.filledCount < 5"
 *     (guess)="submitGuess($event)"
 *     (bank)="bank()"
 *     (nextClicked)="next()"
 *   />
 *
 * Layout:
 *   • Header: "TOP 5" eyebrow + prompt + lives (♥) on the right
 *   • 5 slot rows — number, name+stat when filled, "???" when empty
 *   • Wrong-guess strip below (red chips)
 *   • Single input that auto-routes to its rank — body just emits raw text
 *   • "Stop & bank (n/5)" CTA appears once you have ≥1 correct + < 5 filled
 *
 * The body is stateless — parent owns the slot grid and lives. We only
 * own the typed query string between keystrokes.
 */
@Component({
  selector: 'so-body-top-5',
  standalone: true,
  imports: [FormsModule, QuestionRevealComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `
    <header class="so-bt__header">
      <div class="so-bt__title">
        <div class="so-bt__eyebrow">TOP 5</div>
        <h2 class="so-bt__prompt">{{ question().question_text }}</h2>
      </div>
      <div class="so-bt__lives" aria-label="Lives remaining">
        <span class="so-bt__lives-label">Lives</span>
        @for (i of livesArray(); track $index) {
          <span class="so-bt__heart"
                [class.so-bt__heart--gone]="$index >= livesLeft()"
                aria-hidden="true">♥</span>
        }
      </div>
    </header>

    <ol class="so-bt__slots">
      @for (slot of state().filledSlots; track $index) {
        <li class="so-bt__slot"
            [class.so-bt__slot--filled]="!!slot">
          <span class="so-bt__rank">{{ $index + 1 }}</span>
          @if (slot) {
            <span class="so-bt__name">{{ slot.name }}</span>
            <span class="so-bt__stat">({{ slot.stat }})</span>
          } @else {
            <span class="so-bt__placeholder">???</span>
          }
        </li>
      }
    </ol>

    @if (state().wrongGuesses.length > 0) {
      <section class="so-bt__wrong">
        <div class="so-bt__wrong-label">Not in the top 5</div>
        @for (w of state().wrongGuesses; track $index) {
          <div class="so-bt__wrong-item">
            <span aria-hidden="true">✗</span>
            <span>{{ w.name }}</span>
          </div>
        }
      </section>
    }

    @if (!reveal() && !state().complete) {
      <div class="so-bt__compose">
        <input
          class="so-bt__input"
          type="text"
          [(ngModel)]="query"
          (keyup.enter)="tryGuess()"
          [disabled]="submitting()"
          placeholder="Type a name…"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="words"
          spellcheck="false"
          aria-label="Player name"/>
        <button type="button"
                class="so-bt__guess"
                (click)="tryGuess()"
                [disabled]="!canGuess() || submitting()">Guess</button>
      </div>
      <p class="so-bt__hint">Your answer is auto-matched to its rank.</p>

      @if (canBank()) {
        <button type="button"
                class="so-bt__bank"
                (click)="bank.emit()"
                [disabled]="submitting()">
          Stop &amp; bank ({{ state().filledCount }}/5)
        </button>
      }
    }

    @if (reveal() || state().complete) {
      @if (state().won) {
        <div class="so-bt__result so-bt__result--win" data-correct="true">
          <div class="so-bt__result-headline">All 5 Found!</div>
          @if (revealResult()?.score_change != null) {
            <div class="so-bt__result-delta">+{{ revealResult()!.score_change }} pts</div>
          }
        </div>
      } @else {
        <div class="so-bt__result so-bt__result--lose">
          <div class="so-bt__result-headline">Round over</div>
          <div class="so-bt__result-sub">
            Found {{ state().filledCount }}/5
            @if (revealResult()?.score_change != null) {
              · {{ revealResult()!.score_change! >= 0 ? '+' : '' }}{{ revealResult()!.score_change }} pts
            }
          </div>
        </div>
      }

      @if (revealResult(); as r) {
        <app-question-reveal
          renderMode="text"
          [correct]="r.correct"
          [correctAnswer]="r.correct_answer"
          [explanation]="r.explanation"
          [eloChange]="r.score_change ?? r.elo_change"
          (nextClicked)="nextClicked.emit()"/>
      }
    }
  `,
  styleUrl: './body-top-5.component.scss',
})
export class BodyTop5Component {
  readonly question = input.required<QuestionData>();
  readonly reveal = input<boolean>(false);
  readonly revealResult = input<RevealResult | null>(null);
  readonly submitting = input<boolean>(false);
  readonly state = input.required<Top5State>();
  readonly livesMax = input<number>(2);
  /** Parent decides — usually `1 ≤ filled < 5` and not yet revealed. */
  readonly canBank = input<boolean>(false);

  readonly guess = output<string>();
  readonly bank = output<void>();
  readonly nextClicked = output<void>();

  readonly query = signal<string>('');
  readonly canGuess = computed(() => this.query().trim().length > 0);

  readonly livesArray = computed(() => Array.from({ length: this.livesMax() }, (_, i) => i));
  readonly livesLeft = computed(() => Math.max(0, this.livesMax() - this.state().wrongCount));

  constructor() {
    effect(() => { this.question(); this.query.set(''); });
  }

  tryGuess(): void {
    if (!this.canGuess() || this.submitting() || this.reveal()) return;
    const q = this.query().trim();
    this.query.set('');
    this.guess.emit(q);
  }
}
