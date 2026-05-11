import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * <so-turn-indicator-cell> — current-player turn announcement for 2P modes.
 *
 *   <so-turn-indicator-cell
 *     [name]="currentPlayer().name"
 *     [palette]="['#007AFF', '#3395FF']"
 *     [label]="'YOUR TURN'"
 *   />
 *
 * Wide horizontal banner: avatar tile + UPPERCASE label ("YOUR TURN") +
 * player name. Designed to mount in the meta-strip's `[left]` slot
 * (full-width when `[right]` is empty) or as a standalone cell.
 *
 * Companion to <so-player-cell> (which renders the per-player score
 * column). Used together by 2p chrome: this cell announces whose turn
 * it is at the top of the question; two `<so-player-cell>` columns
 * display each player's accumulated score below.
 */
@Component({
  selector: 'so-turn-indicator-cell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="tic">
      <span class="tic__avatar"
            [style.background]="'linear-gradient(135deg, ' + palette()[0] + ', ' + palette()[1] + ')'"
            aria-hidden="true">
        {{ initials() }}
      </span>
      <div class="tic__copy">
        <span class="tic__label">{{ label() }}</span>
        <span class="tic__name">{{ name() }}</span>
      </div>
    </div>
  `,
  styles: [`
    .tic {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .tic__avatar {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #fff;
      font-family: var(--font-numeric);
      font-weight: 700;
      font-size: 11px;
      letter-spacing: -0.02em;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.1),
        0 4px 12px color-mix(in srgb, currentColor 20%, transparent);
      flex-shrink: 0;
    }
    .tic__copy {
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
    }
    .tic__label {
      font-family: var(--font-numeric);
      font-size: 9px;
      font-weight: 600;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: var(--color-fg-muted);
      line-height: 1;
    }
    .tic__name {
      font-family: var(--font-numeric);
      font-size: 15px;
      font-weight: 700;
      color: var(--color-fg);
      letter-spacing: -0.01em;
      line-height: 1.1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `],
})
export class TurnIndicatorCellComponent {
  readonly name = input.required<string>();
  readonly palette = input.required<readonly [string, string]>();
  readonly label = input<string>('YOUR TURN');

  readonly initials = computed(() =>
    this.name().split(' ').map(s => s[0] ?? '').slice(0, 2).join('').toUpperCase(),
  );
}
