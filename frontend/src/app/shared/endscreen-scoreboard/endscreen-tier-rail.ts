// endscreen-tier-rail.ts
// Tier ladder bar with a position pip showing where the user sits across all tiers.
// Stand-alone so the duel meta strip and the solo ELO tape can both embed it.

import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { getEloTier, type EloTierId } from '../../core/elo-tier';

interface TierSegment {
  id: EloTierId;
  label: string;
  from: number;
  to: number;
  color: string;
}

// Mirror of TIER_TABLE in elo-tier.ts — kept here as render-only data so we
// don't depend on an unexported internal. Update both if thresholds shift.
const TIER_SEGMENTS: readonly TierSegment[] = [
  { id: 'sunday_league', label: 'SUN',  from: 0,    to: 750,  color: '#6b7280' },
  { id: 'academy',       label: 'ACAD', from: 750,  to: 1000, color: '#b45309' },
  { id: 'substitute',    label: 'SUB',  from: 1000, to: 1300, color: '#94a3b8' },
  { id: 'pro',           label: 'PRO',  from: 1300, to: 1650, color: '#10b981' },
  { id: 'starting_xi',   label: 'XI',   from: 1650, to: 2000, color: '#2563eb' },
  { id: 'ballon_dor',    label: 'BAL',  from: 2000, to: 2400, color: '#eab308' },
  { id: 'goat',          label: 'GOAT', from: 2400, to: 2800, color: '#e8ff7a' },
];

const TIER_MAX = 2800;

@Component({
  selector: 'app-endscreen-tier-rail',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="rail">
      <div class="rail__track">
        @for (seg of segments; track seg.id) {
          <span class="rail__seg"
                [style.flex]="seg.to - seg.from"
                [style.background]="seg.color"></span>
        }
      </div>
      <span class="rail__pip"
            [style.left.%]="posPct()"
            [style.background]="accent()"
            [style.box-shadow]="'0 0 0 3px ' + ringBg() + ', 0 0 12px ' + accent()"></span>
    </div>
  `,
  styles: [`
    :host { display: block; }
    .rail {
      position: relative;
      height: 8px;
      border-radius: 999px;
      background: #0a0a0a;
      overflow: visible;
    }
    .rail__track {
      position: absolute;
      inset: 0;
      display: flex;
      border-radius: 999px;
      overflow: hidden;
    }
    .rail__seg { display: block; opacity: 0.22; }
    .rail__pip {
      position: absolute;
      top: -4px;
      transform: translateX(-50%);
      width: 16px;
      height: 16px;
      border-radius: 999px;
      transition: left 600ms cubic-bezier(.22,1,.36,1);
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EndscreenTierRailComponent {
  elo = input.required<number>();
  accent = input<string>('#22C55E');
  /** Surrounding card color for the pip ring (so it punches through). */
  ringBg = input<string>('#141312');

  segments = TIER_SEGMENTS;

  posPct = computed(() => {
    const e = Math.max(0, Math.min(TIER_MAX, this.elo()));
    return (e / TIER_MAX) * 100;
  });
}
