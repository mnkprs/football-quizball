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

import {
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { ExecutionContext } from '@nestjs/common';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { UserIdMatchGuard } from './user-id-match.guard';

function buildContext(
  headers: Record<string, string | undefined>,
  body?: Record<string, unknown>,
): {
  context: ExecutionContext;
  request: Record<string, unknown>;
} {
  const request: Record<string, unknown> = { headers };
  if (body !== undefined) {
    request['body'] = body;
  }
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
    // HORIZONTAL PRIV-ESC defense: AuthGuard itself does not compare the
    // JWT's user id against req.body.user_id — by design. That enforcement
    // lives in UserIdMatchGuard, which runs AFTER AuthGuard and reads the
    // request.user object that AuthGuard populated.
    //
    // These tests exercise the real chain: same request object handed to
    // AuthGuard first (which sets request.user from the JWT), then to
    // UserIdMatchGuard (which compares request.user.id to the body claim).
    // Verifies the ordering contract and closes the it.todo that previously
    // tracked this gap.

    it('chain passes when body.user_id matches the JWT user id', async () => {
      // Arrange
      const jwtUser = { id: 'real-user-1', email: 'alice@example.com' };
      const validateToken = jest.fn().mockResolvedValue(jwtUser);
      const authGuard = buildGuard(validateToken);
      const matchGuard = new UserIdMatchGuard();
      const { context, request } = buildContext(
        { authorization: 'Bearer valid-jwt' },
        { user_id: 'real-user-1', answer: 'foo' },
      );

      // Act — AuthGuard runs first, populates request.user
      const authResult = await authGuard.canActivate(context);
      // Then UserIdMatchGuard reads request.user and compares
      const matchResult = matchGuard.canActivate(context);

      // Assert
      expect(authResult).toBe(true);
      expect(matchResult).toBe(true);
      expect(request['user']).toEqual(jwtUser);
    });

    it('chain rejects with ForbiddenException when body.user_id !== JWT user id (snake_case)', async () => {
      // Arrange — JWT says caller is 'attacker', body claims 'victim'
      const jwtUser = { id: 'attacker', email: 'evil@example.com' };
      const validateToken = jest.fn().mockResolvedValue(jwtUser);
      const authGuard = buildGuard(validateToken);
      const matchGuard = new UserIdMatchGuard();
      const { context } = buildContext(
        { authorization: 'Bearer valid-jwt' },
        { user_id: 'victim', answer: 'foo' },
      );

      // Act — AuthGuard succeeds (token is valid)
      await expect(authGuard.canActivate(context)).resolves.toBe(true);

      // Assert — UserIdMatchGuard rejects the mismatch
      expect(() => matchGuard.canActivate(context)).toThrow(
        ForbiddenException,
      );
      expect(() => matchGuard.canActivate(context)).toThrow(
        'user_id mismatch',
      );
    });

    it('chain rejects with ForbiddenException when body.userId !== JWT user id (camelCase)', async () => {
      // Arrange
      const jwtUser = { id: 'attacker', email: 'evil@example.com' };
      const validateToken = jest.fn().mockResolvedValue(jwtUser);
      const authGuard = buildGuard(validateToken);
      const matchGuard = new UserIdMatchGuard();
      const { context } = buildContext(
        { authorization: 'Bearer valid-jwt' },
        { userId: 'victim', answer: 'foo' },
      );

      // Act
      await expect(authGuard.canActivate(context)).resolves.toBe(true);

      // Assert
      expect(() => matchGuard.canActivate(context)).toThrow(
        ForbiddenException,
      );
    });

    it('chain allows when body has no user_id / userId claim', async () => {
      // Most endpoints derive user from JWT and never read body.user_id.
      // The guard must be a no-op in that case.
      const jwtUser = { id: 'real-user-1', email: 'alice@example.com' };
      const validateToken = jest.fn().mockResolvedValue(jwtUser);
      const authGuard = buildGuard(validateToken);
      const matchGuard = new UserIdMatchGuard();
      const { context } = buildContext(
        { authorization: 'Bearer valid-jwt' },
        { answer: 'foo' },
      );

      await expect(authGuard.canActivate(context)).resolves.toBe(true);
      expect(matchGuard.canActivate(context)).toBe(true);
    });
  });
});
