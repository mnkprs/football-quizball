import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { QuestionRevealComponent } from '../../../question-reveal/question-reveal';
import { TextAnswerInputComponent } from '../../text-answer-input/text-answer-input.component';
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
 *     [heroLoading]="loadingNext()"
 *     (queryChange)="loadSuggestions($event)"
 *     (submit)="submitAnswer($event)"
 *     (nextClicked)="next()"
 *   />
 *
 * Hero crest with a soft glow halo · shared <so-text-answer-input> ·
 * submit. On reveal, swaps `question.image_url` →
 * `revealResult.original_image_url` (the un-modified crest) and pins
 * an "ORIGINAL" pill to the corner.
 *
 * Compose row + autocomplete dropdown live in the shared
 * <so-text-answer-input>. body-logo just owns the hero + the typed
 * query signal (parent owns the suggestion list and filters it).
 */
@Component({
  selector: 'so-body-logo',
  standalone: true,
  imports: [QuestionRevealComponent, TextAnswerInputComponent],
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
      <so-text-answer-input
        [(value)]="query"
        placeholder="Club name"
        ariaLabel="Club name"
        [centeredWhenEmpty]="true"
        [suggestions]="suggestions()"
        [showSuggestions]="showSuggestions()"
        [submitting]="submitting()"
        (queryChange)="onQueryChange($event)"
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

  onSubmit(value: string): void {
    this.submit.emit(value);
  }
}
