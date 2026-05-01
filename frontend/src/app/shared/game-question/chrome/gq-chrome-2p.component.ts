import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { PlayerInfo } from '../game-question.types';

/**
 * <gq-chrome-2p> — 2-player local chrome.
 *
 *   <gq-chrome-2p
 *     [currentPlayer]="{ name:'Marko', index:0, score:2 }"
 *     [opponent]="{ name:'Jules', index:1, score:3 }"
 *     [qIndex]="5" [qTotal]="12"
 *     [timer]="null"
 *   />
 *
 * Big "YOUR TURN — {name}" band saturates the top in the current player's
 * color (P1 blue, P2 red).  Below: a thin score strip with both players
 * — POINTS rather than ELO, since 2P doesn't affect ranked scores.
 */
@Component({
  selector: 'gq-chrome-2p',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="gq-c2__header">
      <button type="button"
              class="gq-c2__close"
              aria-label="Quit match"
              (click)="closed.emit()">✕</button>
      <span class="gq-c2__label">2-PLAYER · LOCAL</span>
      <span class="gq-c2__counter">Q {{ qIndex() }}/{{ qTotal() }}</span>
    </header>

    <div class="gq-c2__band"
         [class.gq-c2__band--p1]="currentPlayer().index === 0"
         [class.gq-c2__band--p2]="currentPlayer().index === 1">
      <div class="gq-c2__avatar" aria-hidden="true">
        P{{ currentPlayer().index + 1 }}
      </div>
      <div class="gq-c2__band-text">
        <div class="gq-c2__turn">YOUR TURN</div>
        <div class="gq-c2__player-name">{{ currentPlayer().name }}</div>
      </div>
      @if (timer() !== null && timer()! >= 0) {
        <div class="gq-c2__timer"
             [class.gq-c2__timer--low]="timer()! <= 10 && timer()! > 5"
             [class.gq-c2__timer--crit]="timer()! <= 5">
          <span>{{ timer() }}s</span>
          <div class="gq-c2__timer-bar">
            <div class="gq-c2__timer-fill" [style.--p]="timerPct()"></div>
          </div>
        </div>
      }
    </div>

    <div class="gq-c2__score-strip">
      <span class="gq-c2__score-line gq-c2__score-line--p1">
        <span class="gq-c2__dot gq-c2__dot--p1"></span>
        {{ currentPlayer().name }}:
        <b>{{ currentPlayer().score ?? 0 }}</b>
      </span>
      <span class="gq-c2__score-line gq-c2__score-line--p2">
        {{ opponent().name }}:
        <b>{{ opponent().score ?? 0 }}</b>
        <span class="gq-c2__dot gq-c2__dot--p2"></span>
      </span>
    </div>
  `,
  styleUrl: './gq-chrome-2p.component.scss',
})
export class GqChrome2pComponent {
  readonly currentPlayer = input.required<PlayerInfo>();
  readonly opponent = input.required<PlayerInfo>();
  readonly qIndex = input<number>(1);
  readonly qTotal = input<number>(10);
  readonly timer = input<number | null>(null);
  readonly totalTime = input<number>(30);

  readonly closed = output<void>();

  readonly timerPct = computed(() => {
    const t = this.timer();
    const total = this.totalTime();
    if (t === null || total <= 0) return 1;
    return Math.max(0, Math.min(1, t / total));
  });
}
