// so-section-header — eyebrow label that sits above a group of mode rows / cards.
// Replaces the ad-hoc `.so-section-header` div + class in home.html.
// Optional right-side action ("See all", "Manage", etc) and count ("· 9").

import { Component, ChangeDetectionStrategy, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';

@Component({
  selector: 'so-section-header',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="so-section-header" [class.so-section-header--tight]="tight()">
      <span class="so-section-header__label">
        {{ label() }}@if (count() != null) { <span class="so-section-header__count">· {{ count() }}</span> }
      </span>
      @if (action()) {
        <button type="button" class="so-section-header__action" (click)="actionClicked.emit()">
          {{ action() }}<span class="material-symbols-outlined so-section-header__chev" aria-hidden="true">chevron_right</span>
        </button>
      }
    </div>
  `,
  styles: [`
    .so-section-header {
      display: flex; align-items: center; justify-content: space-between;
      gap: 0.75rem;
      padding: 0 0.125rem;
      margin-top: clamp(0.5rem, 2vw, 1rem);
      margin-bottom: -0.25rem;
    }
    .so-section-header--tight { margin-top: 0; }
    .so-section-header__label {
      font-family: 'Lexend', sans-serif;
      font-size: 0.6875rem;
      font-weight: 600;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: rgba(255, 255, 255, 0.45);
    }
    .so-section-header__count { color: rgba(255, 255, 255, 0.7); }
    .so-section-header__action {
      display: inline-flex; align-items: center; gap: 2px;
      border: 0; background: transparent; cursor: pointer;
      padding: 0.25rem 0.5rem; margin: -0.25rem -0.5rem;
      font-family: 'Lexend', sans-serif;
      font-size: 0.75rem; font-weight: 500;
      letter-spacing: 0.02em;
      color: var(--color-accent-light);
      border-radius: 0.375rem;
      -webkit-tap-highlight-color: transparent;
    }
    .so-section-header__chev { font-size: 15px; }
    .so-section-header__action:active { opacity: 0.7; }
  `],
})
export class SoSectionHeaderComponent {
  label = input.required<string>();
  action = input<string>();
  /** Optional catalog count rendered as "· N" after the label. */
  count = input<number | null>(null);
  tight = input<boolean>(false);
  actionClicked = output<void>();
}
