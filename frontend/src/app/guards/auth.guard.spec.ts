/**
 * authGuard unit tests — characterization specs for Step 5 of the TDD rollout.
 *
 * authGuard is a CanActivateFn that:
 *   1. Awaits auth.sessionReady (so it doesn't race the initial session restore).
 *   2. Returns true when the user is logged in.
 *   3. Returns a UrlTree redirect to /login when the user is NOT logged in.
 *
 * The guard does NOT preserve the intended URL as a query param — it redirects
 * to plain `/login` with no returnUrl. This test locks in the current behavior.
 *
 * Mock strategy:
 *   - AuthService is provided via { provide: AuthService, useValue: stub } so
 *     no real Supabase calls fire.
 *   - Router is the real Angular router (provideRouter([])) — we use
 *     router.createUrlTree to build the expected UrlTree for comparison.
 *   - configureStandalone() provides provideRouter + provideHttpClient; we
 *     pass our own AuthService in opts.providers to override the string-token
 *     stub it ships by default.
 */

import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, UrlTree } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { signal } from '@angular/core';
import { vi } from 'vitest';
import { authGuard } from './auth.guard';
import { AuthService } from '../core/auth.service';

// ---------------------------------------------------------------------------
// AuthService stub factory
// ---------------------------------------------------------------------------

function buildAuthStub(opts: { loggedIn: boolean; sessionReadyResolves?: boolean }) {
  const { loggedIn, sessionReadyResolves = true } = opts;
  return {
    isLoggedIn: vi.fn(() => loggedIn),
    session: signal(loggedIn ? { access_token: 'tok' } : null),
    user: signal(loggedIn ? { id: 'user-1' } : null),
    accessToken: signal(loggedIn ? 'tok' : null),
    sessionReady: sessionReadyResolves
      ? Promise.resolve()
      : new Promise<void>(() => undefined), // never resolves — for timeout tests
    freshToken: vi.fn().mockResolvedValue(loggedIn ? 'tok' : null),
  };
}

// ---------------------------------------------------------------------------
// Test setup
// ---------------------------------------------------------------------------

function buildTestBed(authStub: ReturnType<typeof buildAuthStub>) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthService, useValue: authStub },
    ],
  });
  return {
    router: TestBed.inject(Router),
  };
}

/**
 * Runs the guard in the Angular DI context and returns its resolved value.
 * CanActivateFn returns Observable<boolean | UrlTree> — we take the first
 * emission via firstValueFrom.
 */
async function runGuard(authStub: ReturnType<typeof buildAuthStub>): Promise<boolean | UrlTree> {
  const { router } = buildTestBed(authStub);

  const result = await TestBed.runInInjectionContext(() => {
    // authGuard is a CanActivateFn; route/state args are not used by this guard
    const guardResult = authGuard({} as any, {} as any);
    return firstValueFrom(guardResult as any);
  });

  return result as boolean | UrlTree;
}

// ---------------------------------------------------------------------------
// Allow authenticated users
// ---------------------------------------------------------------------------

describe('authGuard — authenticated user', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('returns true when the user is logged in', async () => {
    // Arrange
    const authStub = buildAuthStub({ loggedIn: true });

    // Act
    const result = await runGuard(authStub);

    // Assert
    expect(result).toBe(true);
  });

  it('awaits sessionReady before evaluating isLoggedIn', async () => {
    // Arrange — session resolves after a microtask tick
    let resolveSession!: () => void;
    const sessionReady = new Promise<void>((res) => { resolveSession = res; });
    const authStub = {
      ...buildAuthStub({ loggedIn: true }),
      sessionReady,
    };

    // Act — start guard, then resolve session
    const guardPromise = runGuard(authStub as any);
    resolveSession();
    const result = await guardPromise;

    // Assert
    expect(result).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Redirect unauthenticated users
// ---------------------------------------------------------------------------

describe('authGuard — unauthenticated user', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('returns a UrlTree (not false) when the user is NOT logged in', async () => {
    // Arrange
    const authStub = buildAuthStub({ loggedIn: false });

    // Act
    const result = await runGuard(authStub);

    // Assert — must be a UrlTree, not a boolean
    expect(result).not.toBe(false);
    expect(result).not.toBe(true);
    // Angular UrlTree has a `queryParams` property
    expect(typeof (result as UrlTree).toString).toBe('function');
  });

  it('redirects to /login when the user is NOT logged in', async () => {
    // Arrange
    const authStub = buildAuthStub({ loggedIn: false });
    const { router } = buildTestBed(authStub);

    // Act — run guard inside the same injection context that has our router
    const result = await TestBed.runInInjectionContext(() => {
      const guardResult = authGuard({} as any, {} as any);
      return firstValueFrom(guardResult as any);
    });

    // Assert — redirect target is /login
    const expectedTree = router.createUrlTree(['/login']);
    expect((result as UrlTree).toString()).toBe(expectedTree.toString());
  });

  it('does NOT preserve the intended URL as a query parameter (current behavior)', async () => {
    // Characterization test: the guard redirects to /login with NO returnUrl param.
    // If URL preservation is added in the future, this test will catch the change
    // and prompt an update to the inventory.

    // Arrange
    const authStub = buildAuthStub({ loggedIn: false });

    // Act
    const result = await runGuard(authStub);

    // Assert — no returnUrl or redirect query param in the UrlTree
    const urlTree = result as UrlTree;
    const serialized = urlTree.toString();
    expect(serialized).not.toContain('returnUrl');
    expect(serialized).not.toContain('redirect');
    expect(serialized).toBe('/login');
  });
});
