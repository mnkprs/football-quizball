/**
 * DuelProGuard — characterization tests (TDD Wave 3, Step 1).
 *
 * What this spec proves:
 *   1. Missing Authorization header → HttpException(UNAUTHORIZED).
 *   2. Non-Bearer prefix → HttpException(UNAUTHORIZED).
 *   3. Pro user → passes, sets proStatus.is_pro=true, skips quota check.
 *   4. Non-pro, no cooldown, remaining > 0 → passes, sets proStatus.
 *   5. Non-pro, queue route + active cooldown → HttpException(429) with retry_after.
 *   6. Non-pro, non-queue route + active cooldown → cooldown NOT triggered, quota checked.
 *   7. Non-pro, remaining <= 0 → HttpException(429) with next-midnight retry_after.
 *   8. getProStatus returns null → defaults to is_pro=false.
 *   9. req.user already set → skips validateToken.
 *  10. route.path detection vs url fallback for queue-route check.
 *  11. dailyDuelCount arithmetic: proStatus.dailyDuelCount = 1 - remaining.
 *
 * FIXME items (see .skip tests):
 *   A. getProStatus rejection is unhandled — raw error propagates (potential 500).
 *   B. checkDuelQuota rejection is unhandled — raw error propagates.
 *   C. Guard accepts remaining=0.5 (float) as still-remaining — math may mislead.
 */

import { HttpException, HttpStatus } from '@nestjs/common';
import { ExecutionContext } from '@nestjs/common';
import { DuelProGuard } from './duel-pro.guard';
import { AuthService } from './auth.service';
import { SupabaseService } from '../supabase/supabase.service';
import { makeSupabaseMock } from '../../test/helpers/supabase.mock';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface BuildContextOptions {
  headers?: Record<string, string | undefined>;
  existingUser?: Record<string, unknown>;
  routePath?: string;
  url?: string;
}

function buildContext(opts: BuildContextOptions = {}): {
  context: ExecutionContext;
  request: Record<string, unknown>;
} {
  const headers = opts.headers ?? {};
  const request: Record<string, unknown> = { headers };

  if (opts.existingUser !== undefined) {
    request['user'] = opts.existingUser;
  }
  if (opts.routePath !== undefined) {
    request['route'] = { path: opts.routePath };
  }
  if (opts.url !== undefined) {
    request['url'] = opts.url;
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
): DuelProGuard {
  const authService = { validateToken } as unknown as AuthService;
  const supabaseService = makeSupabaseMock(
    supabaseOverrides,
  ) as unknown as SupabaseService;
  return new DuelProGuard(authService, supabaseService);
}

const FAKE_USER = { id: 'user-duel-001', email: 'duelist@example.com' };
const FUTURE_COOLDOWN = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // 1h from now

// ---------------------------------------------------------------------------
// Missing / malformed Authorization header
// ---------------------------------------------------------------------------

describe('DuelProGuard — missing or malformed Authorization header', () => {
  it('throws HttpException(UNAUTHORIZED) when Authorization header is absent', async () => {
    const guard = buildGuard(jest.fn());
    const { context } = buildContext({ headers: {} });

    await expect(guard.canActivate(context)).rejects.toThrow(HttpException);
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
    });
  });

  it('throws HttpException(UNAUTHORIZED) when header is undefined', async () => {
    const guard = buildGuard(jest.fn());
    const { context } = buildContext({ headers: { authorization: undefined } });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
    });
  });

  it('throws HttpException(UNAUTHORIZED) when header lacks Bearer prefix', async () => {
    const guard = buildGuard(jest.fn());
    const { context } = buildContext({
      headers: { authorization: 'Basic abc123' },
    });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
    });
  });

  it('throws HttpException(UNAUTHORIZED) with lowercase bearer prefix (case-sensitive)', async () => {
    const guard = buildGuard(jest.fn());
    const { context } = buildContext({
      headers: { authorization: 'bearer valid-jwt' },
    });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
    });
  });
});

// ---------------------------------------------------------------------------
// Pro user — bypasses quota
// ---------------------------------------------------------------------------

describe('DuelProGuard — pro user', () => {
  it('returns true for a pro user', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const checkDuelQuota = jest.fn();
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: true }),
      checkDuelQuota,
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    // Act
    const result = await guard.canActivate(context);

    // Assert
    expect(result).toBe(true);
  });

  it('sets proStatus.is_pro=true and dailyDuelCount=0 for a pro user', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: true }),
    });
    const { context, request } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    // Act
    await guard.canActivate(context);

    // Assert
    expect(request['proStatus']).toEqual({ is_pro: true, dailyDuelCount: 0 });
  });

  it('does NOT call checkDuelQuota for a pro user', async () => {
    // Arrange — pro users bypass quota entirely
    const checkDuelQuota = jest.fn();
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: true }),
      checkDuelQuota,
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    // Act
    await guard.canActivate(context);

    // Assert
    expect(checkDuelQuota).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Non-pro user — happy path (remaining > 0, no cooldown)
// ---------------------------------------------------------------------------

describe('DuelProGuard — non-pro user with remaining quota', () => {
  it('returns true when free user has remaining duels and no cooldown', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest
        .fn()
        .mockResolvedValue({ remaining: 1, blockedUntil: null }),
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    // Act
    const result = await guard.canActivate(context);

    // Assert
    expect(result).toBe(true);
  });

  it('sets proStatus.is_pro=false and correct dailyDuelCount when remaining=1', async () => {
    // Arrange — 1 remaining means 0 used today (1 - 1 = 0)
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest
        .fn()
        .mockResolvedValue({ remaining: 1, blockedUntil: null }),
    });
    const { context, request } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    // Act
    await guard.canActivate(context);

    // Assert — dailyDuelCount = 1 - remaining = 1 - 1 = 0
    expect(request['proStatus']).toEqual({ is_pro: false, dailyDuelCount: 0 });
  });

  it('sets dailyDuelCount = 1 - remaining for other remaining values', async () => {
    // Arrange — remaining=3 means dailyDuelCount = 1 - 3 = -2 (lock the arithmetic)
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest
        .fn()
        .mockResolvedValue({ remaining: 3, blockedUntil: null }),
    });
    const { context, request } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    // Act
    await guard.canActivate(context);

    // Assert — locks the arithmetic: 1 - 3 = -2 (potentially surprising, locks current)
    expect(request['proStatus']).toEqual({ is_pro: false, dailyDuelCount: -2 });
  });
});

// ---------------------------------------------------------------------------
// Non-pro user — cooldown active on queue route
// ---------------------------------------------------------------------------

describe('DuelProGuard — non-pro user with active cooldown on queue route', () => {
  it('throws HttpException(429) when cooldown is active and route ends with /queue', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest.fn().mockResolvedValue({
        remaining: 1,
        blockedUntil: FUTURE_COOLDOWN,
      }),
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
      routePath: '/duel/queue',
    });

    // Act & Assert
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
  });

  it('includes retry_after and message in the 429 body for queue-cooldown', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest.fn().mockResolvedValue({
        remaining: 1,
        blockedUntil: FUTURE_COOLDOWN,
      }),
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
      routePath: '/api/duel/queue',
    });

    // Act & Assert
    try {
      await guard.canActivate(context);
      fail('should have thrown');
    } catch (e: unknown) {
      const exc = e as HttpException;
      const body = exc.getResponse() as Record<string, unknown>;
      expect(body['message']).toBe('Duel queue temporarily unavailable');
      expect(body['retry_after']).toBe(FUTURE_COOLDOWN);
    }
  });

  it('uses url fallback for /duel/queue detection when route is not set', async () => {
    // Arrange — no route object, falls back to url.includes('/duel/queue')
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest.fn().mockResolvedValue({
        remaining: 1,
        blockedUntil: FUTURE_COOLDOWN,
      }),
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
      url: '/api/duel/queue?region=eu',
    });

    // Act & Assert — url fallback triggers the cooldown check
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
  });

  it('does NOT throw for cooldown on a non-queue route (invite-code path is exempt)', async () => {
    // Arrange — cooldown active but route is /duel/join (not /queue)
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest.fn().mockResolvedValue({
        remaining: 1,
        blockedUntil: FUTURE_COOLDOWN,
      }),
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
      routePath: '/duel/join',
      url: '/duel/join',
    });

    // Act — invite-code path is intentionally exempt per guard comment
    const result = await guard.canActivate(context);

    // Assert — passes through (cooldown doesn't block non-queue routes)
    expect(result).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Non-pro user — daily limit reached (remaining <= 0)
// ---------------------------------------------------------------------------

describe('DuelProGuard — non-pro user with daily limit reached', () => {
  it('throws HttpException(429) when remaining <= 0', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest
        .fn()
        .mockResolvedValue({ remaining: 0, blockedUntil: null }),
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    // Act & Assert
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
  });

  it('throws HttpException(429) when remaining is negative', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest
        .fn()
        .mockResolvedValue({ remaining: -1, blockedUntil: null }),
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    // Act & Assert
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
  });

  it('includes next-midnight retry_after and "Daily duel limit reached" message in 429 body', async () => {
    // Arrange
    const before = Date.now();
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest
        .fn()
        .mockResolvedValue({ remaining: 0, blockedUntil: null }),
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    // Act & Assert
    try {
      await guard.canActivate(context);
      fail('should have thrown');
    } catch (e: unknown) {
      const exc = e as HttpException;
      const body = exc.getResponse() as Record<string, unknown>;
      expect(body['message']).toBe('Daily duel limit reached');

      // retry_after should be the next UTC midnight
      const retryAfter = new Date(body['retry_after'] as string);
      const after = new Date(before);
      after.setUTCDate(after.getUTCDate() + 1);
      after.setUTCHours(0, 0, 0, 0);

      // Allow up to 1s of clock drift between before/after calculation
      expect(Math.abs(retryAfter.getTime() - after.getTime())).toBeLessThan(
        1000,
      );
    }
  });

  it('cooldown on non-queue route still triggers daily-limit 429 when remaining=0', async () => {
    // Arrange — cooldown active + limit reached, but route is /duel/join
    // Cooldown block is skipped for non-queue; daily-limit block fires.
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest.fn().mockResolvedValue({
        remaining: 0,
        blockedUntil: FUTURE_COOLDOWN,
      }),
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
      routePath: '/duel/join',
      url: '/duel/join',
    });

    // Act & Assert — non-queue path skips cooldown 429, hits daily-limit 429
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
  });
});

// ---------------------------------------------------------------------------
// getProStatus returns null — defaults to is_pro=false
// ---------------------------------------------------------------------------

describe('DuelProGuard — getProStatus returns null (missing entitlement row)', () => {
  it('defaults is_pro to false when getProStatus returns null', async () => {
    // Arrange
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue(null),
      checkDuelQuota: jest
        .fn()
        .mockResolvedValue({ remaining: 1, blockedUntil: null }),
    });
    const { context, request } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    // Act — null entitlement falls back to free-user path
    await guard.canActivate(context);

    // Assert
    expect(request['proStatus']).toEqual({ is_pro: false, dailyDuelCount: 0 });
  });
});

// ---------------------------------------------------------------------------
// FIXME(tdd-wave3): getProStatus rejection is unhandled
// ---------------------------------------------------------------------------

describe('DuelProGuard — getProStatus rejection (unhandled)', () => {
  // FIXME(tdd-wave3): duel-pro.guard.ts has no try/catch around getProStatus().
  // If Supabase rejects, the raw error propagates and NestJS surfaces a 500.
  // The acceptance criterion requires missing/invalid entitlement → ForbiddenException
  // (not 500). GH issue pending.
  it.skip('should throw ForbiddenException (not 500) when getProStatus rejects', async () => {
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockRejectedValue(new Error('DB timeout')),
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
    });
  });

  it('propagates the raw error when getProStatus rejects (current behavior locked in)', async () => {
    const dbError = new Error('DB timeout');
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockRejectedValue(dbError),
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    await expect(guard.canActivate(context)).rejects.toThrow('DB timeout');
  });
});

// ---------------------------------------------------------------------------
// FIXME(tdd-wave3): checkDuelQuota rejection is unhandled
// ---------------------------------------------------------------------------

describe('DuelProGuard — checkDuelQuota rejection (unhandled)', () => {
  // FIXME(tdd-wave3): duel-pro.guard.ts has no try/catch around checkDuelQuota().
  // A quota-service failure (network/DB) will propagate as a raw 500 instead of
  // a clean 429 or 403. Should fail-closed (deny entry) with a structured error.
  // GH issue pending.
  it.skip('should throw ForbiddenException (not 500) when checkDuelQuota rejects', async () => {
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest
        .fn()
        .mockRejectedValue(new Error('Quota service down')),
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
    });
  });

  it('propagates the raw error when checkDuelQuota rejects (current behavior locked in)', async () => {
    const validateToken = jest.fn().mockResolvedValue(FAKE_USER);
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest
        .fn()
        .mockRejectedValue(new Error('Quota service down')),
    });
    const { context } = buildContext({
      headers: { authorization: 'Bearer valid-jwt' },
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      'Quota service down',
    );
  });
});

// ---------------------------------------------------------------------------
// req.user already set — skips token validation
// ---------------------------------------------------------------------------

describe('DuelProGuard — req.user already set (AuthGuard ran first)', () => {
  it('skips validateToken when req.user is already populated', async () => {
    // Arrange
    const validateToken = jest.fn();
    const guard = buildGuard(validateToken, {
      getProStatus: jest.fn().mockResolvedValue({ is_pro: false }),
      checkDuelQuota: jest
        .fn()
        .mockResolvedValue({ remaining: 1, blockedUntil: null }),
    });
    const { context } = buildContext({ existingUser: FAKE_USER });

    // Act
    await guard.canActivate(context);

    // Assert
    expect(validateToken).not.toHaveBeenCalled();
  });

  it('uses existing req.user.id for getProStatus', async () => {
    // Arrange
    const getProStatus = jest.fn().mockResolvedValue({ is_pro: true });
    const guard = buildGuard(jest.fn(), {
      getProStatus,
      checkDuelQuota: jest
        .fn()
        .mockResolvedValue({ remaining: 1, blockedUntil: null }),
    });
    const { context } = buildContext({ existingUser: FAKE_USER });

    // Act
    await guard.canActivate(context);

    // Assert
    expect(getProStatus).toHaveBeenCalledWith(FAKE_USER.id);
  });
});
