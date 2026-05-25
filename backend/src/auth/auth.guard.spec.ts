/**
 * AuthGuard — characterization tests (TDD rollout Wave 1, Step 3).
 *
 * What this spec proves:
 *   1. Missing Authorization header → throws UnauthorizedException, controller
 *      never reached.
 *   2. Header that does not start with 'Bearer ' → throws UnauthorizedException.
 *   3. Valid Bearer token → req.user populated, canActivate returns true.
 *   4. validateToken failure → throws, req.user is NOT set (no partial state
 *      leak).
 *   5. Empty Bearer token string (header = 'Bearer ') → delegates to
 *      validateToken with an empty string (current behavior locked in).
 *   6. Lowercase 'bearer ' prefix → throws (startsWith is case-sensitive —
 *      current behavior locked in).
 *
 * Mock strategy:
 *   Mock AuthService.validateToken directly — the guard only calls one service
 *   method. Build a minimal ExecutionContext test double around a plain object
 *   request.
 */

import { UnauthorizedException } from '@nestjs/common';
import { ExecutionContext } from '@nestjs/common';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';

function buildContext(headers: Record<string, string | undefined>): {
  context: ExecutionContext;
  request: Record<string, unknown>;
} {
  const request: Record<string, unknown> = { headers };
  const context = {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
  return { context, request };
}

function buildGuard(validateToken: jest.Mock): AuthGuard {
  const authService = {
    validateToken,
  } as unknown as AuthService;
  return new AuthGuard(authService);
}

describe('AuthGuard', () => {
  describe('canActivate — missing or malformed Authorization header', () => {
    it('throws UnauthorizedException when Authorization header is absent', async () => {
      // Arrange
      const guard = buildGuard(jest.fn());
      const { context } = buildContext({});

      // Act & Assert
      await expect(guard.canActivate(context)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('throws UnauthorizedException when Authorization header is undefined', async () => {
      const guard = buildGuard(jest.fn());
      const { context } = buildContext({ authorization: undefined });

      await expect(guard.canActivate(context)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('throws UnauthorizedException when Authorization header lacks Bearer prefix', async () => {
      // Arrange — e.g. Basic auth or raw token
      const guard = buildGuard(jest.fn());
      const { context } = buildContext({ authorization: 'Basic dXNlcjpwYXNz' });

      // Act & Assert
      await expect(guard.canActivate(context)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('throws UnauthorizedException with lowercase bearer prefix (case-sensitive check)', async () => {
      // Arrange — current implementation uses exact 'Bearer ' check
      const guard = buildGuard(jest.fn());
      const { context } = buildContext({ authorization: 'bearer valid-jwt' });

      // Act & Assert — locks in current case-sensitive behavior
      await expect(guard.canActivate(context)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('throws with the expected message', async () => {
      const guard = buildGuard(jest.fn());
      const { context } = buildContext({});

      await expect(guard.canActivate(context)).rejects.toThrow(
        'Missing Bearer token',
      );
    });
  });

  describe('canActivate — valid Bearer token', () => {
    it('attaches the user to the request and returns true', async () => {
      // Arrange
      const user = { id: 'user-1', email: 'alice@example.com' };
      const validateToken = jest.fn().mockResolvedValue(user);
      const guard = buildGuard(validateToken);
      const { context, request } = buildContext({
        authorization: 'Bearer valid-jwt',
      });

      // Act
      const result = await guard.canActivate(context);

      // Assert
      expect(result).toBe(true);
      expect(request['user']).toEqual(user);
      expect(validateToken).toHaveBeenCalledWith('valid-jwt');
    });

    it('correctly strips the 7-char Bearer prefix before calling validateToken', async () => {
      // Arrange
      const validateToken = jest.fn().mockResolvedValue({ id: 'u', email: '' });
      const guard = buildGuard(validateToken);
      const { context } = buildContext({
        authorization: 'Bearer my-secret-token',
      });

      // Act
      await guard.canActivate(context);

      // Assert
      expect(validateToken).toHaveBeenCalledWith('my-secret-token');
    });
  });

  describe('canActivate — token validation failure', () => {
    it('propagates UnauthorizedException from validateToken', async () => {
      // Arrange
      const validateToken = jest
        .fn()
        .mockRejectedValue(
          new UnauthorizedException('Invalid or expired token'),
        );
      const guard = buildGuard(validateToken);
      const { context } = buildContext({
        authorization: 'Bearer expired-jwt',
      });

      // Act & Assert
      await expect(guard.canActivate(context)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('does not set req.user when validateToken throws', async () => {
      // Arrange — partial-state-leak guard
      const validateToken = jest
        .fn()
        .mockRejectedValue(new UnauthorizedException('bad token'));
      const guard = buildGuard(validateToken);
      const { context, request } = buildContext({
        authorization: 'Bearer bad-jwt',
      });

      // Act
      await expect(guard.canActivate(context)).rejects.toThrow();

      // Assert — user must not be attached
      expect(request['user']).toBeUndefined();
    });
  });

  describe('canActivate — empty Bearer token string', () => {
    it('delegates empty token to validateToken rather than pre-validating it', async () => {
      // Arrange — header is exactly 'Bearer ' (trailing space only)
      // Current behavior: startsWith('Bearer ') is true → slice(7) = '' → delegates.
      const validateToken = jest
        .fn()
        .mockRejectedValue(
          new UnauthorizedException('Invalid or expired token'),
        );
      const guard = buildGuard(validateToken);
      const { context } = buildContext({ authorization: 'Bearer ' });

      // Act & Assert
      await expect(guard.canActivate(context)).rejects.toThrow(
        UnauthorizedException,
      );
      // Guard must have forwarded the empty string to the service
      expect(validateToken).toHaveBeenCalledWith('');
    });
  });

  describe('canActivate — malformed token body (garbage after Bearer prefix)', () => {
    it('rejects malformed token without crashing — returns 401 not 500', async () => {
      // Arrange — header has valid 'Bearer ' prefix but the token body is garbage.
      // validateToken is the service boundary; guard must not blow up before reaching it.
      const validateToken = jest
        .fn()
        .mockRejectedValue(
          new UnauthorizedException('Invalid or expired token'),
        );
      const guard = buildGuard(validateToken);
      const { context, request } = buildContext({
        authorization: 'Bearer ###@@@!!!not-a-real-jwt',
      });

      // Act & Assert
      await expect(guard.canActivate(context)).rejects.toThrow(
        UnauthorizedException,
      );
      // Guard must not attach user on failure
      expect(request['user']).toBeUndefined();
      // Guard must have forwarded the garbage string — no pre-rejection
      expect(validateToken).toHaveBeenCalledWith('###@@@!!!not-a-real-jwt');
    });
  });

  describe('canActivate — Supabase outage (AuthService throws non-Unauthorized error)', () => {
    it('fails closed when AuthService throws a non-HTTP error — rejects and does not attach user', async () => {
      // Arrange — simulate infra-level failure: service throws a raw Error
      // (not an UnauthorizedException). Guard must still reject the request
      // and must NOT silently allow it through.
      // IMPORTANT: current auth.guard.ts propagates the raw Error as-is because
      // it has no try/catch. This test verifies the guard does not silently allow
      // the request. If the error surfaces as a non-UnauthorizedException, see
      // "Real bugs surfaced" in the coverage report.
      const validateToken = jest
        .fn()
        .mockRejectedValue(new Error('ECONNRESET: Supabase unreachable'));
      const guard = buildGuard(validateToken);
      const { context, request } = buildContext({
        authorization: 'Bearer valid-looking-jwt',
      });

      // Act & Assert — guard must reject (fail closed), regardless of error type
      await expect(guard.canActivate(context)).rejects.toThrow();
      // user must never be attached when the service throws
      expect(request['user']).toBeUndefined();
    });
  });

  describe('canActivate — user_id claim vs request body mismatch', () => {
    // SECURITY BUG: AuthGuard does NOT compare the JWT's user id against
    // req.body.user_id. This check does not exist anywhere in AuthGuard.
    // Any controller accepting a body with user_id must perform this check
    // themselves (or a dedicated guard must be added).
    // Tracked as a security finding — see Step 4 coverage report.
    it.todo('rejects when JWT user_id does not match request body user_id');
  });
});
