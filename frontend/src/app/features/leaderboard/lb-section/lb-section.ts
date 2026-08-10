import { Component, ChangeDetectionStrategy, input, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { SoLeaderboardRowComponent } from '../../../shared/ui';
import { getTierMeta, type EloTier } from '../../../core/elo-tier';
import type { LeaderboardRow } from '../leaderboard-row';

/**
 * Renders a single board: champion card (rank 1, replaces the old podium at
 * every list size) + ranked list + empty state. Data-agnostic — any board
 * (ELO, weekly Score, duel W/L) feeds it via LeaderboardRow. The personal
 * me-bar lives at page level, not here.
 */
@Component({
  selector: 'lb-section',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, RouterLink, SoLeaderboardRowComponent],
  templateUrl: './lb-section.html',
  styleUrl: './lb-section.css',
})
export class LbSectionComponent {
  rows          = input.required<LeaderboardRow[]>();
  emptyIcon     = input<string>('trophy');
  emptyTitle    = input.required<string>();
  emptyBody     = input<string>('');
  emptyCtaLabel = input<string>('');
  emptyCtaLink  = input<string>('');

  champion = computed(() => this.rows()[0] ?? null);
  listRows = computed(() => this.rows().slice(1));

  champTier = computed<EloTier | null>(() => {
    const c = this.champion();
    return c?.tier ? getTierMeta(c.tier) : null;
  });

  // Champion card tinting — tier color on ELO boards, gold on tierless ones.
  champTint = computed(() => this.champAlpha(0x1a, 'rgba(255, 215, 0, 0.08)'));
  champRing = computed(() => this.champAlpha(0xcc, 'rgba(255, 215, 0, 0.45)'));
  champGlow = computed(() => this.champAlpha(0x2e, 'rgba(255, 215, 0, 0.15)'));

  private champAlpha(alpha: number, goldFallback: string): string {
    const t = this.champTier();
    return t ? `${t.color}${alpha.toString(16).padStart(2, '0')}` : goldFallback;
  }

  initial(username: string): string {
    return username.charAt(0).toUpperCase();
  }
}
