/**
 * QuizUnlockService.confirm() — the client side of the points spend and the only
 * place the unlock POST fires. Pins: success → POST (with Bearer) then refresh +
 * navigate + close; 409 → "not enough points" copy, state=error, no navigation;
 * other error → generic copy.
 */
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { Router } from '@angular/router';
import { signal } from '@angular/core';
import { vi } from 'vitest';
import { QuizUnlockService } from './quiz-unlock.service';
import { AuthService } from './auth.service';
import { ProfileStore } from './profile-store.service';
import { environment } from '../../environments/environment';

const QUIZ = {
  config: { id: 'ucl_2026', title: 'Champions League 2026', heroImage: '/x.webp', subtitle: '' },
  route: '/ucl2026',
  category: 'event',
  quizKey: 'ucl2026',
  unlockCost: 50,
} as any;

function setup() {
  const refresh = vi.fn().mockResolvedValue(undefined);
  const navigate = vi.fn().mockResolvedValue(true);
  const storeStub = { refresh, stepOvrPoints: signal(120) };
  const authStub = { isLoggedIn: () => true, accessToken: () => 'tok' };

  TestBed.configureTestingModule({
    providers: [
      QuizUnlockService,
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: AuthService, useValue: authStub },
      { provide: ProfileStore, useValue: storeStub },
      { provide: Router, useValue: { navigate } },
    ],
  });
  return {
    service: TestBed.inject(QuizUnlockService),
    http: TestBed.inject(HttpTestingController),
    refresh,
    navigate,
  };
}

describe('QuizUnlockService.confirm()', () => {
  afterEach(() => {
    TestBed.inject(HttpTestingController).verify();
    TestBed.resetTestingModule();
  });

  it('on success: POSTs with Bearer, refreshes, closes, then navigates', async () => {
    const { service, http, refresh, navigate } = setup();
    service.open(QUIZ);

    const p = service.confirm();
    const req = http.expectOne(`${environment.apiUrl}/api/event-quiz/ucl2026/unlock`);
    expect(req.request.method).toBe('POST');
    expect(req.request.headers.get('Authorization')).toBe('Bearer tok');
    req.flush({ unlocked: true, remaining_points: 70 });
    await p;

    expect(refresh).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/ucl2026']);
    expect(service.pending()).toBeNull(); // closed
  });

  it('on 409: sets the not-enough-points message, state=error, does not navigate', async () => {
    const { service, http, navigate } = setup();
    service.open(QUIZ);

    const p = service.confirm();
    http
      .expectOne(`${environment.apiUrl}/api/event-quiz/ucl2026/unlock`)
      .flush('insufficient', { status: 409, statusText: 'Conflict' });
    await p;

    expect(service.error()).toBe('Not enough Stepover Points yet.');
    expect(service.state()).toBe('error');
    expect(navigate).not.toHaveBeenCalled();
    expect(service.pending()).not.toBeNull(); // stays open so the user sees the error
  });

  it('on a non-409 error: sets a generic retry message', async () => {
    const { service, http } = setup();
    service.open(QUIZ);

    const p = service.confirm();
    http
      .expectOne(`${environment.apiUrl}/api/event-quiz/ucl2026/unlock`)
      .flush('boom', { status: 503, statusText: 'Service Unavailable' });
    await p;

    expect(service.error()).toBe('Could not unlock this quiz. Please try again.');
    expect(service.state()).toBe('error');
  });
});
