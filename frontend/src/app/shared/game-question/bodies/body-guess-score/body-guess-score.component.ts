import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { QuestionRevealComponent } from '../../../question-reveal/question-reveal';
import type { MatchMeta, QuestionData, RevealResult, ScoreAnswer } from '../../game-question.types';

/**
 * <so-body-guess-score> — GUESS_SCORE body.
 *
 *   <so-body-guess-score
 *     [question]="q"
 *     [reveal]="reveal()"
 *     [revealResult]="result()"
 *     [submitting]="submitting()"
 *     (submit)="submitScore($event)"          // emits {home, away}
 *     (nextClicked)="next()"
 *   />
 *
 * Layout (top → bottom):
 *   1. Match meta card — competition + date eyebrow, home crest / vs / away crest
 *   2. Score panel  — [home stepper] : [away stepper]
 *   3. CTA          — "Lock score" while idle, switches to standard reveal
 *      block on reveal (reuses <app-question-reveal>).
 *
 * The body owns its score state internally and emits a `ScoreAnswer`
 * struct on submit.  Backend can keep accepting the legacy "1-3" string —
 * the shell flattens before sending.  When `revealResult.correct_answer`
 * comes back as either "h-a" or a JSON-stringified ScoreAnswer, the
 * shared reveal block prints whichever form it gets.
 */
@Component({
  selector: 'so-body-guess-score',
  standalone: true,
  imports: [QuestionRevealComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `
    <!-- Match meta card -->
    <section class="so-bg__meta">
      <div class="so-bg__eyebrow">
        {{ meta().competition }}
        @if (meta().date) { · {{ meta().date }} }
      </div>

      <div class="so-bg__teams">
        <div class="so-bg__team">
          @if (meta().home_crest_url) {
            <img class="so-bg__crest" [src]="meta().home_crest_url" alt="" draggable="false"/>
          } @else {
            <span class="so-bg__crest so-bg__crest--placeholder" aria-hidden="true"></span>
          }
          <span class="so-bg__team-name">{{ meta().home_team }}</span>
          <span class="so-bg__team-side">HOME</span>
        </div>

        <span class="so-bg__vs">vs</span>

        <div class="so-bg__team">
          @if (meta().away_crest_url) {
            <img class="so-bg__crest" [src]="meta().away_crest_url" alt="" draggable="false"/>
          } @else {
            <span class="so-bg__crest so-bg__crest--placeholder" aria-hidden="true"></span>
          }
          <span class="so-bg__team-name">{{ meta().away_team }}</span>
          <span class="so-bg__team-side">AWAY</span>
        </div>
      </div>
    </section>

    <!-- Score panel -->
    <section class="so-bg__score"
             aria-label="Predicted score"
             [attr.data-correct]="reveal() && revealResult()?.correct ? 'true' : null">
      <div class="so-bg__stepper">
        <button type="button"
                class="so-bg__step"
                (click)="bumpHome(1)"
                [disabled]="reveal()"
                aria-label="Increase home score">+</button>
        <span class="so-bg__digit" aria-live="polite">{{ home() }}</span>
        <button type="button"
                class="so-bg__step"
                (click)="bumpHome(-1)"
                [disabled]="reveal() || home() <= 0"
                aria-label="Decrease home score">−</button>
      </div>

      <span class="so-bg__colon">:</span>

      <div class="so-bg__stepper">
        <button type="button"
                class="so-bg__step"
                (click)="bumpAway(1)"
                [disabled]="reveal()"
                aria-label="Increase away score">+</button>
        <span class="so-bg__digit" aria-live="polite">{{ away() }}</span>
        <button type="button"
                class="so-bg__step"
                (click)="bumpAway(-1)"
                [disabled]="reveal() || away() <= 0"
                aria-label="Decrease away score">−</button>
      </div>
    </section>

    @if (!reveal()) {
      <button type="button"
              class="so-bg__lock"
              (click)="trySubmit()"
              [disabled]="submitting()">
        @if (submitting()) {
          <span class="so-bg__spinner" aria-hidden="true"></span>
          <span>Locking…</span>
        } @else {
          <span>Lock score</span>
        }
      </button>
    } @else if (revealResult(); as r) {
      <app-question-reveal
        renderMode="text"
        [correct]="r.correct"
        [userAnswer]="formatScore(home(), away())"
        [correctAnswer]="r.correct_answer"
        [explanation]="r.explanation"
        [eloChange]="r.score_change ?? r.elo_change"
        (nextClicked)="nextClicked.emit()"/>
    }
  `,
  styleUrl: './body-guess-score.component.scss',
})
export class BodyGuessScoreComponent {
  readonly question = input.required<QuestionData>();
  readonly reveal = input<boolean>(false);
  readonly revealResult = input<RevealResult | null>(null);
  readonly submitting = input<boolean>(false);

  readonly submit = output<ScoreAnswer>();
  readonly nextClicked = output<void>();

  readonly home = signal<number>(0);
  readonly away = signal<number>(0);

  /** Always returns a renderable MatchMeta — falls back to placeholder strings. */
  readonly meta = computed<MatchMeta>(() => {
    return this.question().match_meta ?? {
      competition: 'Match',
      date: '',
      home_team: 'Home',
      away_team: 'Away',
    };
  });

  constructor() {
    // Reset on question change.
    effect(() => {
      this.question();
      this.home.set(0);
      this.away.set(0);
    });
  }

  bumpHome(d: number): void {
    if (this.reveal()) return;
    this.home.update(v => Math.max(0, Math.min(20, v + d)));
  }

  bumpAway(d: number): void {
    if (this.reveal()) return;
    this.away.update(v => Math.max(0, Math.min(20, v + d)));
  }

  trySubmit(): void {
    if (this.submitting() || this.reveal()) return;
    this.submit.emit({ home: this.home(), away: this.away() });
  }

  formatScore(h: number, a: number): string {
    return `${h}-${a}`;
  }
}
