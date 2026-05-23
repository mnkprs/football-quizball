/**
 * errorInterceptor — characterization specs (Wave 3, Step 6).
 *
 * The interceptor has three distinct error branches that MUST each map to
 * a separate it() block per the Wave 3 acceptance gate:
 *
 *   Branch A — 401 Unauthorized:
 *     Code comment explicitly states the 401 auto-sheet was REMOVED. No toast,
 *     no upgrade modal, no crashlytics. Error propagates silently to caller.
 *
 *   Branch B — 5xx Server Error:
 *     Toast is shown. Crashlytics records non-fatal. Error propagates.
 *     For safe methods (GET/HEAD/OPTIONS): retry up to 2 times with exponential
 *     backoff (2^retryCount seconds) before the error branch fires.
 *
 *   Branch C — status 0 (network failure):
 *     Toast "Connection lost…" is shown. Crashlytics records non-fatal.
 *     Same retry logic as 5xx for safe methods.
 *
 *   Branch D (bonus) — 402 Payment Required:
 *     pro.showUpgradeModal is set to true. No toast for the 402 itself.
 *
 *   Branch E (bonus) — 5xx on POST (unsafe method):
 *     No retry — error branch fires immediately on first failure.
 *
 * Retry mechanics: `retry({ count: 2, delay: fn })` means the original
 * request + up to 2 retries = 3 total attempts. Backoff delays are
 * 2^1 * 1000 = 2000ms (first retry) and 2^2 * 1000 = 4000ms (second retry).
 * Tests use fakeAsync + tick() to drain those delays.
 */

import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import {
  HttpClient,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { vi } from 'vitest';
import { errorInterceptor } from './error.interceptor';
import { ToastService } from './toast.service';
import { ProService } from './pro.service';
import { CrashlyticsService } from './crashlytics.service';

// ---------------------------------------------------------------------------
// Stub factories
// ---------------------------------------------------------------------------

function makeToastStub() {
  return { show: vi.fn() };
}

function makeProStub() {
  return { showUpgradeModal: signal(false) };
}

function makeCrashlyticsStub() {
  return { recordException: vi.fn().mockResolvedValue(undefined) };
}

function buildTestBed(opts?: {
  toastStub?: ReturnType<typeof makeToastStub>;
  proStub?: ReturnType<typeof makeProStub>;
  crashlyticsStub?: ReturnType<typeof makeCrashlyticsStub>;
}) {
  const toastStub = opts?.toastStub ?? makeToastStub();
  const proStub = opts?.proStub ?? makeProStub();
  const crashlyticsStub = opts?.crashlyticsStub ?? makeCrashlyticsStub();

  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(withInterceptors([errorInterceptor])),
      provideHttpClientTesting(),
      { provide: ToastService, useValue: toastStub },
      { provide: ProService, useValue: proStub },
      { provide: CrashlyticsService, useValue: crashlyticsStub },
    ],
  });

  return {
    http: TestBed.inject(HttpClient),
    controller: TestBed.inject(HttpTestingController),
    toastStub,
    proStub,
    crashlyticsStub,
  };
}

// ---------------------------------------------------------------------------
// Branch A — 401 Unauthorized (no side effects)
// ---------------------------------------------------------------------------

describe('errorInterceptor — Branch A: 401 Unauthorized', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('does NOT show a toast on 401', fakeAsync(() => {
    // Arrange
    const { http, controller, toastStub } = buildTestBed();
    let errorSeen = false;
    http.get('/api/protected').subscribe({ error: () => { errorSeen = true; } });

    // Act
    const req = controller.expectOne('/api/protected');
    req.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
    tick(0);

    // Assert
    expect(toastStub.show).not.toHaveBeenCalled();
    expect(errorSeen).toBe(true);
    controller.verify();
  }));

  it('does NOT set pro.showUpgradeModal on 401', fakeAsync(() => {
    // Arrange
    const { http, controller, proStub } = buildTestBed();
    http.get('/api/protected').subscribe({ error: () => {} });

    // Act
    const req = controller.expectOne('/api/protected');
    req.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
    tick(0);

    // Assert — upgrade modal must NOT open for a plain 401
    expect(proStub.showUpgradeModal()).toBe(false);
    controller.verify();
  }));

  it('does NOT call crashlytics on 401', fakeAsync(() => {
    // Arrange
    const { http, controller, crashlyticsStub } = buildTestBed();
    http.get('/api/protected').subscribe({ error: () => {} });

    // Act
    const req = controller.expectOne('/api/protected');
    req.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
    tick(0);

    // Assert — 4xx errors are not reported to crashlytics
    expect(crashlyticsStub.recordException).not.toHaveBeenCalled();
    controller.verify();
  }));

  it('propagates the 401 error to the subscriber', fakeAsync(() => {
    // Arrange
    const { http, controller } = buildTestBed();
    let caughtStatus: number | undefined;
    http.get('/api/protected').subscribe({
      error: (err) => { caughtStatus = err.status; },
    });

    // Act
    const req = controller.expectOne('/api/protected');
    req.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
    tick(0);

    // Assert
    expect(caughtStatus).toBe(401);
    controller.verify();
  }));
});

// ---------------------------------------------------------------------------
// Branch B — 5xx Server Error (GET — safe method, with retry)
// ---------------------------------------------------------------------------

describe('errorInterceptor — Branch B: 5xx Server Error on GET (retried)', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('retries a GET request up to 2 times on 500 with exponential backoff before showing toast', fakeAsync(() => {
    // Arrange
    const { http, controller, toastStub, crashlyticsStub } = buildTestBed();
    let errorSeen = false;
    http.get('/api/data').subscribe({ error: () => { errorSeen = true; } });

    // Attempt 1 — fails with 500
    const req1 = controller.expectOne('/api/data');
    req1.flush('Server Error', { status: 500, statusText: 'Internal Server Error' });

    // Backoff: 2^1 * 1000 = 2000ms before first retry
    tick(2000);

    // Attempt 2 (retry 1) — fails with 500
    const req2 = controller.expectOne('/api/data');
    req2.flush('Server Error', { status: 500, statusText: 'Internal Server Error' });

    // Backoff: 2^2 * 1000 = 4000ms before second retry
    tick(4000);

    // Attempt 3 (retry 2) — fails with 500
    const req3 = controller.expectOne('/api/data');
    req3.flush('Server Error', { status: 500, statusText: 'Internal Server Error' });
    tick(0);

    // Assert — toast and crashlytics fire ONLY after all retries exhausted
    expect(toastStub.show).toHaveBeenCalledTimes(1);
    expect(toastStub.show).toHaveBeenCalledWith(
      expect.stringContaining('Server error'),
      'error',
    );
    expect(crashlyticsStub.recordException).toHaveBeenCalledTimes(1);
    expect(errorSeen).toBe(true);
    controller.verify();
  }));

  it('shows "Server error:" toast when 500 response body is null (err.message falls back)', fakeAsync(() => {
    // Characterization: when flush(null, {status:500}), Angular's HttpErrorResponse
    // sets err.error = null and err.message = "Http failure response for ..." (the
    // status text path). The interceptor resolves serverMsg via:
    //   (typeof null === 'string' ? null : null) ?? null?.message ?? null?.error ?? err.message
    // so serverMsg = err.message (the Angular-generated message string), which
    // is truthy → the "Server error: <msg>" branch fires, NOT the generic fallback.
    const { http, controller, toastStub } = buildTestBed();
    http.get('/api/data').subscribe({ error: () => {} });

    for (let i = 0; i < 3; i++) {
      const req = controller.expectOne('/api/data');
      req.flush(null, { status: 500, statusText: 'Internal Server Error' });
      if (i < 2) tick(i === 0 ? 2000 : 4000);
    }
    tick(0);

    // Assert — Angular's generated message string is used, not the generic fallback
    expect(toastStub.show).toHaveBeenCalledTimes(1);
    expect(toastStub.show).toHaveBeenCalledWith(
      expect.stringContaining('Server error:'),
      'error',
    );
    controller.verify();
  }));

  it('returns the 500 error to the subscriber after retries', fakeAsync(() => {
    // Arrange
    const { http, controller } = buildTestBed();
    let caughtStatus: number | undefined;
    http.get('/api/data').subscribe({ error: (err) => { caughtStatus = err.status; } });

    for (let i = 0; i < 3; i++) {
      const req = controller.expectOne('/api/data');
      req.flush('err', { status: 500, statusText: 'Internal Server Error' });
      if (i < 2) tick(i === 0 ? 2000 : 4000);
    }
    tick(0);

    expect(caughtStatus).toBe(500);
    controller.verify();
  }));
});

// ---------------------------------------------------------------------------
// Branch C — status 0 (network failure on GET — retried)
// ---------------------------------------------------------------------------

describe('errorInterceptor — Branch C: status 0 network failure on GET', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('shows "Connection lost" toast after all retries exhausted on network failure', fakeAsync(() => {
    // Arrange
    const { http, controller, toastStub } = buildTestBed();
    http.get('/api/data').subscribe({ error: () => {} });

    // Exhaust 3 attempts (original + 2 retries)
    const req1 = controller.expectOne('/api/data');
    req1.flush(null, { status: 0, statusText: 'Unknown Error' });
    tick(2000);

    const req2 = controller.expectOne('/api/data');
    req2.flush(null, { status: 0, statusText: 'Unknown Error' });
    tick(4000);

    const req3 = controller.expectOne('/api/data');
    req3.flush(null, { status: 0, statusText: 'Unknown Error' });
    tick(0);

    // Assert
    expect(toastStub.show).toHaveBeenCalledTimes(1);
    expect(toastStub.show).toHaveBeenCalledWith(
      'Connection lost. Check your network.',
      'error',
    );
    controller.verify();
  }));

  it('reports network failure to crashlytics after retries', fakeAsync(() => {
    // Arrange
    const { http, controller, crashlyticsStub } = buildTestBed();
    http.get('/api/data').subscribe({ error: () => {} });

    const req1 = controller.expectOne('/api/data');
    req1.flush(null, { status: 0, statusText: 'Unknown Error' });
    tick(2000);
    const req2 = controller.expectOne('/api/data');
    req2.flush(null, { status: 0, statusText: 'Unknown Error' });
    tick(4000);
    const req3 = controller.expectOne('/api/data');
    req3.flush(null, { status: 0, statusText: 'Unknown Error' });
    tick(0);

    expect(crashlyticsStub.recordException).toHaveBeenCalledTimes(1);
    const errArg = crashlyticsStub.recordException.mock.calls[0][0] as Error;
    expect(errArg.message).toContain('HTTP 0');
    controller.verify();
  }));

  it('propagates status-0 error to subscriber', fakeAsync(() => {
    // Arrange
    const { http, controller } = buildTestBed();
    let caughtStatus: number | undefined;
    http.get('/api/data').subscribe({ error: (err) => { caughtStatus = err.status; } });

    for (let i = 0; i < 3; i++) {
      const req = controller.expectOne('/api/data');
      req.flush(null, { status: 0, statusText: 'Unknown Error' });
      if (i < 2) tick(i === 0 ? 2000 : 4000);
    }
    tick(0);

    expect(caughtStatus).toBe(0);
    controller.verify();
  }));
});

// ---------------------------------------------------------------------------
// Branch D — 402 Payment Required (upgrade modal)
// ---------------------------------------------------------------------------

describe('errorInterceptor — Branch D: 402 Payment Required', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('sets pro.showUpgradeModal to true on 402', fakeAsync(() => {
    // Arrange
    const { http, controller, proStub } = buildTestBed();
    http.get('/api/pro-feature').subscribe({ error: () => {} });

    // Act
    const req = controller.expectOne('/api/pro-feature');
    req.flush('Payment Required', { status: 402, statusText: 'Payment Required' });
    tick(0);

    // Assert
    expect(proStub.showUpgradeModal()).toBe(true);
    controller.verify();
  }));

  it('does NOT show a toast for 402', fakeAsync(() => {
    // Arrange
    const { http, controller, toastStub } = buildTestBed();
    http.get('/api/pro-feature').subscribe({ error: () => {} });

    const req = controller.expectOne('/api/pro-feature');
    req.flush('Payment Required', { status: 402, statusText: 'Payment Required' });
    tick(0);

    expect(toastStub.show).not.toHaveBeenCalled();
    controller.verify();
  }));
});

// ---------------------------------------------------------------------------
// Branch E — 5xx on POST (unsafe method — NOT retried)
// ---------------------------------------------------------------------------

describe('errorInterceptor — Branch E: 5xx on POST (unsafe — no retry)', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('does NOT retry a POST request on 500 — fires toast immediately after single failure', fakeAsync(() => {
    // Arrange
    const { http, controller, toastStub } = buildTestBed();
    http.post('/api/submit', {}).subscribe({ error: () => {} });

    // Act — only ONE request should ever be made for POST
    const req = controller.expectOne('/api/submit');
    req.flush('Server Error', { status: 500, statusText: 'Internal Server Error' });
    tick(0);

    // Assert — toast fires after single attempt (no retry for POST)
    expect(toastStub.show).toHaveBeenCalledTimes(1);
    // No second request outstanding
    controller.verify();
  }));
});
