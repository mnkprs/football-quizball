/**
 * AuthService unit tests — characterization specs for Step 5 of the TDD rollout.
 *
 * Strategy:
 *   - `createClient` from @supabase/supabase-js is mocked at module level so
 *     the service constructor never fires real network calls.
 *   - @capacitor/core and @capacitor/app are also mocked so
 *     `bindNativeAutoRefreshLifecycle` is a no-op on the test platform.
 *   - The AuthService is instantiated via TestBed.inject() after providers are
 *     wired; each describe block resets the fakeClient to a clean state.
 *
 * Inventory coverage:
 *   [correct] signInWithEmail populates _session/_user signals on success
 *   [correct] signOut clears session signal
 *   [correct] freshToken returns token from getSession on success
 *   [suspected bug] freshToken falls back to cached stale token on getSession error (it.skip)
 */

import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthService } from './auth.service';

// ---------------------------------------------------------------------------
// Module-level mocks — must appear before any import that pulls @supabase/supabase-js
// ---------------------------------------------------------------------------

/** Shared mutable fake Supabase auth object. Tests mutate its methods as needed. */
const fakeAuth = {
  getSession: vi.fn(),
  onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
  signInWithPassword: vi.fn(),
  signUp: vi.fn(),
  resend: vi.fn(),
  signInWithOtp: vi.fn(),
  signInWithOAuth: vi.fn(),
  signInWithIdToken: vi.fn(),
  signOut: vi.fn(),
  getUser: vi.fn(),
  updateUser: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  startAutoRefresh: vi.fn().mockResolvedValue(undefined),
  stopAutoRefresh: vi.fn().mockResolvedValue(undefined),
};

/** Fake Supabase client returned by the mocked createClient factory. */
const fakeClient: any = {
  auth: fakeAuth,
  from: vi.fn().mockReturnValue({
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data: null, error: null }),
    update: vi.fn().mockReturnThis(),
  }),
  storage: {
    from: vi.fn().mockReturnValue({
      upload: vi.fn().mockResolvedValue({ error: null }),
      getPublicUrl: vi.fn().mockReturnValue({ data: { publicUrl: 'https://cdn.example.com/avatar.jpg' } }),
    }),
  },
};

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => fakeClient),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: vi.fn().mockReturnValue(false) },
}));

vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn().mockResolvedValue(undefined) },
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildService(): AuthService {
  TestBed.configureTestingModule({ providers: [AuthService] });
  return TestBed.inject(AuthService);
}

function makeSession(accessToken = 'valid-jwt-token') {
  return {
    access_token: accessToken,
    token_type: 'bearer',
    expires_in: 3600,
    refresh_token: 'refresh-token',
    user: { id: 'user-id-1', email: 'test@example.com' },
  };
}

// ---------------------------------------------------------------------------
// signInWithEmail
// ---------------------------------------------------------------------------

describe('AuthService — signInWithEmail', () => {
  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('resolves without error when credentials are valid', async () => {
    // Arrange
    fakeAuth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    fakeAuth.signInWithPassword.mockResolvedValue({ error: null });
    const service = buildService();
    await service.sessionReady;

    // Act + Assert
    await expect(service.signInWithEmail('user@example.com', 'password123')).resolves.toBeUndefined();
  });

  it('throws when Supabase returns an error', async () => {
    // Arrange
    fakeAuth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    const authError = new Error('Invalid login credentials');
    fakeAuth.signInWithPassword.mockResolvedValue({ error: authError });
    const service = buildService();
    await service.sessionReady;

    // Act + Assert
    await expect(service.signInWithEmail('bad@example.com', 'wrong')).rejects.toThrow('Invalid login credentials');
  });

  it('populates the session signal when onAuthStateChange fires after login', async () => {
    // Arrange
    const session = makeSession();
    fakeAuth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    fakeAuth.signInWithPassword.mockResolvedValue({ error: null });

    let authStateCallback: ((event: string, session: unknown) => void) | null = null;
    fakeAuth.onAuthStateChange.mockImplementation((cb: (e: string, s: unknown) => void) => {
      authStateCallback = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });

    const service = buildService();
    await service.sessionReady;

    // Act — simulate Supabase firing SIGNED_IN
    authStateCallback?.('SIGNED_IN', session);

    // Assert
    expect(service.session()).toEqual(session);
    expect(service.user()).toEqual(session.user);
    expect(service.isLoggedIn()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// signOut
// ---------------------------------------------------------------------------

describe('AuthService — signOut', () => {
  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('clears the session and user signals when onAuthStateChange fires null session', async () => {
    // Arrange — start with an active session
    const session = makeSession();
    let authStateCallback: ((event: string, session: unknown) => void) | null = null;
    fakeAuth.onAuthStateChange.mockImplementation((cb: (e: string, s: unknown) => void) => {
      authStateCallback = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    fakeAuth.getSession.mockResolvedValue({ data: { session }, error: null });
    fakeAuth.signOut.mockResolvedValue({ error: null });

    const service = buildService();
    await service.sessionReady;

    // Seed a signed-in state
    authStateCallback?.('SIGNED_IN', session);
    expect(service.isLoggedIn()).toBe(true);

    // Act — simulate Supabase firing SIGNED_OUT with null session
    await service.signOut();
    authStateCallback?.('SIGNED_OUT', null);

    // Assert
    expect(service.session()).toBeNull();
    expect(service.user()).toBeNull();
    expect(service.isLoggedIn()).toBe(false);
  });

  it('calls supabase.auth.signOut', async () => {
    // Arrange
    fakeAuth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    fakeAuth.signOut.mockResolvedValue({ error: null });
    const service = buildService();
    await service.sessionReady;

    // Act
    await service.signOut();

    // Assert
    expect(fakeAuth.signOut).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// freshToken
// ---------------------------------------------------------------------------

describe('AuthService — freshToken', () => {
  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('returns the access_token from getSession on success', async () => {
    // Arrange
    const session = makeSession('fresh-valid-token');
    fakeAuth.getSession.mockResolvedValueOnce({ data: { session: null }, error: null }); // constructor call
    fakeAuth.getSession.mockResolvedValueOnce({ data: { session }, error: null }); // freshToken call
    const service = buildService();
    await service.sessionReady;

    // Act
    const token = await service.freshToken();

    // Assert
    expect(token).toBe('fresh-valid-token');
  });

  it('returns null when getSession resolves with no session', async () => {
    // Arrange
    fakeAuth.getSession.mockResolvedValueOnce({ data: { session: null }, error: null }); // constructor
    fakeAuth.getSession.mockResolvedValueOnce({ data: { session: null }, error: null }); // freshToken
    const service = buildService();
    await service.sessionReady;

    // Act
    const token = await service.freshToken();

    // Assert
    expect(token).toBeNull();
  });

  it.skip(
    'returns the cached stale access_token when getSession throws (FIXME: should refresh-or-logout)',
    async () => {
      // FIXME(tdd-rollout): freshToken should refresh-or-logout on getSession error,
      // not return cached stale — see tdd-rollout-inventory.md
      //
      // Current (buggy) behavior documented here:
      // When supabase.auth.getSession() throws (network blip / transient error),
      // freshToken catches the error and falls back to this._session()?.access_token.
      // The interceptor will then ship a potentially-expired JWT to the backend,
      // causing a spurious 401. The correct behavior is to attempt a token refresh
      // or log the user out if the session cannot be recovered.

      // Arrange — seed the _session signal by firing onAuthStateChange with a stale session
      const staleSession = makeSession('stale-cached-token');
      let authStateCallback: ((event: string, session: unknown) => void) | null = null;
      fakeAuth.onAuthStateChange.mockImplementation((cb: (e: string, s: unknown) => void) => {
        authStateCallback = cb;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      });
      fakeAuth.getSession.mockResolvedValueOnce({ data: { session: staleSession }, error: null }); // constructor
      fakeAuth.getSession.mockRejectedValueOnce(new Error('Network blip')); // freshToken call

      const service = buildService();
      await service.sessionReady;
      authStateCallback?.('SIGNED_IN', staleSession);

      // Act
      const token = await service.freshToken();

      // Assert — current buggy behavior: returns stale cached token instead of refreshing
      expect(token).toBe('stale-cached-token');
    },
  );
});

// ---------------------------------------------------------------------------
// isLoggedIn computed signal
// ---------------------------------------------------------------------------

describe('AuthService — isLoggedIn computed', () => {
  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('is false when no session exists at construction', async () => {
    // Arrange
    fakeAuth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    const service = buildService();
    await service.sessionReady;

    // Assert
    expect(service.isLoggedIn()).toBe(false);
    expect(service.accessToken()).toBeNull();
  });

  it('accessToken signal reflects the active session token', async () => {
    // Arrange
    const session = makeSession('signal-token');
    let authStateCallback: ((event: string, session: unknown) => void) | null = null;
    fakeAuth.onAuthStateChange.mockImplementation((cb: (e: string, s: unknown) => void) => {
      authStateCallback = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    fakeAuth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    const service = buildService();
    await service.sessionReady;

    // Act
    authStateCallback?.('SIGNED_IN', session);

    // Assert
    expect(service.accessToken()).toBe('signal-token');
  });
});

// ---------------------------------------------------------------------------
// isPrivateRelayEmail (static helper)
// ---------------------------------------------------------------------------

describe('AuthService — isPrivateRelayEmail', () => {
  it('returns true for an Apple Hide-My-Email relay address', () => {
    expect(AuthService.isPrivateRelayEmail('abc123@privaterelay.appleid.com')).toBe(true);
  });

  it('returns false for a regular email address', () => {
    expect(AuthService.isPrivateRelayEmail('user@example.com')).toBe(false);
  });

  it('returns false for null', () => {
    expect(AuthService.isPrivateRelayEmail(null)).toBe(false);
  });

  it('returns false for undefined', () => {
    expect(AuthService.isPrivateRelayEmail(undefined)).toBe(false);
  });

  it('is case-insensitive for the domain suffix', () => {
    expect(AuthService.isPrivateRelayEmail('abc@PRIVATERELAY.APPLEID.COM')).toBe(true);
  });
});
