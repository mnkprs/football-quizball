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
});
