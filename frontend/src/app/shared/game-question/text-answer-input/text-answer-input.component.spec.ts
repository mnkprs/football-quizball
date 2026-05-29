/**
 * Reproduction spec for the "I typed 'ajax', selected it, and it was marked
 * wrong" report. The shared <so-text-answer-input> owns the type → pick-
 * suggestion → submit interaction for body-logo (and body-classic / body-
 * player-id). The bug can only be a frontend value divergence if the string
 * emitted by (submit) is ever something OTHER than what the user selected.
 *
 * These tests drive the REAL DOM (type into the input, mousedown the
 * suggestion, click submit) and assert the emitted answer, so they pin the
 * exact contract the logo-quiz scoring depends on.
 */
import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TextAnswerInputComponent } from './text-answer-input.component';

@Component({
  standalone: true,
  imports: [TextAnswerInputComponent],
  template: `
    <so-text-answer-input
      [suggestions]="suggestions()"
      [showSuggestions]="showSuggestions()"
      (submit)="submitted = $event"
      (queryChange)="lastQuery = $event" />
  `,
})
class HostComponent {
  suggestions = signal<string[]>([]);
  showSuggestions = signal(false);
  submitted: string | null = null;
  lastQuery: string | null = null;
}

function typeInto(fixture: ComponentFixture<HostComponent>, text: string): void {
  const input = fixture.nativeElement.querySelector('input.so-tai__input') as HTMLInputElement;
  input.value = text;
  input.dispatchEvent(new Event('input'));
  fixture.detectChanges();
}

function clickSuggestion(fixture: ComponentFixture<HostComponent>, label: string): void {
  const items = Array.from(
    fixture.nativeElement.querySelectorAll('li.so-tai__suggestion'),
  ) as HTMLLIElement[];
  const target = items.find((li) => li.textContent?.trim() === label);
  if (!target) throw new Error(`suggestion "${label}" not rendered; got: ${items.map((i) => i.textContent?.trim()).join(', ')}`);
  // The list uses (mousedown), not (click) — fire what the template binds.
  target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  fixture.detectChanges();
}

function clickSubmit(fixture: ComponentFixture<HostComponent>): void {
  const btn = fixture.nativeElement.querySelector('button.so-tai__submit') as HTMLButtonElement;
  btn.click();
  fixture.detectChanges();
}

function setup() {
  TestBed.configureTestingModule({ imports: [HostComponent] });
  const fixture = TestBed.createComponent(HostComponent);
  const host = fixture.componentInstance;
  fixture.detectChanges();
  return { fixture, host };
}

describe('TextAnswerInputComponent — type → select → submit (logo "Ajax" repro)', () => {
  it('submits the SELECTED suggestion, not the typed prefix', () => {
    const { fixture, host } = setup();
    host.suggestions.set(['Ajax']);
    host.showSuggestions.set(true);
    fixture.detectChanges();

    typeInto(fixture, 'ajax');
    clickSuggestion(fixture, 'Ajax');
    clickSubmit(fixture);

    expect(host.submitted).toBe('Ajax');
  });

  it('submits the typed text verbatim when no suggestion is picked', () => {
    const { fixture, host } = setup();
    host.suggestions.set(['Ajax']);
    host.showSuggestions.set(true);
    fixture.detectChanges();

    typeInto(fixture, 'ajax');
    clickSubmit(fixture);

    expect(host.submitted).toBe('ajax');
  });

  it('picking a suggestion after a partial type replaces (does not append) the value', () => {
    const { fixture, host } = setup();
    host.suggestions.set(['Ajax']);
    host.showSuggestions.set(true);
    fixture.detectChanges();

    typeInto(fixture, 'aja');
    clickSuggestion(fixture, 'Ajax');
    clickSubmit(fixture);

    expect(host.submitted).toBe('Ajax');
  });

  it('trims surrounding whitespace on submit', () => {
    const { fixture, host } = setup();
    typeInto(fixture, '  Ajax  ');
    clickSubmit(fixture);

    expect(host.submitted).toBe('Ajax');
  });
});
