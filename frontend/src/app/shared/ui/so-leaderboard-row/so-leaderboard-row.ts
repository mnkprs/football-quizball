import { Component, ChangeDetectionStrategy, input, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SoAvatarComponent, SoTier, getTierMeta } from '../so-avatar/so-avatar';

@Component({
  selector: 'so-leaderboard-row',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, SoAvatarComponent],
  templateUrl: './so-leaderboard-row.html',
  styleUrl: './so-leaderboard-row.css',
})
export class SoLeaderboardRowComponent {
  rank            = input.required<number>();
  name            = input.required<string>();
  tier            = input.required<SoTier>();
  elo             = input.required<number | string>();
  delta           = input<number>();
  avatarInitials  = input<string>('');
  me              = input<boolean>(false);
  /** Secondary stat line (e.g. "120 questions · 85% accuracy"). Overrides the tier label when provided. */
  meta            = input<string>('');
  /** Optional score label shown under the score (defaults to "ELO"). */
  scoreLabel      = input<string>('ELO');
  /** Tierless boards (weekly Score, duel W/L) hide the tier label + ring color. */
  showTier        = input<boolean>(true);

  tierMeta = computed(() => getTierMeta(this.tier()));
  tierLabel() { return this.tierMeta().label; }
  tierColor() { return this.tierMeta().color; }
  tierIcon()  { return this.tierMeta().icon; }

  /** 2px avatar ring — tier color at 75% on ELO boards, neutral glass otherwise. */
  avatarRing = computed(() =>
    this.showTier() ? `${this.tierMeta().color}bf` : 'var(--glass-border-strong)',
  );

  // Medal-colored numerals (the champion card owns rank 1's gold treatment).
  rankColor = computed(() => {
    const r = this.rank();
    return r === 2 ? '#c8c8c8' : r === 3 ? '#cd7f32' : 'var(--color-muted-foreground)';
  });

  deltaStr()   { const d = this.delta() ?? 0; return (d > 0 ? '+' : '') + d; }
  deltaColor() {
    const d = this.delta() ?? 0;
    return d > 0 ? 'var(--color-win)' : d < 0 ? 'var(--color-destructive)' : 'var(--color-muted-foreground)';
  }
}
