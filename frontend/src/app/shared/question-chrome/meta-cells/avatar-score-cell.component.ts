import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** <so-avatar-score-cell> — Logo Duel column: avatar + numeric score. */
@Component({
  selector: 'so-avatar-score-cell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="cell">
      <span class="cell__avatar"
            [style.background]="'linear-gradient(135deg, ' + palette()[0] + ', ' + palette()[1] + ')'">
        {{ initials() }}
      </span>
      <span class="cell__score">{{ score() }}</span>
      <span class="cell__sub">{{ sublabel() }}</span>
    </div>
  `,
  styles: [`
    .cell { display: flex; flex-direction: column; gap: 4px; align-items: center; }
    .cell__avatar {
      width: 22px; height: 22px; border-radius: 50%;
      display: inline-flex; align-items: center; justify-content: center;
      color: #fff; font-family: var(--font-numeric);
      font-weight: 700; font-size: 10px; letter-spacing: -0.02em;
      box-shadow: inset 0 0 0 1px rgba(255,255,255,0.10);
    }
    .cell__score {
      font-family: var(--font-numeric);
      font-size: 22px; font-weight: 800; line-height: 1;
      color: var(--color-fg);
      font-variant-numeric: tabular-nums;
    }
    .cell__sub {
      font-family: var(--font-numeric);
      font-size: 9px; color: var(--color-fg-muted);
      letter-spacing: 0.10em;
    }
  `],
})
export class AvatarScoreCellComponent {
  readonly name = input.required<string>();
  readonly palette = input.required<readonly [string, string]>();
  readonly score = input.required<number>();
  readonly sublabel = input<string>('');
  readonly initials = computed(() =>
    this.name().split(' ').map(s => s[0] ?? '').slice(0, 2).join('').toUpperCase()
  );
}
