/**
 * ProfileApiService unit tests — TDD spec for Step 3 of the onboarding-country-bio plan.
 *
 * Strategy:
 *   - HttpClient is stubbed with vi.fn() (no real HTTP).
 *   - AuthService is stubbed to return a controllable accessToken signal.
 *   - Tests verify the PATCH body, Authorization header, void resolution, and error paths.
 *
 * Coverage:
 *   [new] setProfileSetup exists as a method
 *   [new] setProfileSetup PATCHes /api/profile/onboarding-complete with correct body
 *   [new] setProfileSetup sends Authorization: Bearer <token> header
 *   [new] setProfileSetup throws "Not authenticated" when accessToken() returns null
 *   [new] setProfileSetup resolves to void on 204
 *   [new] setProfileSetup rethrows on non-2xx (e.g. 409 duplicate username)
 */

import { TestBed } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { HttpHeaders } from '@angular/common/http';
import { signal } from '@angular/core';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ProfileApiService } from './profile-api.service';
import { AuthService } from './auth.service';
import { environment } from '../../environments/environment';

// ---------------------------------------------------------------------------
// Stub factories
// ---------------------------------------------------------------------------

function makeHttpStub(returnValue: ReturnType<typeof of> = of(null)) {
  return {
    patch: vi.fn().mockReturnValue(returnValue),
  } as Partial<HttpClient>;
}

function makeAuthStub(token: string | null) {
  return {
    accessToken: signal<string | null>(token),
  } as Partial<AuthService>;
}

// ---------------------------------------------------------------------------
// TestBed builder
// ---------------------------------------------------------------------------

function buildTestBed(opts: {
  token: string | null;
  httpReturnValue?: ReturnType<typeof of>;
}) {
  const httpStub = makeHttpStub(opts.httpReturnValue ?? of(null));
  const authStub = makeAuthStub(opts.token);

  TestBed.configureTestingModule({
    providers: [
      ProfileApiService,
      { provide: HttpClient, useValue: httpStub },
      { provide: AuthService, useValue: authStub },
    ],
  });

  return {
    service: TestBed.inject(ProfileApiService),
    httpStub,
  };
}

// ---------------------------------------------------------------------------
// setProfileSetup — method existence
// ---------------------------------------------------------------------------

describe('ProfileApiService — setProfileSetup exists', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('is a function on the service instance', () => {
    // Arrange
    const { service } = buildTestBed({ token: 'test-token' });

    // Assert
    expect(typeof service.setProfileSetup).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// setProfileSetup — PATCH endpoint and body
// ---------------------------------------------------------------------------

describe('ProfileApiService — setProfileSetup sends correct PATCH request', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('PATCHes /api/profile/onboarding-complete with exact body', async () => {
    // Arrange
    const { service, httpStub } = buildTestBed({ token: 'valid-jwt' });
    const payload = { username: 'player1', country_code: 'GR', bio: 'Football fan' };

    // Act
    await service.setProfileSetup(payload);

    // Assert
    expect(httpStub.patch).toHaveBeenCalledOnce();
    const [url, body] = (httpStub.patch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe(`${environment.apiUrl}/api/profile/onboarding-complete`);
    expect(body).toEqual({ username: 'player1', country_code: 'GR', bio: 'Football fan' });
  });

  it('passes a null bio in the body unchanged', async () => {
    // Arrange
    const { service, httpStub } = buildTestBed({ token: 'valid-jwt' });

    // Act
    await service.setProfileSetup({ username: 'player1', country_code: 'US', bio: null });

    // Assert
    const [, body] = (httpStub.patch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(body).toEqual({ username: 'player1', country_code: 'US', bio: null });
  });
});

// ---------------------------------------------------------------------------
// setProfileSetup — Authorization header
// ---------------------------------------------------------------------------

describe('ProfileApiService — setProfileSetup includes Authorization header', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('sends Authorization: Bearer <token> sourced from AuthService.accessToken()', async () => {
    // Arrange
    const { service, httpStub } = buildTestBed({ token: 'my-secret-jwt' });

    // Act
    await service.setProfileSetup({ username: 'u', country_code: 'DE', bio: null });

    // Assert
    const [, , options] = (httpStub.patch as ReturnType<typeof vi.fn>).mock.calls[0];
    const authHeader = (options?.headers as HttpHeaders).get('Authorization');
    expect(authHeader).toBe('Bearer my-secret-jwt');
  });
});

// ---------------------------------------------------------------------------
// setProfileSetup — unauthenticated guard
// ---------------------------------------------------------------------------

describe('ProfileApiService — setProfileSetup throws when not authenticated', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('throws Error("Not authenticated") when accessToken() returns null', async () => {
    // Arrange
    const { service } = buildTestBed({ token: null });

    // Act + Assert
    await expect(
      service.setProfileSetup({ username: 'u', country_code: 'ES', bio: null }),
    ).rejects.toThrow('Not authenticated');
  });

  it('does not call http.patch when accessToken() returns null', async () => {
    // Arrange
    const { service, httpStub } = buildTestBed({ token: null });

    // Act
    await service.setProfileSetup({ username: 'u', country_code: 'ES', bio: null }).catch(() => {});

    // Assert
    expect(httpStub.patch).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// setProfileSetup — resolves to void on success
// ---------------------------------------------------------------------------

describe('ProfileApiService — setProfileSetup resolves to void', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('resolves to undefined (void) when the server responds with 204', async () => {
    // Arrange — Angular's HttpClient emits null body on 204
    const { service } = buildTestBed({ token: 'jwt', httpReturnValue: of(null) });

    // Act
    const result = await service.setProfileSetup({ username: 'u', country_code: 'BR', bio: 'bio' });

    // Assert
    expect(result).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// setProfileSetup — rethrows on non-2xx
// ---------------------------------------------------------------------------

describe('ProfileApiService — setProfileSetup rethrows non-2xx errors', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('rethrows when the server responds with 409 (duplicate username)', async () => {
    // Arrange
    const conflictError = { status: 409, message: 'Username already taken' };
    const { service } = buildTestBed({
      token: 'jwt',
      httpReturnValue: throwError(() => conflictError),
    });

    // Act + Assert
    await expect(
      service.setProfileSetup({ username: 'taken', country_code: 'IT', bio: null }),
    ).rejects.toEqual(conflictError);
  });

  it('rethrows when the server responds with 500', async () => {
    // Arrange
    const serverError = { status: 500, message: 'Internal Server Error' };
    const { service } = buildTestBed({
      token: 'jwt',
      httpReturnValue: throwError(() => serverError),
    });

    // Act + Assert
    await expect(
      service.setProfileSetup({ username: 'u', country_code: 'FR', bio: null }),
    ).rejects.toEqual(serverError);
  });
});
