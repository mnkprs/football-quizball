// endscreen-feature-block.ts
// One of four modular blocks plugged into the bottom of Direction A.
// Variant chosen by config.feature.kind.

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import type { EndscreenFeature } from './endscreen-scoreboard.types';

@Component({
  selector: 'app-endscreen-feature-block',
  standalone: true,
  imports: [CommonModule],
  template: `
    @switch (feature().kind) {

      <!-- Hot category -->
      @case ('hot-category') {
        <div class="fb fb--hot">
          <div class="fb-icon">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M12 2c0 4-2 5-2 8a4 4 0 0 0 8 0c0-1 0-2-.5-3 .5 4-2 5-2 5s0-3-3.5-10z" fill="#FF9500"/>
              <path d="M9 15a3 3 0 0 0 6 0c0-1.5-1.5-2-1.5-4-1.5 2.5-4.5 2.5-4.5 4z" fill="#e6a800"/>
            </svg>
          </div>
          <div class="fb-text">
            <span class="fb-label">HOT CATEGORY</span>
            <span class="fb-title">{{ asHot().label }}</span>
          </div>
          <div class="fb-meta fb-meta--warn">{{ asHot().meta }}</div>
        </div>
      }

      <!-- Quest progress -->
      @case ('quest') {
        <div class="fb fb--quest">
          <div class="fb-head">
            <div class="fb-head-left">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M12 2L14.4 8.5L21 9L16 13.5L17.5 20L12 16.5L6.5 20L8 13.5L3 9L9.6 8.5L12 2Z"
                      [attr.stroke]="accent()" stroke-width="1.5" stroke-linejoin="round"/>
              </svg>
              <span class="fb-title">{{ asQuest().title }}</span>
            </div>
            <span class="fb-meta">
              {{ asQuest().to }}/{{ asQuest().target }}
              <span class="fb-meta-delta" [style.color]="accent()">
                +{{ asQuest().to - asQuest().from }}
              </span>
            </span>
          </div>
          <div class="fb-progress">
            <div class="fb-progress-prev" [style.width.%]="pctOf(asQuest().from, asQuest().target)"></div>
            <div class="fb-progress-fill"
                 [style.width.%]="pctOf(asQuest().to, asQuest().target)"
                 [style.background]="'linear-gradient(90deg, ' + accent() + ', ' + accent() + 'cc)'"></div>
          </div>
        </div>
      }

      <!-- Weekly arc -->
      @case ('weekly-arc') {
        <div class="fb fb--weekly">
          <div class="fb-head">
            <div>
              <div class="fb-label">TODAY · MATCH {{ asWeekly().matchesToday }} OF {{ asWeekly().target }}</div>
              <div class="fb-sub">Streak: day {{ asWeekly().streakDay }}</div>
            </div>
            <div class="fb-dots">
              @for (i of [0,1,2,3,4,5,6]; track i) {
                <span class="fb-dot"
                      [class.fb-dot--on]="i < asWeekly().streakDay"
                      [style.background]="i < asWeekly().streakDay ? accent() : null"
                      [style.box-shadow]="i < asWeekly().streakDay ? ('0 0 6px ' + accent() + '80') : null"></span>
              }
            </div>
          </div>
          <div class="fb-progress fb-progress--thin">
            <div class="fb-progress-fill"
                 [style.width.%]="pctOf(asWeekly().matchesToday, asWeekly().target)"
                 [style.background]="'linear-gradient(90deg, ' + accent() + ', ' + accent() + 'cc)'"></div>
          </div>
        </div>
      }

      <!-- Pace graph -->
      @case ('pace-graph') {
        <div class="fb fb--pace">
          <div class="fb-head">
            <span class="fb-label">PACE · SECONDS PER ROUND</span>
            <span class="fb-legend">
              <span class="fb-dot fb-dot--on" [style.background]="accent()"></span>
              {{ asPace().meName || 'YOU' }}
              <span class="fb-dot" style="background: #a8b3c4; margin-left: 8px"></span>
              {{ asPace().oppName || 'OPP' }}
            </span>
          </div>
          <div class="fb-bars">
            @for (m of asPace().meSeconds; track $index; let i = $index) {
              <div class="fb-bar-pair">
                <div class="fb-bar"
                     [style.height.%]="barHeight(m, $index)"
                     [style.background]="accent()"
                     [style.animation-delay.ms]="$index * 50"></div>
                <div class="fb-bar fb-bar--op"
                     [style.height.%]="barHeight(asPace().oppSeconds[$index] ?? 0, $index, true)"
                     [style.animation-delay.ms]="$index * 50 + 80"></div>
              </div>
            }
          </div>
        </div>
      }
    }
  `,
  styleUrl: './endscreen-feature-block.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EndscreenFeatureBlockComponent {
  feature = input.required<EndscreenFeature>();
  accent = input<string>('#22C55E');

  // ── Narrowed accessors (Angular templates don't type-narrow @switch) ──────
  asHot()    { return this.feature() as Extract<EndscreenFeature, { kind: 'hot-category' }>; }
  asQuest()  { return this.feature() as Extract<EndscreenFeature, { kind: 'quest' }>; }
  asWeekly() { return this.feature() as Extract<EndscreenFeature, { kind: 'weekly-arc' }>; }
  asPace()   { return this.feature() as Extract<EndscreenFeature, { kind: 'pace-graph' }>; }

  pctOf(value: number, target: number): number {
    if (target <= 0) return 0;
    return Math.min(100, Math.max(0, (value / target) * 100));
  }

  // ── Pace bar heights ──────────────────────────────────────────────────────
  // Bar heights normalized to the max across both me & opp arrays, floored at 8.
  private paceMax = computed(() => {
    const f = this.feature();
    if (f.kind !== 'pace-graph') return 8;
    return Math.max(8, ...f.meSeconds, ...f.oppSeconds);
  });

  barHeight(value: number, idx: number, isOpp = false): number {
    void idx;
    return (value / this.paceMax()) * 100;
  }
}
