import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { QuestionRevealComponent } from '../../../question-reveal/question-reveal';
import type { QuestionData, RevealResult } from '../../game-question.types';

/**
 * <so-body-logo> — LOGO_QUIZ body.
 *
 *   <so-body-logo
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
 * Hero crest with a soft glow halo · "Club name" autocomplete · submit.
 * On reveal, swaps `question.image_url` → `revealResult.original_image_url`
 * (the un-modified crest) and pins an "ORIGINAL" pill to the corner.
 *
 * Suggestions render in a dropdown ABOVE the input — keyboards on mobile
 * cover the bottom half of the screen, so opening upward is the only
 * option that stays visible.  Parent owns the suggestion list (it knows
 * the team dictionary); this body just emits `queryChange` on every
 * keystroke and renders whatever it gets back.
 */
@Component({
  selector: 'so-body-logo',
  standalone: true,
  imports: [FormsModule, QuestionRevealComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `
    <div class="so-bl__hero"
         [class.so-bl__hero--loading]="heroLoading()"
         [attr.data-correct]="reveal() && revealResult()?.correct ? 'true' : null">
      <div class="so-bl__halo" aria-hidden="true"></div>

      <div class="so-bl__crest">
        <img
          class="so-bl__crest-img"
          [class.so-bl__crest-img--reveal]="showOriginal()"
          [src]="crestUrl()"
          [alt]="crestAlt()"
          draggable="false"/>

        @if (showOriginal()) {
          <span class="so-bl__pill">ORIGINAL</span>
        }

        @if (heroLoading()) {
          <div class="so-bl__crest-loader" role="status" aria-label="Loading next logo">
            <span class="so-bl__crest-spinner" aria-hidden="true"></span>
          </div>
        }
      </div>

      <h2 class="so-bl__prompt">{{ question().question_text || 'Name the club' }}</h2>
    </div>

    @if (!reveal()) {
      <div class="so-bl__compose">
        <div class="so-bl__field">
          @if (showSuggestions() && suggestions().length > 0) {
            <ul class="so-bl__dropdown" role="listbox">
              @for (s of suggestions(); track s) {
                <li class="so-bl__suggestion"
                    role="option"
                    (mousedown)="pickSuggestion(s)">{{ s }}</li>
              }
            </ul>
          }
          <input
            class="so-bl__input"
            [class.so-bl__input--empty]="!query()"
            type="text"
            [(ngModel)]="query"
            (ngModelChange)="onQueryChange($event)"
            (keyup.enter)="trySubmit()"
            [disabled]="submitting()"
            placeholder="Club name"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="words"
            spellcheck="false"
            aria-label="Club name"/>
        </div>

        <button type="button"
                class="so-bl__submit"
                (click)="trySubmit()"
                [disabled]="!canSubmit() || submitting()">
          @if (submitting()) {
            <span class="so-bl__spinner" aria-hidden="true"></span>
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
  styleUrl: './body-logo.component.scss',
})
export class BodyLogoComponent {
  readonly question = input.required<QuestionData>();
  readonly reveal = input<boolean>(false);
  readonly revealResult = input<RevealResult | null>(null);
  readonly submitting = input<boolean>(false);
  /** Parent-supplied autocomplete results (already filtered/ranked). */
  readonly suggestions = input<string[]>([]);
  /** Whether to show the dropdown — parent decides (e.g. on focus). */
  readonly showSuggestions = input<boolean>(false);
  /** Hero-image-scoped loader (mid-session next-question fetch in flight). */
  readonly heroLoading = input<boolean>(false);

  readonly queryChange = output<string>();
  readonly submit = output<string>();
  readonly nextClicked = output<void>();

  readonly query = signal<string>('');
  readonly canSubmit = computed(() => this.query().trim().length > 0);

  /** Reveal flips to the original crest when one is supplied. */
  readonly showOriginal = computed(() => {
    if (!this.reveal()) return false;
    return !!this.revealResult()?.original_image_url
        || !!this.question().original_image_url;
  });

  /** Source for the <img> — falls back to question crest. */
  readonly crestUrl = computed(() => {
    if (this.showOriginal()) {
      return this.revealResult()?.original_image_url
          ?? this.question().original_image_url
          ?? this.question().image_url
          ?? '';
    }
    return this.question().image_url ?? '';
  });

  /**
   * Alt text for the crest image. Generic "Club crest" while the player
   * is guessing (revealing the answer in alt would defeat the purpose);
   * once revealed, switches to the actual club name so screen-reader
   * users get the same answer sighted users do.
   */
  readonly crestAlt = computed<string>(() => {
    if (this.showOriginal()) {
      const answer = this.revealResult()?.correct_answer;
      if (answer) return `${answer} crest`;
    }
    return 'Club crest';
  });

  constructor() {
    // Reset the input whenever the question changes
    effect(() => {
      this.question();
      this.query.set('');
    });
  }

  onQueryChange(v: string): void {
    this.queryChange.emit(v);
  }

  pickSuggestion(s: string): void {
    this.query.set(s);
    this.queryChange.emit(s);
  }

  trySubmit(): void {
    if (!this.canSubmit() || this.submitting() || this.reveal()) return;
    this.submit.emit(this.query().trim());
  }
}
