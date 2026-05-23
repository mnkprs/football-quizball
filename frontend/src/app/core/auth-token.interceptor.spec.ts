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
 * Coverage:
 *   [correct] Outbound requests to environment.apiUrl get Authorization: Bearer header
 *   [correct] Requests to other URLs are NOT decorated with the header
 *   [correct] When freshToken returns null, request proceeds without Authorization header
 *   [correct] 401 → freshToken() refresh → retry once with new token
 *   [correct] Second 401 after retry propagates to caller (no infinite loop)
 *   [correct] Guard header x-auth-retried prevents re-entering the retry path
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
// 401 retry path — implemented via catchError + freshToken() + single retry.
// Guard header `x-auth-retried` prevents infinite loops on repeated 401s.
// ---------------------------------------------------------------------------

describe('AuthTokenInterceptor — 401 retry path', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('401 response triggers a token refresh and retries the request; success on retry propagates to caller', fakeAsync(() => {
    // Arrange — after 401 the interceptor calls freshToken() a second time (refresh)
    // then retries. The retry succeeds so the subscriber receives the response body.
    const authStub = buildAuthServiceStub('initial-token');
    authStub.freshToken
      .mockResolvedValueOnce('initial-token')  // first call: stamp original request
      .mockResolvedValueOnce('refreshed-token'); // second call: after 401
    const { http, controller } = buildTestBed(authStub);
    const targetUrl = `${environment.apiUrl}/protected`;

    let responseBody: unknown;
    http.get(targetUrl).subscribe({
      next: (body) => { responseBody = body; },
    });
    tick(0); // drain freshToken() microtask → first request lands

    // First attempt — backend returns 401
    const firstReq = controller.expectOne(
      r => r.url === targetUrl && !r.headers.has('x-auth-retried'),
    );
    expect(firstReq.request.headers.get('Authorization')).toBe('Bearer initial-token');
    firstReq.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
    tick(0); // drain second freshToken() microtask → retry request lands

    // Retry attempt — backend returns 200
    const retryReq = controller.expectOne(
      r => r.url === targetUrl && r.headers.has('x-auth-retried'),
    );
    expect(retryReq.request.headers.get('Authorization')).toBe('Bearer refreshed-token');
    retryReq.flush({ ok: true });
    tick(0);

    // freshToken called twice (initial stamp + refresh-on-401)
    expect(authStub.freshToken).toHaveBeenCalledTimes(2);
    expect(responseBody).toEqual({ ok: true });
    controller.verify();
  }));

  it(
    '401 response triggers token refresh and retries the original request once with the new token',
    fakeAsync(() => {
      // Arrange
      const authStub = buildAuthServiceStub('stale-token');
      authStub.freshToken
        .mockResolvedValueOnce('stale-token')    // initial stamp
        .mockResolvedValueOnce('fresh-token');   // after 401 refresh
      const { http, controller } = buildTestBed(authStub);
      const targetUrl = `${environment.apiUrl}/api/data`;

      let responseBody: unknown;
      http.get(targetUrl).subscribe({
        next: (body) => { responseBody = body; },
      });
      tick(0); // first freshToken resolves → original request lands

      // Act — first request: backend returns 401
      const originalReq = controller.expectOne(
        r => r.url === targetUrl && !r.headers.has('x-auth-retried'),
      );
      expect(originalReq.request.headers.get('Authorization')).toBe('Bearer stale-token');
      originalReq.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
      tick(0); // second freshToken resolves → retry lands

      // Assert — retry carries new token and the guard header
      const retryReq = controller.expectOne(
        r => r.url === targetUrl && r.headers.has('x-auth-retried'),
      );
      expect(retryReq.request.headers.get('Authorization')).toBe('Bearer fresh-token');
      retryReq.flush({ data: 'ok' });
      tick(0);

      // freshToken called exactly twice: once to stamp the initial request, once on 401
      expect(authStub.freshToken).toHaveBeenCalledTimes(2);
      expect(responseBody).toEqual({ data: 'ok' });
      controller.verify();
    }),
  );

  it(
    'second 401 after retry propagates the error to the caller without infinite loop',
    fakeAsync(() => {
      // Arrange — the refreshed token is also rejected by the backend.
      const authStub = buildAuthServiceStub('stale-token');
      authStub.freshToken
        .mockResolvedValueOnce('stale-token')    // initial stamp
        .mockResolvedValueOnce('refreshed-token'); // after first 401
      const { http, controller } = buildTestBed(authStub);
      const targetUrl = `${environment.apiUrl}/api/protected`;

      let errorResponse: unknown;
      http.get(targetUrl).subscribe({
        error: (err) => { errorResponse = err; },
      });
      tick(0); // original request lands

      // First response: 401
      const originalReq = controller.expectOne(
        r => r.url === targetUrl && !r.headers.has('x-auth-retried'),
      );
      originalReq.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
      tick(0); // retry lands

      // Retry also returns 401 — interceptor must NOT retry again (guard header present)
      const retryReq = controller.expectOne(
        r => r.url === targetUrl && r.headers.has('x-auth-retried'),
      );
      retryReq.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
      tick(0);

      // Assert — error propagated to subscriber, no third request made
      expect(errorResponse).toBeDefined();
      // freshToken called exactly twice (initial + one refresh); NOT a third time
      expect(authStub.freshToken).toHaveBeenCalledTimes(2);
      controller.verify(); // no unexpected pending requests
    }),
  );
});
