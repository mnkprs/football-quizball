import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { NgIf } from '@angular/common';
import { MetaStripComponent } from '../meta-strip/meta-strip.component';
import { DifficultyPillComponent } from '../difficulty/difficulty-pill.component';
import type { Difficulty } from '../types';

/**
 * <so-question-chrome> — top-level shell for the in-game question screen.
 * Content projection slots: [left], [right], [footerLeft], [footerRight], default body.
 */
@Component({
  selector: 'so-question-chrome',
  standalone: true,
  imports: [NgIf, MetaStripComponent, DifficultyPillComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="qc">
      <header class="qc__header">
        <button type="button" class="qc__close" aria-label="Quit match"
                (click)="closed.emit()">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none"
               stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
            <path d="M18 6L6 18M6 6l12 12"/>
          </svg>
        </button>
        <h1 class="qc__mode">{{ modeLabel() }}</h1>
        <button type="button" class="qc__report" aria-label="Report a problem"
                [disabled]="reportDisabled()"
                (click)="reported.emit()">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none"
               stroke="currentColor" stroke-width="2.4"
               stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 21V5m0 0l11 0v9H4"/>
          </svg>
        </button>
      </header>

      <so-meta-strip [timer]="timer()" [totalTime]="totalTime()">
        <ng-container left><ng-content select="[left]"/></ng-container>
        <ng-container right><ng-content select="[right]"/></ng-container>
      </so-meta-strip>

      <div class="qc__footer-row" *ngIf="showFooterRow()">
        <span class="qc__footer-left">
          <so-difficulty-pill *ngIf="difficulty()" [value]="difficulty()!" />
          <ng-content select="[footerLeft]"/>
        </span>
        <span class="qc__footer-right">
          <ng-content select="[footerRight]"/>
        </span>
      </div>

      <main class="qc__body">
        <ng-content/>
      </main>
    </div>
  `,
  styleUrl: './question-chrome.component.scss',
})
export class QuestionChromeComponent {
  readonly modeLabel = input.required<string>();
  readonly difficulty = input<Difficulty | null>(null);
  /** Seconds remaining. Pass `null` for untimed modes (e.g. 2P phase-board). */
  readonly timer = input<number | null>(null);
  readonly totalTime = input<number>(15);
  readonly reportDisabled = input<boolean>(false);

  readonly closed = output<void>();
  readonly reported = output<void>();

  readonly showFooterRow = computed(() => true);
}
