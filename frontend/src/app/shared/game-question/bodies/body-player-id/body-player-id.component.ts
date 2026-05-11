import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { QuestionRevealComponent } from '../../../question-reveal/question-reveal';
import type { CareerEntry, QuestionData, RevealResult } from '../../game-question.types';

/**
 * <so-body-player-id> — PLAYER_ID body.
 *
 *   <so-body-player-id
 *     [question]="q"
 *     [reveal]="reveal()"
 *     [revealResult]="result()"
 *     [submitting]="submitting()"
 *     [suggestions]="suggestions()"
 *     [showSuggestions]="suggestionsOpen()"
 *     (queryChange)="loadSuggestions($event)"
 *     (submit)="submitAnswer($event)"
 *     (nextClicked)="next()"
 *   />
 *
 * Layout:
 *   • Header card with a vertical career-path rail (dot per entry)
 *   • Each entry: club name, optional LOAN pill, from–to range
 *   • Player-name input + autocomplete dropdown
 *
 * Fallback — when `question.career_path` is empty or missing, the rail
 * is hidden and we render `question.question_text` instead so the body
 * doesn't crash on legacy payloads.
 */
@Component({
  selector: 'so-body-player-id',
  standalone: true,
  imports: [FormsModule, QuestionRevealComponent],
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
      <div class="so-bp__compose">
        <div class="so-bp__field">
          @if (showSuggestions() && suggestions().length > 0) {
            <ul class="so-bp__dropdown" role="listbox">
              @for (s of suggestions(); track s) {
                <li class="so-bp__suggestion"
                    role="option"
                    (mousedown)="pickSuggestion(s)">{{ s }}</li>
              }
            </ul>
          }
          <input
            class="so-bp__input"
            type="text"
            [(ngModel)]="query"
            (ngModelChange)="onQueryChange($event)"
            (keyup.enter)="trySubmit()"
            [disabled]="submitting()"
            placeholder="Player name"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="words"
            spellcheck="false"
            aria-label="Player name"/>
        </div>
        <button type="button"
                class="so-bp__submit"
                (click)="trySubmit()"
                [disabled]="!canSubmit() || submitting()">
          @if (submitting()) {
            <span class="so-bp__spinner" aria-hidden="true"></span>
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
  readonly suggestions = input<string[]>([]);
  readonly showSuggestions = input<boolean>(false);

  readonly queryChange = output<string>();
  readonly submit = output<string>();
  readonly nextClicked = output<void>();

  readonly query = signal<string>('');
  readonly canSubmit = computed(() => this.query().trim().length > 0);
  readonly career = computed<CareerEntry[]>(() => this.question().career_path ?? []);

  constructor() {
    effect(() => { this.question(); this.query.set(''); });
  }

  onQueryChange(v: string): void { this.queryChange.emit(v); }
  pickSuggestion(s: string): void {
    this.query.set(s);
    this.queryChange.emit(s);
  }
  trySubmit(): void {
    if (!this.canSubmit() || this.submitting() || this.reveal()) return;
    this.submit.emit(this.query().trim());
  }
}
