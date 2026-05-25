/**
 * UserIdMatchGuard — unit tests.
 *
 * What this spec proves:
 *   1. Pass-through when no user_id field is present anywhere in the request.
 *   2. Pass-through when body.user_id matches the authenticated user id.
 *   3. Pass-through when params.userId matches the authenticated user id.
 *   4. Pass-through when query.userId matches the authenticated user id.
 *   5. 403 ForbiddenException when body.user_id does NOT match.
 *   6. 403 ForbiddenException when params.userId does NOT match.
 *   7. 403 ForbiddenException when query.userId does NOT match.
 *   8. 401 UnauthorizedException when AuthGuard did not run (req.user missing).
 *   9. Pass-through when all three sources are present and all match.
 *  10. 403 when body matches but params mismatches (first mismatch wins).
 *
 * Mock strategy:
 *   Build minimal ExecutionContext doubles — same pattern as auth.guard.spec.ts.
 *   No NestJS DI required; guard has no constructor dependencies.
 */

import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { UserIdMatchGuard } from './user-id-match.guard';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface FakeRequest {
  user?: { id: string };
  body?: Record<string, unknown>;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
}

function buildContext(req: FakeRequest): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

function buildGuard(): UserIdMatchGuard {
  return new UserIdMatchGuard();
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('UserIdMatchGuard', () => {
  describe('pass-through cases', () => {
    it('returns true when no user_id field is present in body, params, or query', () => {
      // Arrange
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: 'user-abc' },
        body: { answer: 'Brazil' },
        params: { id: 'session-1' },
        query: { limit: '10' },
      });

      // Act & Assert
      expect(guard.canActivate(ctx)).toBe(true);
    });

    it('returns true when body.user_id matches the authenticated user', () => {
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: 'user-abc' },
        body: { user_id: 'user-abc', score: 100 },
        params: {},
        query: {},
      });

      expect(guard.canActivate(ctx)).toBe(true);
    });

    it('returns true when params.userId matches the authenticated user', () => {
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: 'user-abc' },
        body: {},
        params: { userId: 'user-abc' },
        query: {},
      });

      expect(guard.canActivate(ctx)).toBe(true);
    });

    it('returns true when query.userId matches the authenticated user', () => {
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: 'user-abc' },
        body: {},
        params: {},
        query: { userId: 'user-abc' },
      });

      expect(guard.canActivate(ctx)).toBe(true);
    });

    it('returns true when all three sources are present and all match', () => {
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: 'user-abc' },
        body: { user_id: 'user-abc' },
        params: { userId: 'user-abc' },
        query: { userId: 'user-abc' },
      });

      expect(guard.canActivate(ctx)).toBe(true);
    });

    it('returns true when body is undefined (no body parsed)', () => {
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: 'user-abc' },
      });

      expect(guard.canActivate(ctx)).toBe(true);
    });
  });

  describe('403 ForbiddenException — mismatch cases', () => {
    it('throws ForbiddenException when body.user_id does not match authenticated user', () => {
      // Arrange
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: 'attacker-id' },
        body: { user_id: 'victim-id' },
        params: {},
        query: {},
      });

      // Act & Assert
      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });

    it('throws with the expected message on body mismatch', () => {
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: 'attacker-id' },
        body: { user_id: 'victim-id' },
      });

      expect(() => guard.canActivate(ctx)).toThrow(
        'You are not authorised to act on behalf of another user',
      );
    });

    it('throws ForbiddenException when params.userId does not match authenticated user', () => {
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: 'attacker-id' },
        body: {},
        params: { userId: 'victim-id' },
        query: {},
      });

      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });

    it('throws ForbiddenException when query.userId does not match authenticated user', () => {
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: 'attacker-id' },
        body: {},
        params: {},
        query: { userId: 'victim-id' },
      });

      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });

    it('throws ForbiddenException on params mismatch even when body is absent', () => {
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: 'user-1' },
        params: { userId: 'user-2' },
      });

      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });

    it('rejects when body matches but params mismatches (first failing source blocks)', () => {
      // body.user_id === req.user.id → passes
      // params.userId !== req.user.id → throws
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: 'user-1' },
        body: { user_id: 'user-1' },
        params: { userId: 'user-2' },
        query: {},
      });

      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });

    it('does not leak victim id in the exception message', () => {
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: 'attacker' },
        body: { user_id: 'secret-victim-uuid' },
      });

      let caughtMessage = '';
      try {
        guard.canActivate(ctx);
      } catch (err: unknown) {
        if (err instanceof ForbiddenException) {
          const response = err.getResponse();
          caughtMessage =
            typeof response === 'string'
              ? response
              : JSON.stringify(response);
        }
      }

      expect(caughtMessage).not.toContain('secret-victim-uuid');
    });
  });

  describe('401 UnauthorizedException — AuthGuard not run', () => {
    it('throws UnauthorizedException when req.user is absent (guard ordering bug)', () => {
      // Arrange — simulate AuthGuard not having run
      const guard = buildGuard();
      const ctx = buildContext({
        // no user field
        body: { user_id: 'some-id' },
      });

      // Act & Assert
      expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
    });

    it('throws UnauthorizedException when req.user exists but id is falsy', () => {
      const guard = buildGuard();
      const ctx = buildContext({
        user: { id: '' },
        body: { user_id: 'some-id' },
      });

      expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
    });
  });
});
