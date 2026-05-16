// endscreen-confetti.ts
// Lightweight DOM-based confetti for big-win moments.
// Pre-rendered fixed-position layer; pieces fall via CSS animation.

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { CommonModule } from '@angular/common';

interface Piece {
  x: number;
  y: number;
  size: number;
  rot: number;
  color: string;
  delay: number;
}

@Component({
  selector: 'app-endscreen-confetti',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="conf" aria-hidden="true">
      @for (p of pieces(); track $index) {
        <span class="conf__piece"
              [style.left.%]="p.x"
              [style.top.%]="p.y"
              [style.width.px]="p.size"
              [style.height.px]="p.size * 1.6"
              [style.transform]="'rotate(' + p.rot + 'deg)'"
              [style.background]="p.color"
              [style.animation-delay.ms]="p.delay"></span>
      }
    </div>
  `,
  styles: [`
    :host {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      height: 220px;
      pointer-events: none;
      z-index: 3;
    }
    .conf {
      position: relative;
      width: 100%;
      height: 100%;
    }
    .conf__piece {
      position: absolute;
      border-radius: 1px;
      opacity: 0;
      animation: confDrop 2400ms cubic-bezier(.22,1,.36,1) forwards;
    }
    @keyframes confDrop {
      0%   { transform: translateY(-40px) rotate(0deg);  opacity: 0; }
      15%  { opacity: 1; }
      100% { transform: translateY(260px) rotate(540deg); opacity: 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      :host { display: none; }
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EndscreenConfettiComponent {
  accent = input<string>('#22C55E');
  count  = input<number>(18);
  seed   = input<number>(0);

  pieces = computed<Piece[]>(() => {
    const n = this.count();
    const acc = this.accent();
    const s = this.seed();
    const rng = (i: number) => Math.abs(Math.sin((i + s) * 9301 + 49297)) % 1;
    return Array.from({ length: n }, (_, i) => ({
      x: rng(i) * 100,
      y: rng(i + 7) * 30 + 5,
      size: 4 + rng(i + 3) * 6,
      rot: rng(i + 11) * 360,
      color: i % 3 === 0 ? acc : i % 3 === 1 ? '#ffffff' : '#e6a800',
      delay: rng(i + 5) * 600,
    }));
  });
}
