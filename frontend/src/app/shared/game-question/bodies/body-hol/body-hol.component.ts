import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { QuestionRevealComponent } from '../../../question-reveal/question-reveal';
import type { HolMeta, QuestionData, RevealResult } from '../../game-question.types';

type HolDirection = 'higher' | 'lower';

/**
 * <so-body-hol> — HIGHER_OR_LOWER body.
 *
 *   <so-body-hol
 *     [question]="q"
 *     [reveal]="reveal()"
 *     [revealResult]="result()"
 *     [submitting]="submitting()"
 *     (pick)="onPick($event)"
 *     (nextClicked)="next()"
 *   />
 *
 * Pivot stat card (HUGE accent number) · "Did X have HIGHER or LOWER … "
 * sentence · two big tappable cards.  No submit step — tapping a card
 * fires `pick` immediately (the answer IS the choice).
 *
 * Pivot/candidate fields come from `question.hol_meta` (preferred); when
 * absent the body falls back to parsing what it can out of
 * `question_text` and rendering a degraded but usable card.
 *
 * Reveal additions:
 *   • Adds a small "ACTUAL: <name>" card above the buttons showing
 *     `revealResult.candidate_stat` so users see the real answer next
 *     to their pick (no need to scrape `explanation`).
 *   • The shared <app-question-reveal> renders below for explanation +
 *     ELO delta + Next button.
 */
@Component({
  selector: 'so-body-hol',
  standalone: true,
  imports: [QuestionRevealComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `
    @if (pivot(); as p) {
      <!-- Structured layout — backend supplied hol_meta -->
      <section class="so-bh__pivot" aria-label="Reference stat">
        <div class="so-bh__pivot-label">{{ p.pivot_label }}</div>
        <div class="so-bh__pivot-name">{{ p.pivot_name }}</div>
        <div class="so-bh__pivot-stat">{{ p.pivot_stat }}</div>
      </section>

      <h2 class="so-bh__question">
        Did <strong>{{ p.candidate_name }}</strong> have
        <strong>HIGHER</strong> or <strong>LOWER</strong>
        {{ p.candidate_label }}?
      </h2>

      @if (reveal() && actualStat() != null) {
        <div class="so-bh__actual">
          <div class="so-bh__actual-label">actual: {{ p.candidate_name }}</div>
          <div class="so-bh__actual-stat">{{ actualStat() }}</div>
        </div>
      }
    } @else {
      <!-- Fallback — hol_meta missing on the payload, render the raw
           question_text so the player can still see what's being asked. -->
      <h2 class="so-bh__question">{{ question().question_text }}</h2>
    }

    <!-- Two big tap cards -->
    <div class="so-bh__choices">
      <button type="button"
              class="so-bh__btn so-bh__btn--higher"
              [class]="btnClass('higher')"
              [attr.data-correct]="btnClass('higher') === 'so-bh__btn--correct' ? 'true' : null"
              (click)="choose('higher')"
              [disabled]="reveal() || submitting()">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"
             stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M5 15l7-7 7 7"/>
        </svg>
        <span class="so-bh__btn-label">HIGHER</span>
      </button>

      <button type="button"
              class="so-bh__btn so-bh__btn--lower"
              [class]="btnClass('lower')"
              [attr.data-correct]="btnClass('lower') === 'so-bh__btn--correct' ? 'true' : null"
              (click)="choose('lower')"
              [disabled]="reveal() || submitting()">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"
             stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 9l-7 7-7-7"/>
        </svg>
        <span class="so-bh__btn-label">LOWER</span>
      </button>
    </div>

    @if (reveal() && revealResult(); as r) {
      <app-question-reveal
        renderMode="text"
        [correct]="r.correct"
        [userAnswer]="r.user_answer ?? ''"
        [correctAnswer]="r.correct_answer"
        [explanation]="r.explanation"
        [eloChange]="r.score_change ?? r.elo_change"
        (nextClicked)="nextClicked.emit()"/>
    }
  `,
  styleUrl: './body-hol.component.scss',
})
export class BodyHolComponent {
  readonly question = input.required<QuestionData>();
  readonly reveal = input<boolean>(false);
  readonly revealResult = input<RevealResult | null>(null);
  readonly submitting = input<boolean>(false);

  readonly pick = output<HolDirection>();
  readonly nextClicked = output<void>();

  /**
   * Structured pivot/candidate fields. Returns null when the backend
   * didn't send `hol_meta` so the template can fall back to rendering
   * `question_text` directly instead of showing dashes (`—`) where the
   * pivot stat should be.
   */
  readonly pivot = computed<HolMeta | null>(() => this.question().hol_meta ?? null);

  readonly actualStat = computed<number | string | null>(() => {
    const r = this.revealResult();
    if (!r) return null;
    return r.candidate_stat ?? null;
  });

  /** Direction the user picked, derived from `revealResult.user_answer`. */
  readonly userChoice = computed<HolDirection | null>(() => {
    const a = this.revealResult()?.user_answer?.toLowerCase();
    if (a === 'higher' || a === 'lower') return a;
    return null;
  });

  /** Direction that's correct, derived from `revealResult.correct_answer`. */
  readonly correctChoice = computed<HolDirection | null>(() => {
    const a = this.revealResult()?.correct_answer?.toLowerCase();
    if (a === 'higher' || a === 'lower') return a;
    return null;
  });

  btnClass(dir: HolDirection): string {
    if (!this.reveal()) return '';
    const r = this.revealResult();
    if (!r) return '';
    const isUser = dir === this.userChoice();
    const isCorrect = dir === this.correctChoice();
    if (r.correct && isUser) return 'so-bh__btn--correct';
    if (!r.correct && isUser) return 'so-bh__btn--wrong';
    if (!r.correct && isCorrect) return 'so-bh__btn--answer';
    return 'so-bh__btn--dimmed';
  }

  choose(dir: HolDirection): void {
    if (this.reveal() || this.submitting()) return;
    this.pick.emit(dir);
  }
}
