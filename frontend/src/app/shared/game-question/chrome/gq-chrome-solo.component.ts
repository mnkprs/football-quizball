import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { ScoringMode } from '../game-question.types';

/**
 * <gq-chrome-solo> — solo-ranked chrome.
 *
 *   <gq-chrome-solo
 *     [qIndex]="3" [qTotal]="10"
 *     [streak]="4"
 *     [eloChange]="+12"
 *     [scoringMode]="'elo'"          // 'elo' (default) → "ELO +12", 'points' → "PTS +12"
 *     [timer]="23" [totalTime]="30"
 *     difficulty="MEDIUM"
 *     (closed)="quit()"
 *   />
 *
 * Header row: ✕ button · SOLO badge · difficulty pill / streak · timer.
 * Below: Q n/N + score delta (label switches via `scoringMode`) with
 * progress bar.  No body — host projects content via `<ng-content>`.
 *
 * Canvas reference: question-refactor/canvas.html → "Solo Ranked".
 */
@Component({
  selector: 'gq-chrome-solo',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="gq-cs__header">
      <div class="gq-cs__hl">
        <button type="button"
                class="gq-cs__close"
                aria-label="Quit session"
                (click)="closed.emit()">✕</button>
        <span class="gq-cs__badge">SOLO</span>
        @if (difficulty()) {
          <span class="gq-cs__difficulty"
                [class]="'gq-cs__difficulty--' + difficultyKey()">
            {{ difficulty() }}
          </span>
        }
      </div>
      <div class="gq-cs__hr">
        @if (streak() >= 2) {
          <span class="gq-cs__streak"
                aria-label="{{ streak() }} answer streak">
            🔥 {{ streak() }}
          </span>
        }
        @if (timer() !== null && timer()! >= 0) {
          <div class="gq-cs__timer"
               [class.gq-cs__timer--low]="timer()! <= 10 && timer()! > 5"
               [class.gq-cs__timer--crit]="timer()! <= 5">
            <span class="gq-cs__timer-value">{{ timer() }}s</span>
            <div class="gq-cs__timer-bar">
              <div class="gq-cs__timer-fill"
                   [style.--p]="timerPct()"></div>
            </div>
          </div>
        }
      </div>
    </header>

    @if (qTotal() > 0) {
      <div class="gq-cs__progress">
        <div class="gq-cs__progress-row">
          <span>Q {{ qIndex() }} / {{ qTotal() }}</span>
          @if (eloChange() !== null) {
            <span class="gq-cs__elo">{{ scoreLabel() }} {{ eloChangeStr() }}</span>
          }
        </div>
        <div class="gq-cs__bar"
             role="progressbar"
             aria-label="Question progress"
             aria-valuemin="0"
             aria-valuemax="100"
             [attr.aria-valuenow]="progressPct()">
          <div class="gq-cs__bar-fill" [style.--p]="progressPct() / 100"></div>
        </div>
      </div>
    }
  `,
  styleUrl: './gq-chrome-solo.component.scss',
})
export class GqChromeSoloComponent {
  readonly qIndex = input<number>(1);
  readonly qTotal = input<number>(10);
  readonly streak = input<number>(0);
  readonly eloChange = input<number | null>(null);
  /**
   * Suffix label for the per-question score delta. Default `'elo'` keeps the
   * historical "ELO +12" rendering. Pass `'points'` to render "PTS +12" — used
   * by future solo modes that award points instead of rating change.
   */
  readonly scoringMode = input<ScoringMode>('elo');
  readonly timer = input<number | null>(null);
  readonly totalTime = input<number>(30);
  readonly difficulty = input<string | null>(null);

  readonly closed = output<void>();

  readonly scoreLabel = computed(() =>
    this.scoringMode() === 'points' ? 'PTS' : 'ELO',
  );

  readonly progressPct = computed(() => {
    const total = Math.max(1, this.qTotal());
    return Math.min(100, (this.qIndex() / total) * 100);
  });

  readonly timerPct = computed(() => {
    const t = this.timer();
    const total = this.totalTime();
    if (t === null || total <= 0) return 1;
    return Math.max(0, Math.min(1, t / total));
  });

  readonly eloChangeStr = computed(() => {
    const v = this.eloChange();
    if (v === null || v === undefined) return '';
    return v >= 0 ? `+${v}` : `${v}`;
  });

  readonly difficultyKey = computed(() => {
    const d = (this.difficulty() ?? '').toUpperCase();
    if (d === 'EASY') return 'easy';
    // EXPERT is the project's top tier (1800+ ELO) — render with the red
    // `--hard` styling so the visual escalation matches the difficulty.
    if (d === 'HARD' || d === 'EXPERT') return 'hard';
    return 'medium';
  });
}
