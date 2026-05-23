/**
 * AuthTokenInterceptor unit tests — characterization specs for Step 5 of the TDD rollout.
 *
 * The interceptor wraps freshToken() (a Promise) in `from(...).pipe(switchMap(...))`.
 * Because freshToken resolves asynchronously, the outbound HTTP request is deferred
 * by one microtask tick. We use Angular's `fakeAsync` + `tick(0)` to drain the
 * microtask queue so the request lands in HttpTestingController before we call
 * expectOne().
 *
 * AuthService is mocked to control freshToken() return value.
 * HttpTestingController asserts headers and request count without firing real calls.
 *
 * Inventory coverage (actual interceptor behavior):
 *   [correct] Outbound requests to environment.apiUrl get Authorization: Bearer header
 *   [correct] Requests to other URLs are NOT decorated with the header
 *   [correct] When freshToken returns null, request proceeds without Authorization header
 *
 * Inventory items flagged as NOT IMPLEMENTED in the current interceptor (it.skip):
 *   [inventory-mismatch] 401 → refresh → retry once — the interceptor has NO catchError/retry
 *   [inventory-mismatch] Second 401 propagates (no infinite loop) — no retry means no loop risk
 *
 * NOTE: The inventory described a 401-retry path that does not exist in
 * auth-token.interceptor.ts. The actual implementation is a simple header-injection
 * pipe with no error handling. The `.skip`'d tests below document the gap between
 * the inventory spec and the real implementation.
 */

import { TestBed } from '@angular/core/testing';
import {
  HttpClient,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { fakeAsync, tick } from '@angular/core/testing';
import { vi } from 'vitest';
import { authTokenInterceptor } from './auth-token.interceptor';
import { AuthService } from './auth.service';
import { environment } from '../../environments/environment';

// ---------------------------------------------------------------------------
// AuthService stub factory
// ---------------------------------------------------------------------------

function buildAuthServiceStub(token: string | null = 'test-jwt-token') {
  return {
    freshToken: vi.fn().mockResolvedValue(token),
    session: () => null,
    user: () => null,
    isLoggedIn: () => token !== null,
    accessToken: () => token,
    sessionReady: Promise.resolve(),
  };
}

// ---------------------------------------------------------------------------
// Test setup helpers
// ---------------------------------------------------------------------------

function buildTestBed(authStub: ReturnType<typeof buildAuthServiceStub>) {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(withInterceptors([authTokenInterceptor])),
      provideHttpClientTesting(),
      { provide: AuthService, useValue: authStub },
    ],
  });
  return {
    http: TestBed.inject(HttpClient),
    controller: TestBed.inject(HttpTestingController),
  };
}

// ---------------------------------------------------------------------------
// Header injection on API URLs
// ---------------------------------------------------------------------------

describe('AuthTokenInterceptor — header injection on protected URLs', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it(
    'adds Authorization: Bearer header to requests targeting environment.apiUrl',
    fakeAsync(() => {
      // Arrange
      const authStub = buildAuthServiceStub('my-valid-token');
      const { http, controller } = buildTestBed(authStub);
      const targetUrl = `${environment.apiUrl}/some/protected/endpoint`;

      // Act
      http.get(targetUrl).subscribe();
      // Drain the freshToken() Promise microtask so the request reaches the controller
      tick(0);

      // Assert
      const req = controller.expectOne(targetUrl);
      expect(req.request.headers.get('Authorization')).toBe('Bearer my-valid-token');
      req.flush({});
      controller.verify();
    }),
  );

  it(
    'calls freshToken() once per request',
    fakeAsync(() => {
      // Arrange
      const authStub = buildAuthServiceStub('token-123');
      const { http, controller } = buildTestBed(authStub);
      const targetUrl = `${environment.apiUrl}/endpoint`;

      // Act
      http.get(targetUrl).subscribe();
      tick(0);

      // Assert — freshToken called exactly once for one request
      expect(authStub.freshToken).toHaveBeenCalledTimes(1);
      const req = controller.expectOne(targetUrl);
      req.flush({});
      controller.verify();
    }),
  );

  it(
    'sends request without Authorization header when freshToken returns null',
    fakeAsync(() => {
      // Arrange — no active session
      const authStub = buildAuthServiceStub(null);
      const { http, controller } = buildTestBed(authStub);
      const targetUrl = `${environment.apiUrl}/endpoint`;

      // Act
      http.get(targetUrl).subscribe();
      tick(0);

      // Assert — no Authorization header stamped
      const req = controller.expectOne(targetUrl);
      expect(req.request.headers.get('Authorization')).toBeNull();
      req.flush({});
      controller.verify();
    }),
  );
});

// ---------------------------------------------------------------------------
// No header injection on non-API URLs
// ---------------------------------------------------------------------------

describe('AuthTokenInterceptor — no header on non-API URLs', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it(
    'does not add Authorization header to requests targeting a third-party URL',
    fakeAsync(() => {
      // Arrange
      const authStub = buildAuthServiceStub('should-not-leak');
      const { http, controller } = buildTestBed(authStub);
      const externalUrl = 'https://third-party.example.com/api/data';

      // Act
      http.get(externalUrl).subscribe();
      tick(0);

      // Assert — token must NOT be leaked to external hosts
      const req = controller.expectOne(externalUrl);
      expect(req.request.headers.get('Authorization')).toBeNull();
      req.flush({});
      controller.verify();
    }),
  );

  it(
    'does not call freshToken() for non-API URL requests',
    fakeAsync(() => {
      // Arrange
      const authStub = buildAuthServiceStub('token-xyz');
      const { http, controller } = buildTestBed(authStub);
      const externalUrl = 'https://cdn.example.com/image.png';

      // Act
      http.get(externalUrl).subscribe();
      tick(0);

      // Assert — freshToken not called (short-circuit path before promise wrapping)
      expect(authStub.freshToken).not.toHaveBeenCalled();
      const req = controller.expectOne(externalUrl);
      req.flush({});
      controller.verify();
    }),
  );

  it(
    'does not add Authorization header to a Supabase URL (not environment.apiUrl)',
    fakeAsync(() => {
      // Arrange — Supabase is not environment.apiUrl; tokens must not be sent there
      const authStub = buildAuthServiceStub('should-not-appear');
      const { http, controller } = buildTestBed(authStub);
      const supabaseUrl = 'https://npwneqworgyclzaofuln.supabase.co/rest/v1/profiles';

      // Act
      http.get(supabaseUrl).subscribe();
      tick(0);

      // Assert
      const req = controller.expectOne(supabaseUrl);
      expect(req.request.headers.get('Authorization')).toBeNull();
      req.flush([]);
      controller.verify();
    }),
  );
});

// ---------------------------------------------------------------------------
// 401 retry path — documented as NOT IMPLEMENTED in the current interceptor.
// These tests are skipped because the behavior described in the inventory does
// not exist in auth-token.interceptor.ts. The describe block keeps one active
// sentinel test so Vitest does not flag the suite as empty.
// ---------------------------------------------------------------------------

describe('AuthTokenInterceptor — 401 retry path (inventory mismatch)', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('401 response propagates to the caller with no retry (current behavior)', fakeAsync(() => {
    // Arrange — current behavior: 401 from the backend is NOT retried by the interceptor.
    // It propagates as-is to the subscriber.
    const authStub = buildAuthServiceStub('valid-token');
    const { http, controller } = buildTestBed(authStub);
    const targetUrl = `${environment.apiUrl}/protected`;

    let errorResponse: unknown;
    http.get(targetUrl).subscribe({
      error: (err) => { errorResponse = err; },
    });
    tick(0);

    const req = controller.expectOne(targetUrl);
    // Simulate a 401 from the backend
    req.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
    tick(0);

    // Assert — error surfaced to caller, no retry occurred
    expect(errorResponse).toBeDefined();
    // freshToken was only called once (no retry triggering a second call)
    expect(authStub.freshToken).toHaveBeenCalledTimes(1);
    controller.verify();
  }));

  it.skip(
    'FIXME(tdd-rollout): 401 response should trigger token refresh and retry the original request once — interceptor has no catchError/retry logic',
    fakeAsync(() => {
      // FIXME(tdd-rollout): The inventory specified [correct] behavior where a 401
      // response causes the interceptor to call auth.freshToken() again (forcing a
      // Supabase refresh) and then retry the original request. The current implementation
      // in auth-token.interceptor.ts has NO error handling — it is a simple
      // header-injection pipe. A 401 from the backend propagates directly to the
      // caller with no retry. This gap should be resolved before the next Wave.
      //
      // Expected behavior once implemented:
      //   1. Request goes out with Bearer token.
      //   2. Backend returns 401.
      //   3. Interceptor calls auth.freshToken() to force a Supabase refresh.
      //   4. Retries the original request with the new token.
      //   5. Succeeds on the second attempt.
      //   6. freshToken() was called exactly twice.
    }),
  );

  it.skip(
    'FIXME(tdd-rollout): second 401 after retry should propagate the error to the caller without infinite loop — interceptor has no retry logic to test',
    fakeAsync(() => {
      // FIXME(tdd-rollout): Companion to the above. Once the 401-retry path is
      // implemented, a second 401 (i.e. the refresh itself returned a new token that
      // the backend still rejects) must propagate as an error to the caller. The
      // interceptor must guard against re-entering the retry path (e.g. via a
      // request header flag or a retry counter) to prevent an infinite loop.
      //
      // This test should verify:
      //   1. Interceptor retries exactly once.
      //   2. Second 401 is forwarded to the subscriber as an HttpErrorResponse.
      //   3. freshToken() was called exactly twice (initial + one retry).
    }),
  );
});
