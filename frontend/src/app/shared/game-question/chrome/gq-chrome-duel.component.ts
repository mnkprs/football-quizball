import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { PlayerInfo } from '../game-question.types';

/**
 * <gq-chrome-duel> — 1v1 ranked chrome.
 *
 *   <gq-chrome-duel
 *     [you]="{ name:'you',   index:0, score:2 }"
 *     [opponent]="{ name:'rival', index:1, score:1 }"
 *     [timer]="14"
 *     [qIndex]="4" [qTotal]="10"
 *     [opponentFlash]="opponentLockedFirst()"
 *     (closed)="abandon()"
 *   />
 *
 * vs scoreboard centered around a big timer.  When `opponentFlash` is
 * truthy, an attention banner ("rival answered first — racing to lock in
 * the next one") slides in below the scoreboard.
 */
@Component({
  selector: 'gq-chrome-duel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="gq-cd__header">
      <button type="button"
              class="gq-cd__close"
              aria-label="Abandon match"
              (click)="closed.emit()">←</button>
      <span class="gq-cd__label">1V1 RANKED</span>
      <span class="gq-cd__counter">{{ qIndex() }} / {{ qTotal() }}</span>
    </header>

    <div class="gq-cd__board">
      <div class="gq-cd__player gq-cd__player--you">
        <span class="gq-cd__role">YOU</span>
        <div class="gq-cd__row">
          <span class="gq-cd__name">{{ you().name }}</span>
          <span class="gq-cd__score">{{ you().score ?? 0 }}</span>
        </div>
      </div>

      <div class="gq-cd__timer-wrap"
           [class.gq-cd__timer-wrap--low]="timer()! <= 10 && timer()! > 5"
           [class.gq-cd__timer-wrap--crit]="timer()! <= 5">
        @if (timer() !== null && timer()! >= 0) {
          <span class="gq-cd__timer">{{ timer() }}s</span>
          <div class="gq-cd__timer-bar">
            <div class="gq-cd__timer-fill" [style.--p]="timerPct()"></div>
          </div>
        }
      </div>

      <div class="gq-cd__player gq-cd__player--opp">
        <span class="gq-cd__role">OPPONENT</span>
        <div class="gq-cd__row">
          <span class="gq-cd__score">{{ opponent().score ?? 0 }}</span>
          <span class="gq-cd__name">{{ opponent().name }}</span>
        </div>
      </div>
    </div>

    @if (opponentFlash()) {
      <div class="gq-cd__flash" role="status">
        <span class="gq-cd__flash-icon" aria-hidden="true">⚡</span>
        <span><b>{{ opponent().name }}</b> answered first — racing to lock in the next one</span>
      </div>
    }
  `,
  styleUrl: './gq-chrome-duel.component.scss',
})
export class GqChromeDuelComponent {
  readonly you = input.required<PlayerInfo>();
  readonly opponent = input.required<PlayerInfo>();
  readonly timer = input<number | null>(null);
  readonly totalTime = input<number>(20);
  readonly qIndex = input<number>(1);
  readonly qTotal = input<number>(10);
  readonly opponentFlash = input<boolean>(false);

  readonly closed = output<void>();

  readonly timerPct = computed(() => {
    const t = this.timer();
    const total = this.totalTime();
    if (t === null || total <= 0) return 1;
    return Math.max(0, Math.min(1, t / total));
  });
}
