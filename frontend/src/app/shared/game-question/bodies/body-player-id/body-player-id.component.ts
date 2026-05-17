import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { QuestionRevealComponent } from '../../../question-reveal/question-reveal';
import { TextAnswerInputComponent } from '../../text-answer-input/text-answer-input.component';
import type { CareerEntry, QuestionData, RevealResult } from '../../game-question.types';

/**
 * <so-body-player-id> — PLAYER_ID body.
 *
 *   <so-body-player-id
 *     [question]="q"
 *     [reveal]="reveal()"
 *     [revealResult]="result()"
 *     [submitting]="submitting()"
 *     (submit)="submitAnswer($event)"
 *     (nextClicked)="next()"
 *   />
 *
 * Layout:
 *   • Header card with a vertical career-path rail (dot per entry)
 *   • Each entry: club name, optional LOAN pill, from–to range
 *   • Shared <so-text-answer-input> compose row
 *
 * Fallback — when `question.career_path` is empty or missing, the rail
 * is hidden and we render `question.question_text` instead so the body
 * doesn't crash on legacy payloads.
 *
 * Note: previously declared `[suggestions]` / `[showSuggestions]` /
 * `(queryChange)` inputs/outputs were never wired by any caller (no
 * backend roster feed exists yet). Removed to delete dead surface —
 * re-add via the shared text-answer-input pattern when a player-name
 * roster ships.
 */
@Component({
  selector: 'so-body-player-id',
  standalone: true,
  imports: [QuestionRevealComponent, TextAnswerInputComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `
    <section class="so-bp__card"
             [attr.data-correct]="reveal() && revealResult()?.correct ? 'true' : null">
      @if (question().image_url) {
        <figure class="so-bp__hero" aria-hidden="true">
          <img class="so-bp__hero-img"
               [src]="question().image_url"
               alt=""
               draggable="false"/>
        </figure>
      }
      <header class="so-bp__eyebrow">Guess this player from his career path</header>

      @if (career().length > 0) {
        <ol class="so-bp__rail">
          @for (entry of career(); track $index) {
            <li class="so-bp__entry"
                [class.so-bp__entry--loan]="entry.is_loan">
              <span class="so-bp__dot" aria-hidden="true"></span>
              <div class="so-bp__row">
                <span class="so-bp__club">{{ entry.club }}</span>
                @if (entry.is_loan) {
                  <span class="so-bp__loan">LOAN</span>
                }
                <span class="so-bp__years">{{ entry.from }} – {{ entry.to }}</span>
              </div>
            </li>
          }
        </ol>
      } @else {
        <p class="so-bp__fallback">{{ question().question_text }}</p>
      }
    </section>

    @if (!reveal()) {
      <so-text-answer-input
        [(value)]="query"
        placeholder="Player name"
        ariaLabel="Player name"
        [submitting]="submitting()"
        (queryChange)="queryChange.emit($event)"
        (submit)="onSubmit($event)"/>
    } @else if (revealResult(); as r) {
      <app-question-reveal
        renderMode="text"
        [correct]="r.correct"
        [userAnswer]="r.user_answer ?? query()"
        [correctAnswer]="r.correct_answer"
        [explanation]="r.explanation"
        [eloChange]="r.score_change ?? r.elo_change"
        (nextClicked)="nextClicked.emit()"/>
    }
  `,
  styleUrl: './body-player-id.component.scss',
})
export class BodyPlayerIdComponent {
  readonly question = input.required<QuestionData>();
  readonly reveal = input<boolean>(false);
  readonly revealResult = input<RevealResult | null>(null);
  readonly submitting = input<boolean>(false);

  readonly submit = output<string>();
  readonly nextClicked = output<void>();
  /** Bubbles the live typed value so hosts can auto-submit on timeout. */
  readonly queryChange = output<string>();

  readonly query = signal<string>('');
  readonly career = computed<CareerEntry[]>(() => this.question().career_path ?? []);

  constructor() {
    effect(() => { this.question(); this.query.set(''); });
  }

  onSubmit(value: string): void { this.submit.emit(value); }
}
