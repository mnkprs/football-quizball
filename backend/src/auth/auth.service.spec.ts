/**
 * AuthService — characterization tests (TDD rollout Wave 1, Step 3).
 *
 * What this spec proves:
 *   1. validateToken returns a user object for a valid Supabase JWT.
 *   2. validateToken throws UnauthorizedException for an expired/invalid token.
 *   3. validateToken throws UnauthorizedException (not an unhandled 500) when
 *      supabase.auth.getUser itself returns an error object.
 *   4. When data.user.email is undefined the return value normalises to ''.
 *
 * Surface not present in the implementation:
 *   - getUserFromRequest() — listed in the inventory surface map but does NOT
 *     exist in auth.service.ts. No spec written. Flagged in the Step 3 handoff.
 *
 * Mock strategy:
 *   makeSupabaseMock() with a client override supplying auth.getUser — the
 *   public method surface of SupabaseService wraps a real SupabaseClient in
 *   `this.supabaseService.client`. We stub that property via the overrides arg
 *   rather than mocking @supabase/supabase-js directly.
 */

import { UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { VerifiedTokenCacheService } from './verified-token-cache.service';
import { makeSupabaseMock } from '../../test/helpers/supabase.mock';

function buildService(
  getUser: jest.Mock,
  cache: VerifiedTokenCacheService = new VerifiedTokenCacheService(),
): AuthService {
  const supabase = makeSupabaseMock({
    client: { auth: { getUser } },
  } as unknown as Parameters<typeof makeSupabaseMock>[0]);

  return new AuthService(supabase as never, cache);
}

describe('AuthService', () => {
  describe('validateToken — valid token', () => {
    it('returns id and email when Supabase returns a user', async () => {
      // Arrange
      const getUser = jest.fn().mockResolvedValue({
        data: { user: { id: 'user-123', email: 'alice@example.com' } },
        error: null,
      });
      const service = buildService(getUser);

      // Act
      const result = await service.validateToken('valid-jwt');

      // Assert
      expect(result).toEqual({ id: 'user-123', email: 'alice@example.com' });
      expect(getUser).toHaveBeenCalledWith('valid-jwt');
    });

    it('normalises undefined email to empty string', async () => {
      // Arrange — Supabase users can have no email (e.g. phone auth)
      const getUser = jest.fn().mockResolvedValue({
        data: { user: { id: 'user-456', email: undefined } },
        error: null,
      });
      const service = buildService(getUser);

      // Act
      const result = await service.validateToken('valid-jwt');

      // Assert
      expect(result).toEqual({ id: 'user-456', email: '' });
    });
  });

  describe('validateToken — invalid / expired token', () => {
    it('throws UnauthorizedException when Supabase returns an error', async () => {
      // Arrange
      const getUser = jest.fn().mockResolvedValue({
        data: { user: null },
        error: { message: 'JWT expired' },
      });
      const service = buildService(getUser);

      // Act & Assert
      await expect(service.validateToken('expired-jwt')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('throws UnauthorizedException when Supabase returns no user and no error', async () => {
      // Arrange — data.user is null, error is null (user not found)
      const getUser = jest.fn().mockResolvedValue({
        data: { user: null },
        error: null,
      });
      const service = buildService(getUser);

      // Act & Assert
      await expect(service.validateToken('unknown-jwt')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('throws UnauthorizedException with an informative message', async () => {
      // Arrange
      const getUser = jest.fn().mockResolvedValue({
        data: { user: null },
        error: { message: 'invalid signature' },
      });
      const service = buildService(getUser);

      // Act & Assert — must NOT throw a generic Error or 500
      await expect(service.validateToken('bad-jwt')).rejects.toThrow(
        'Invalid or expired token',
      );
    });

    it('does not swallow the Supabase error — exception is an UnauthorizedException, not a raw Error', async () => {
      // Arrange
      const getUser = jest.fn().mockResolvedValue({
        data: { user: null },
        error: { message: 'network timeout' },
      });
      const service = buildService(getUser);

      // Act & Assert
      const rejection = service.validateToken('jwt');
      await expect(rejection).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  describe('validateToken — Supabase outage (upstream throws)', () => {
    it('fails closed when Supabase client throws — rejects with UnauthorizedException, not raw Error', async () => {
      // Arrange — simulate network outage / timeout: getUser rejects entirely
      // (distinct from returning {data:{user:null}, error:{...}} — that is an
      // application-level failure; this is a transport/infra-level thrown error).
      const getUser = jest
        .fn()
        .mockRejectedValue(new Error('Network timeout: ECONNRESET'));
      const service = buildService(getUser);

      // Act & Assert
      // IMPORTANT: current auth.service.ts has NO try/catch around getUser().
      // If this test fails with 'Error: Network timeout: ECONNRESET' instead of
      // UnauthorizedException, that is a real bug — the service leaks a 500
      // instead of failing closed with a 401.
      await expect(service.validateToken('any-jwt')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Verified-token cache population (adversarial-sweep fix, 2026-08): only
// tokens that pass GoTrue validation may claim a per-user rate-limit bucket.
// ---------------------------------------------------------------------------
describe('AuthService — verified-token cache', () => {
  it('a successful validation graduates the token to a per-user bucket', async () => {
    const cache = new VerifiedTokenCacheService();
    const getUser = jest.fn().mockResolvedValue({
      data: { user: { id: 'user-123', email: 'a@b.c' } },
      error: null,
    });
    await buildService(getUser, cache).validateToken('real-jwt');
    expect(cache.get('real-jwt')).toBe('user-123');
  });

  it('a rejected token never enters the cache', async () => {
    const cache = new VerifiedTokenCacheService();
    const getUser = jest.fn().mockResolvedValue({
      data: { user: null },
      error: { message: 'invalid' },
    });
    await expect(
      buildService(getUser, cache).validateToken('forged-jwt'),
    ).rejects.toThrow(UnauthorizedException);
    expect(cache.get('forged-jwt')).toBeNull();
  });

  it('a GoTrue outage never enters the cache either', async () => {
    const cache = new VerifiedTokenCacheService();
    const getUser = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(
      buildService(getUser, cache).validateToken('some-jwt'),
    ).rejects.toThrow(UnauthorizedException);
    expect(cache.get('some-jwt')).toBeNull();
  });
});
