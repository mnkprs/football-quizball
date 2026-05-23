/**
 * ProGuard — characterization tests (TDD Wave 3, Step 1).
 *
 * IMPORTANT DISCOVERY: ProGuard is a no-op. Lines 27-30 of pro.guard.ts
 * unconditionally return `true` regardless of `is_pro`. The comment reads:
 * "Solo and Blitz are now free — this guard allows all authenticated users
 * through. Kept for backwards compatibility; remove if no longer referenced."
 *
 * This means:
 *   - Tests locking the CURRENT (no-op) behavior pass.
 *   - Tests for the INTENDED gating (non-pro → ForbiddenException) are
 *     .skip'd with FIXME(tdd-wave3) below.
 *
 * What this spec proves (current behavior):
 *   1. No Authorization header → HttpException(UNAUTHORIZED).
 *   2. Non-Bearer prefix → HttpException(UNAUTHORIZED).
 *   3. Authenticated non-pro user → passes (returns true, sets proStatus).
 *   4. Authenticated pro user → passes (returns true, sets proStatus).
 *   5. getProStatus returns null → defaults to is_pro=false, still passes.
 *   6. getProStatus rejects → propagates the error (no try/catch in guard).
 *   7. req.user already set → skips token validation entirely.
 *   8. Empty Bearer token string → delegates to validateToken with ''.
 *
 * FIXME items (see .skip tests):
 *   A. Non-pro user passes through despite guard name — gating intent disabled.
 *   B. getProStatus rejection is not caught — could 500 in production.
 *   C. Guard never throws ForbiddenException — plan acceptance criterion unmet.
 */

import { HttpException, HttpStatus } from '@nestjs/common';
import { ExecutionContext } from '@nestjs/common';
import { ProGuard } from './pro.guard';
import { AuthService } from './auth.service';
import { SupabaseService } from '../supabase/supabase.service';
import { makeSupabaseMock } from '../../test/helpers/supabase.mock';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildContext(
  headers: Record<string, string | undefined>,
  existingUser?: Record<string, unknown>,
): { context: ExecutionContext; request: Record<string, unknown> } {
  const request: Record<string, unknown> = { headers };
  if (existingUser !== undefined) {
    request['user'] = existingUser;
  }
  const context = {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
  return { context, request };
}

function buildGuard(
  validateToken: jest.Mock,
  supabaseOverrides: Partial<jest.Mocked<SupabaseService>> = {},
): ProGuard {
  const authService = { validateToken } as unknown as AuthService;
  const supabaseService = makeSupabaseMock(
    supabaseOverrides,
  ) as unknown as SupabaseService;
  return new ProGuard(authService, supabaseService);
}

const FAKE_USER = { id: 'user-abc', email: 'player@example.com' };

// ---------------------------------------------------------------------------
// Missing / malformed Authorization header
// ---------------------------------------------------------------------------

describe('ProGuard — missing or malformed Authorization header', () => {
  it('throws HttpException(UNAUTHORIZED) when Authorization header is absent', async () => {
    // Arrange
    const guard = buildGuard(jest.fn());
    const { context } = buildContext({});

    // Act & Assert
    await expect(guard.canActivate(context)).rejects.toThrow(HttpException);
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
    });
  });

  it('throws HttpException(UNAUTHORIZED) when header is undefined', async () => {
    const guard = buildGuard(jest.fn());
    const { context } = buildContext({ authorization: undefined });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
    });
  });

  it('throws HttpException(UNAUTHORIZED) when header lacks Bearer prefix', async () => {
    const guard = buildGuard(jest.fn());
    const { context } = buildContext({ authorization: 'Basic dXNlcjpwYXNz' });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
    });
  });

  it('throws HttpException(UNAUTHORIZED) with lowercase bearer prefix (case-sensitive)', async () => {
    const guard = buildGuard(jest.fn());
    const { context } = buildContext({ authorization: 'bearer valid-jwt' });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
    });
  });

  it('throws with message "Unauthorized"', async () => {
    const guard = buildGuard(jest.fn());
    const { context } = buildContext({});

    await expect(guard.canActivate(context)).rejects.toThrow('Unauthorized');
  });
});

// ---------------------------------------------------------------------------
// Authenticated non-pro user — current behavior: passes through (no-op)
// ---------------------------------------------------------------------------

describe('ProGuard — authenticated non-pro user (current no-op behavior)', () => {
  it('returns true for a non-pro user (guard is currently a no-op)', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
    });
    const { context } = buildContext({ authorization: 'Bearer valid-jwt' });

    // Act
    const result = await guard.canActivate(context);

    // Assert — current behavior: unconditionally passes
    expect(result).toBe(true);
  });

  it('sets request.proStatus.is_pro = false for non-pro user', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
    });
    const { context, request } = buildContext({
      authorization: 'Bearer valid-jwt',
    });

    // Act
    await guard.canActivate(context);

    // Assert
    expect(request['proStatus']).toEqual({ is_pro: false });
  });

  it('attaches the user to the request from validateToken', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
    });
    const { context, request } = buildContext({
      authorization: 'Bearer valid-jwt',
    });

    // Act
    await guard.canActivate(context);

    // Assert
    expect(request['user']).toEqual(FAKE_USER);
    expect(validateToken).toHaveBeenCalledWith('valid-jwt');
  });
});

// ---------------------------------------------------------------------------
// FIXME(tdd-wave3): Non-pro user should be blocked but currently passes
// ---------------------------------------------------------------------------

describe('ProGuard — FIXME: intended gating behavior (disabled)', () => {
  // FIXME(tdd-wave3): ProGuard is named "ProGuard" but unconditionally returns
  // true for all authenticated users. Non-pro users should receive
  // ForbiddenException (or 403 HttpException), but the guard instead lets them
  // through. Either the guard should be restored to gating behavior or it
  // should be renamed / removed to avoid misleading callers. GH issue pending.
  it.skip('should throw ForbiddenException for a non-pro user', async () => {
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
    });
    const { context } = buildContext({ authorization: 'Bearer valid-jwt' });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
    });
  });

  // FIXME(tdd-wave3): With the no-op in place, this guard provides zero paywall
  // enforcement. Any route decorated with @UseGuards(ProGuard) is freely
  // accessible to free users. If ProGuard is intentionally disabled, all
  // decorator usages should be audited and removed to prevent false confidence
  // in access control. GH issue pending.
  it.skip('non-pro decorated route should be inaccessible', async () => {
    // This is a sentinel test to track that the no-op is intentional and
    // tracked — not silently broken.
    expect(true).toBe(false); // must fail when skip is lifted
  });
});

// ---------------------------------------------------------------------------
// Authenticated pro user — passes
// ---------------------------------------------------------------------------

describe('ProGuard — authenticated pro user', () => {
  it('returns true for a pro user', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: true }),
    });
    const { context } = buildContext({ authorization: 'Bearer valid-jwt' });

    // Act
    const result = await guard.canActivate(context);

    // Assert
    expect(result).toBe(true);
  });

  it('sets request.proStatus.is_pro = true for a pro user', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: true }),
    });
    const { context, request } = buildContext({
      authorization: 'Bearer valid-jwt',
    });

    // Act
    await guard.canActivate(context);

    // Assert
    expect(request['proStatus']).toEqual({ is_pro: true });
  });
});

// ---------------------------------------------------------------------------
// getProStatus returns null — defaults to is_pro=false
// ---------------------------------------------------------------------------

describe('ProGuard — getProStatus returns null (missing entitlement row)', () => {
  it('defaults is_pro to false when getProStatus returns null', async () => {
    // Arrange — null simulates no entitlement row in DB
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue(null),
    });
    const { context, request } = buildContext({
      authorization: 'Bearer valid-jwt',
    });

    // Act
    await guard.canActivate(context);

    // Assert — null coalescces to false, does not 500
    expect(request['proStatus']).toEqual({ is_pro: false });
  });

  it('still returns true (no-op) when entitlement row is absent', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue(null),
    });
    const { context } = buildContext({ authorization: 'Bearer valid-jwt' });

    // Act
    const result = await guard.canActivate(context);

    // Assert
    expect(result).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// FIXME(tdd-wave3): getProStatus rejects — unhandled promise rejection
// ---------------------------------------------------------------------------

describe('ProGuard — getProStatus rejection (unhandled)', () => {
  // FIXME(tdd-wave3): pro.guard.ts has no try/catch around getProStatus(). If
  // the Supabase call rejects (network error, DB timeout), the guard will
  // propagate the raw error — which NestJS will surface as a 500. The acceptance
  // criterion requires "missing/invalid entitlement metadata → ForbiddenException
  // (not 500)". Current behavior violates this. GH issue pending.
  it.skip('should throw ForbiddenException (not 500) when getProStatus rejects', async () => {
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockRejectedValue(new Error('DB timeout')),
    });
    const { context } = buildContext({ authorization: 'Bearer valid-jwt' });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
    });
  });

  it('propagates the raw error when getProStatus rejects (current behavior locked in)', async () => {
    // Arrange — locks the CURRENT (buggy) behavior: raw error propagates
    const dbError = new Error('DB timeout');
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockRejectedValue(dbError),
    });
    const { context } = buildContext({ authorization: 'Bearer valid-jwt' });

    // Act & Assert — currently throws the raw DB error (not a structured HttpException)
    await expect(guard.canActivate(context)).rejects.toThrow('DB timeout');
  });
});

// ---------------------------------------------------------------------------
// req.user already set — skips token validation
// ---------------------------------------------------------------------------

describe('ProGuard — req.user already set (AuthGuard ran first)', () => {
  it('skips validateToken when req.user is already populated', async () => {
    // Arrange — AuthGuard would have already set req.user
    const validateToken = jest.fn();
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
    });
    const { context } = buildContext({}, FAKE_USER);

    // Act
    await guard.canActivate(context);

    // Assert — no Authorization header needed, validateToken never called
    expect(validateToken).not.toHaveBeenCalled();
  });

  it('uses the existing req.user.id for getProStatus when user is pre-set', async () => {
    // Arrange
    const getProStatus = jest.fn().mockResolvedValue({ is_pro: true });
    const guard = buildGuard(jest.fn(), { getProStatus });
    const { context } = buildContext({}, FAKE_USER);

    // Act
    await guard.canActivate(context);

    // Assert
    expect(getProStatus).toHaveBeenCalledWith(FAKE_USER.id);
  });
});

// ---------------------------------------------------------------------------
// Empty Bearer token — delegates to validateToken
// ---------------------------------------------------------------------------

describe('ProGuard — empty Bearer token string', () => {
  it('delegates empty token string to validateToken rather than pre-validating it', async () => {
    // Arrange — header is exactly 'Bearer ' (7 chars, token is '')
    const validateToken = jest
      .fn()
      .mockRejectedValue(new Error('Invalid token'));
    const guard = buildGuard(validateToken);
    const { context } = buildContext({ authorization: 'Bearer ' });

    // Act & Assert — current behavior: slice(7)='' is forwarded
    await expect(guard.canActivate(context)).rejects.toThrow('Invalid token');
    expect(validateToken).toHaveBeenCalledWith('');
  });
});
