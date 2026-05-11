import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  model,
  output,
} from '@angular/core';
import { FormsModule } from '@angular/forms';

/**
 * <so-text-answer-input> — the canonical text-input + autocomplete +
 * submit affordance used by every text-answer body (body-classic /
 * body-logo / body-player-id).
 *
 *   <so-text-answer-input
 *     [(value)]="query"
 *     [placeholder]="'Club name'"
 *     [ariaLabel]="'Club name'"
 *     [suggestions]="suggestions()"
 *     [showSuggestions]="showSuggestions()"
 *     [centeredWhenEmpty]="true"
 *     [submitting]="submitting()"
 *     [disabled]="reveal()"
 *     (queryChange)="onQueryChange($event)"
 *     (submit)="trySubmit($event)"
 *   />
 *
 * Visual donor: body-logo's compose row — upward-opening autocomplete
 * dropdown, centered placeholder when empty, focus halo via inset 1px
 * + 4px color-mix accent, solid-accent submit pill with inline
 * spinner. Replaces three near-identical implementations in
 * body-classic / body-logo / body-player-id (each ~75 lines of
 * duplicated SCSS).
 *
 * Two-way `value` binding: parent owns the answer signal so the
 * existing reset-on-question-change effects in each body keep working
 * unchanged.
 */
@Component({
  selector: 'so-text-answer-input',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `
    <div class="so-tai__compose">
      <div class="so-tai__field">
        @if (showSuggestions() && suggestions().length > 0) {
          <ul class="so-tai__dropdown" role="listbox">
            @for (s of suggestions(); track s) {
              <li class="so-tai__suggestion"
                  role="option"
                  (mousedown)="pickSuggestion(s)">{{ s }}</li>
            }
          </ul>
        }
        <input
          class="so-tai__input"
          [class.so-tai__input--empty]="centeredWhenEmpty() && !value()"
          type="text"
          [ngModel]="value()"
          (ngModelChange)="onValueChange($event)"
          (keyup.enter)="trySubmit()"
          [disabled]="submitting() || disabled()"
          [placeholder]="placeholder()"
          autocomplete="off"
          autocorrect="off"
          [attr.autocapitalize]="autocapitalize()"
          spellcheck="false"
          [attr.aria-label]="ariaLabel()"/>
      </div>

      <button type="button"
              class="so-tai__submit"
              (click)="trySubmit()"
              [disabled]="!canSubmit() || submitting() || disabled()">
        @if (submitting()) {
          <span class="so-tai__spinner" aria-hidden="true"></span>
          <span>{{ submittingLabel() }}</span>
        } @else {
          <span>{{ submitLabel() }}</span>
        }
      </button>
    </div>
  `,
  styleUrl: './text-answer-input.component.scss',
})
export class TextAnswerInputComponent {
  /** Two-way value binding — parent owns the typed string. */
  readonly value = model<string>('');

  readonly placeholder = input<string>('Type your answer');
  readonly ariaLabel = input<string>('Your answer');
  readonly submitLabel = input<string>('Submit');
  readonly submittingLabel = input<string>('Submitting…');
  readonly submitting = input<boolean>(false);
  /** Reveal-state / external disable. Submit also blocks while submitting. */
  readonly disabled = input<boolean>(false);
  readonly suggestions = input<string[]>([]);
  readonly showSuggestions = input<boolean>(false);
  /** body-logo wants centered placeholder when empty. Off elsewhere. */
  readonly centeredWhenEmpty = input<boolean>(false);
  readonly autocapitalize = input<'words' | 'off' | 'sentences' | 'characters' | 'none'>('words');

  readonly submit = output<string>();
  readonly queryChange = output<string>();

  readonly canSubmit = computed(() => this.value().trim().length > 0);

  onValueChange(v: string): void {
    this.value.set(v);
    this.queryChange.emit(v);
  }

  pickSuggestion(s: string): void {
    this.value.set(s);
    this.queryChange.emit(s);
  }

  trySubmit(): void {
    if (!this.canSubmit() || this.submitting() || this.disabled()) return;
    this.submit.emit(this.value().trim());
  }
}
