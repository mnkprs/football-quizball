/**
 * UserIdMatchGuard — unit spec.
 *
 * Closes the horizontal-priv-esc gap surfaced in auth.guard.spec.ts.
 * The earlier `it.todo('rejects when JWT user_id does not match request
 * body user_id')` is lifted into a working integration assertion in
 * auth.guard.spec.ts; this file pins the standalone guard semantics.
 *
 * Permissive cases verified here:
 *   - Body absent / fields absent / empty-string → allow.
 * Strict cases verified here:
 *   - snake_case mismatch → ForbiddenException + Logger.warn with both ids.
 *   - camelCase mismatch → ForbiddenException + Logger.warn with both ids.
 *   - Both keys present, only one mismatches → ForbiddenException.
 *
 * Empty-string note: an attacker who tampered with the body would send a
 * concrete forged uuid, not ''. Treating '' as "absent" lets server
 * handlers fall through to request.user.id without the guard short-
 * circuiting them. Documented here so a future reviewer doesn't tighten
 * this without understanding the contract.
 */

import { ExecutionContext, ForbiddenException, Logger } from '@nestjs/common';
import { UserIdMatchGuard } from './user-id-match.guard';

function buildContext(
  body: Record<string, unknown> | undefined,
  user: { id: string } | undefined,
): ExecutionContext {
  const request = { body, user };
  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
}

describe('UserIdMatchGuard', () => {
  let guard: UserIdMatchGuard;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    guard = new UserIdMatchGuard();
    // Spy on the Logger.warn used inside the guard instance.
    warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  describe('permissive cases (no enforcement)', () => {
    it('allows when request body is absent', () => {
      // Arrange
      const ctx = buildContext(undefined, { id: 'user-1' });

      // Act
      const result = guard.canActivate(ctx);

      // Assert
      expect(result).toBe(true);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('allows when neither user_id nor userId is in body', () => {
      const ctx = buildContext({ answer: 'foo' }, { id: 'user-1' });
      expect(guard.canActivate(ctx)).toBe(true);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('treats empty-string user_id as absent and allows', () => {
      // See spec header comment — '' falls through to handler logic.
      const ctx = buildContext({ user_id: '' }, { id: 'user-1' });
      expect(guard.canActivate(ctx)).toBe(true);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('treats empty-string userId as absent and allows', () => {
      const ctx = buildContext({ userId: '' }, { id: 'user-1' });
      expect(guard.canActivate(ctx)).toBe(true);
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe('snake_case matching', () => {
    it('allows when body.user_id === request.user.id', () => {
      const ctx = buildContext({ user_id: 'user-1' }, { id: 'user-1' });
      expect(guard.canActivate(ctx)).toBe(true);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('throws ForbiddenException when body.user_id !== request.user.id', () => {
      const ctx = buildContext(
        { user_id: 'attacker-target' },
        { id: 'attacker' },
      );
      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });

    it('throws with message "user_id mismatch" on snake_case mismatch', () => {
      const ctx = buildContext(
        { user_id: 'attacker-target' },
        { id: 'attacker' },
      );
      expect(() => guard.canActivate(ctx)).toThrow('user_id mismatch');
    });

    it('logs warn with both ids on snake_case mismatch', () => {
      const ctx = buildContext(
        { user_id: 'victim-uuid' },
        { id: 'attacker-uuid' },
      );
      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const msg = warnSpy.mock.calls[0]?.[0] as string;
      expect(msg).toContain('victim-uuid');
      expect(msg).toContain('attacker-uuid');
    });
  });

  describe('camelCase matching', () => {
    it('allows when body.userId === request.user.id', () => {
      const ctx = buildContext({ userId: 'user-1' }, { id: 'user-1' });
      expect(guard.canActivate(ctx)).toBe(true);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('throws ForbiddenException when body.userId !== request.user.id', () => {
      const ctx = buildContext(
        { userId: 'attacker-target' },
        { id: 'attacker' },
      );
      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });

    it('logs warn with both ids on camelCase mismatch', () => {
      const ctx = buildContext(
        { userId: 'victim-uuid' },
        { id: 'attacker-uuid' },
      );
      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const msg = warnSpy.mock.calls[0]?.[0] as string;
      expect(msg).toContain('victim-uuid');
      expect(msg).toContain('attacker-uuid');
    });
  });

  describe('both keys present', () => {
    it('allows when both user_id and userId match auth.user.id', () => {
      const ctx = buildContext(
        { user_id: 'user-1', userId: 'user-1' },
        { id: 'user-1' },
      );
      expect(guard.canActivate(ctx)).toBe(true);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('rejects when snake_case matches but camelCase mismatches (strict)', () => {
      // Defense-in-depth: a forged second key would otherwise sneak past if
      // downstream code reads camelCase while the guard only checked snake.
      const ctx = buildContext(
        { user_id: 'user-1', userId: 'attacker-target' },
        { id: 'user-1' },
      );
      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });

    it('rejects when camelCase matches but snake_case mismatches (strict)', () => {
      const ctx = buildContext(
        { user_id: 'attacker-target', userId: 'user-1' },
        { id: 'user-1' },
      );
      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });

    it('rejects when both keys present and both mismatch', () => {
      const ctx = buildContext(
        { user_id: 'forge-a', userId: 'forge-b' },
        { id: 'user-1' },
      );
      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });
  });

  describe('hostile body shapes', () => {
    it('ignores non-string user_id (e.g. number) and allows', () => {
      // Type-coercion attack surface — a numeric 0 would coerce equal-ish.
      // Guard treats non-string as "not a claim" and falls through; the
      // downstream handler/DTO validator should reject the malformed shape.
      const ctx = buildContext(
        { user_id: 12345 as unknown as string },
        { id: 'user-1' },
      );
      expect(guard.canActivate(ctx)).toBe(true);
    });

    it('ignores object user_id (prototype-pollution-style payload) and allows', () => {
      const ctx = buildContext(
        { user_id: { toString: () => 'user-1' } as unknown as string },
        { id: 'user-1' },
      );
      expect(guard.canActivate(ctx)).toBe(true);
    });
  });
});
