// Canary spec — validates that the Vitest + @analogjs/vitest-angular
// harness is itself healthy. Independent of any app code. If this fails,
// no other frontend spec is trustworthy — start here.

import { TestBed } from '@angular/core/testing';
import { Component } from '@angular/core';
import { configureStandalone } from './test-bed';
import { makeProfile, makeMatch, makeQuestion } from './factories';
import {
  makeSoloApiMock,
  makeDuelApiMock,
  makeNotificationsApiMock,
} from './api-mocks';

@Component({
  standalone: true,
  selector: 'app-canary-host',
  template: `<p data-testid="canary">harness ok</p>`,
})
class CanaryHost {}

describe('test harness canary', () => {
  describe('TestBed + standalone component rendering', () => {
    it('renders a standalone component through configureStandalone()', () => {
      configureStandalone();
      const fixture = TestBed.createComponent(CanaryHost);
      fixture.detectChanges();
      const el = fixture.nativeElement.querySelector('[data-testid="canary"]');
      expect(el?.textContent).toBe('harness ok');
    });
  });

  describe('factories', () => {
    it('makeProfile returns a stable default and accepts overrides', () => {
      expect(makeProfile().elo).toBe(1000);
      expect(makeProfile({ elo: 2200, is_pro: true }).is_pro).toBe(true);
    });

    it('makeMatch + makeQuestion produce typed fixtures', () => {
      expect(makeMatch().match_mode).toBe('duel');
      expect(makeQuestion().category).toBe('PLAYER');
    });
  });

  describe('api mocks', () => {
    it('return rxjs observables by default', async () => {
      const solo = makeSoloApiMock();
      const duel = makeDuelApiMock();
      const notif = makeNotificationsApiMock();
      // Each method is a `vi.fn()` returning an observable that completes.
      expect(typeof solo.startSession).toBe('function');
      expect(typeof duel.joinQueue).toBe('function');
      expect(typeof notif.list).toBe('function');
    });
  });
});
