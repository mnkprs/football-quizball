// so-resume-strip — slot-1 continuation banner (58px) shown when a saved
// local game exists. Enters with a one-time accent glow pulse.

import { Component, ChangeDetectionStrategy, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';

@Component({
  selector: 'so-resume-strip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule],
  template: `
    <button type="button" class="so-resume" (click)="pressed.emit()">
      <span class="material-symbols-outlined so-resume__icon" aria-hidden="true">{{ icon() }}</span>
      <span class="so-resume__text">
        <span class="so-resume__title">{{ title() }}</span>
        @if (subtitle()) { <span class="so-resume__sub">{{ subtitle() }}</span> }
      </span>
      <span class="so-resume__chev" aria-hidden="true">›</span>
    </button>
  `,
  styles: [`
    :host { display: block; }
    .so-resume {
      display: flex; align-items: center; gap: 12px;
      width: 100%; min-height: 58px;
      padding: 8px 14px; box-sizing: border-box;
      border: 0; border-left: 3px solid var(--color-accent);
      border-radius: 12px; cursor: pointer; text-align: left;
      background: var(--glass-bg-strong);
      backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
      box-shadow: var(--glow-accent-sm);
      color: #fff;
      -webkit-tap-highlight-color: transparent;
      animation: so-resume-pulse 1.2s ease-out 1;
    }
    .so-resume:active { transform: scale(0.99); }
    .so-resume__icon { font-size: 26px; color: var(--color-accent-light); }
    .so-resume__text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .so-resume__title {
      font-family: 'Space Grotesk', sans-serif;
      font-weight: 700; font-size: 13px;
    }
    .so-resume__sub { font-size: 11px; color: rgba(255, 255, 255, 0.55); }
    .so-resume__chev {
      font-family: 'Space Grotesk', sans-serif;
      font-size: 16px; color: rgba(255, 255, 255, 0.5);
    }
    @keyframes so-resume-pulse {
      0%   { box-shadow: var(--glow-accent-sm); }
      35%  { box-shadow: var(--glow-accent-md); }
      100% { box-shadow: var(--glow-accent-sm); }
    }
    @media (prefers-reduced-motion: reduce) {
      .so-resume { animation: none; }
      .so-resume:active { transform: none; }
    }
  `],
})
export class SoResumeStripComponent {
  title = input.required<string>();
  subtitle = input<string>();
  icon = input<string>('play_circle');
  pressed = output<void>();
}
