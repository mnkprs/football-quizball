/**
 * ProfileController characterization tests (Wave 3 Step 4).
 *
 * Method: lock CURRENT behavior — no source changes.
 * Anomalies → .skip + // FIXME(tdd-wave3).
 *
 * Endpoints covered:
 *   PATCH /api/profile/username  — @UseGuards(AuthGuard) ✓
 *   PATCH /api/profile/country   — @UseGuards(AuthGuard) ✓
 *   DELETE /api/profile/account  — @UseGuards(AuthGuard) ✓
 *   GET   /api/profile/export    — @UseGuards(AuthGuard) ✓
 *
 * Note: profile has NO list endpoints — pagination acceptance bullet is N/A.
 * Error messages tested for PII leak: current strings are static, no echo of
 * user-supplied values, so PII-leak tests pass.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { ProfileController } from './profile.controller';
import { SupabaseService } from '../supabase/supabase.service';
import { AuthGuard } from '../auth/auth.guard';
import { BadRequestException, ConflictException } from '@nestjs/common';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function buildMockSupabase() {
  return {
    updateUsername: jest.fn().mockResolvedValue(undefined),
    updateCountryCode: jest.fn().mockResolvedValue(undefined),
    updateProfileSetup: jest.fn().mockResolvedValue(undefined),
    deleteUser: jest.fn().mockResolvedValue(undefined),
    exportUserData: jest.fn().mockResolvedValue({ profile: {}, history: [] }),
  };
}

function buildReq(userId = 'user-uuid-1') {
  return { user: { id: userId } };
}

async function buildController(
  overrides: Partial<ReturnType<typeof buildMockSupabase>> = {},
) {
  const mockSupabase = { ...buildMockSupabase(), ...overrides };

  const module: TestingModule = await Test.createTestingModule({
    controllers: [ProfileController],
    providers: [{ provide: SupabaseService, useValue: mockSupabase }],
  })
    .overrideGuard(AuthGuard)
    .useValue({ canActivate: () => true })
    .compile();

  const controller = module.get<ProfileController>(ProfileController);
  return { controller, mockSupabase };
}

// ---------------------------------------------------------------------------
// AuthGuard enforcement — metadata reflection
// ---------------------------------------------------------------------------

describe('ProfileController — AuthGuard enforcement', () => {
  const GUARDS_METADATA = '__guards__';

  function guardsFor(method: string): unknown[] {
    return (
      (Reflect.getMetadata(
        GUARDS_METADATA,
        (ProfileController.prototype as unknown as Record<string, unknown>)[
          method
        ] as object,
      ) as unknown[]) ?? []
    );
  }

  const authGuardedRoutes = [
    'setUsername',
    'setCountry',
    'setOnboardingComplete',
    'deleteAccount',
    'exportData',
  ];

  it.each(authGuardedRoutes)('%s carries @UseGuards(AuthGuard)', (method) => {
    const guards = guardsFor(method);
    expect(guards).toContain(AuthGuard);
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/profile/username
// ---------------------------------------------------------------------------

describe('ProfileController — setUsername', () => {
  it('delegates to supabaseService.updateUsername with trimmed username', async () => {
    const { controller, mockSupabase } = await buildController();
    await controller.setUsername({ username: '  messi10  ' }, buildReq());
    expect(mockSupabase.updateUsername).toHaveBeenCalledWith(
      'user-uuid-1',
      'messi10',
    );
  });

  it('throws BadRequestException when username is missing', async () => {
    const { controller } = await buildController();
    await expect(
      controller.setUsername({ username: '' }, buildReq()),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws BadRequestException when username is too short (< 3 chars)', async () => {
    const { controller } = await buildController();
    await expect(
      controller.setUsername({ username: 'ab' }, buildReq()),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws BadRequestException when username is too long (> 20 chars)', async () => {
    const { controller } = await buildController();
    await expect(
      controller.setUsername({ username: 'a'.repeat(21) }, buildReq()),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws BadRequestException when username contains invalid characters', async () => {
    const { controller } = await buildController();
    await expect(
      controller.setUsername({ username: 'user name!' }, buildReq()),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws BadRequestException for moderated username (reserved prefix)', async () => {
    const { controller } = await buildController();
    await expect(
      controller.setUsername({ username: 'admin123' }, buildReq()),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws ConflictException when supabase returns a uniqueness error (code 23505)', async () => {
    const { controller } = await buildController({
      updateUsername: jest.fn().mockRejectedValue({ code: '23505' }),
    });
    await expect(
      controller.setUsername({ username: 'messi10' }, buildReq()),
    ).rejects.toThrow(ConflictException);
  });

  it('throws ConflictException when supabase error message contains "unique"', async () => {
    const { controller } = await buildController({
      updateUsername: jest
        .fn()
        .mockRejectedValue({ message: 'unique constraint violated' }),
    });
    await expect(
      controller.setUsername({ username: 'messi10' }, buildReq()),
    ).rejects.toThrow(ConflictException);
  });

  it('rethrows unknown supabase errors', async () => {
    const boom = new Error('DB explosion');
    const { controller } = await buildController({
      updateUsername: jest.fn().mockRejectedValue(boom),
    });
    await expect(
      controller.setUsername({ username: 'messi10' }, buildReq()),
    ).rejects.toThrow('DB explosion');
  });

  it('error message does not echo user-supplied username (no PII in error envelope)', async () => {
    const { controller } = await buildController();
    try {
      await controller.setUsername({ username: 'ab' }, buildReq());
    } catch (err: any) {
      const msg: string = err?.message ?? '';
      // Error message must not include the raw input value 'ab'
      expect(msg).not.toContain('ab');
      expect(typeof msg).toBe('string');
    }
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/profile/country
// ---------------------------------------------------------------------------

describe('ProfileController — setCountry', () => {
  it('delegates to supabaseService.updateCountryCode with valid 2-char code', async () => {
    const { controller, mockSupabase } = await buildController();
    await controller.setCountry({ country_code: 'GR' }, buildReq());
    expect(mockSupabase.updateCountryCode).toHaveBeenCalledWith(
      'user-uuid-1',
      'GR',
    );
  });

  it('empty string clears the country (guideline 5.1.1(v): country is optional)', async () => {
    const { controller, mockSupabase } = await buildController();
    await controller.setCountry({ country_code: '' }, buildReq());
    expect(mockSupabase.updateCountryCode).toHaveBeenCalledWith(
      'user-uuid-1',
      null,
    );
  });

  it('null clears the country', async () => {
    const { controller, mockSupabase } = await buildController();
    await controller.setCountry({ country_code: null }, buildReq());
    expect(mockSupabase.updateCountryCode).toHaveBeenCalledWith(
      'user-uuid-1',
      null,
    );
  });

  it('throws BadRequestException when country_code is lowercase', async () => {
    const { controller } = await buildController();
    await expect(
      controller.setCountry({ country_code: 'gr' }, buildReq()),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws BadRequestException when country_code is longer than 2 chars', async () => {
    const { controller } = await buildController();
    await expect(
      controller.setCountry({ country_code: 'GRE' }, buildReq()),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws BadRequestException when country_code contains digits', async () => {
    const { controller } = await buildController();
    await expect(
      controller.setCountry({ country_code: 'G1' }, buildReq()),
    ).rejects.toThrow(BadRequestException);
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/profile/account
// ---------------------------------------------------------------------------

describe('ProfileController — deleteAccount', () => {
  it('delegates to supabaseService.deleteUser with requesting user id', async () => {
    const { controller, mockSupabase } = await buildController();
    await controller.deleteAccount(buildReq('user-delete-me'));
    expect(mockSupabase.deleteUser).toHaveBeenCalledWith('user-delete-me');
  });

  it('propagates errors from supabaseService.deleteUser', async () => {
    const { controller } = await buildController({
      deleteUser: jest.fn().mockRejectedValue(new Error('deletion blocked')),
    });
    await expect(controller.deleteAccount(buildReq())).rejects.toThrow(
      'deletion blocked',
    );
  });
});

// ---------------------------------------------------------------------------
// GET /api/profile/export
// ---------------------------------------------------------------------------

describe('ProfileController — exportData', () => {
  it('returns the data envelope from supabaseService.exportUserData', async () => {
    const exportPayload = {
      profile: { id: 'user-uuid-1' },
      history: [{ id: 'm1' }],
    };
    const { controller } = await buildController({
      exportUserData: jest.fn().mockResolvedValue(exportPayload),
    });
    const result = await controller.exportData(buildReq('user-uuid-1'));
    expect(result).toBe(exportPayload);
  });

  it('delegates to supabaseService.exportUserData with the requesting user id', async () => {
    const { controller, mockSupabase } = await buildController();
    await controller.exportData(buildReq('user-uuid-export'));
    expect(mockSupabase.exportUserData).toHaveBeenCalledWith(
      'user-uuid-export',
    );
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/profile/onboarding-complete
// ---------------------------------------------------------------------------

describe('ProfileController — setOnboardingComplete', () => {
  it('happy path: valid username + country + bio → calls updateProfileSetup once, returns void', async () => {
    const { controller, mockSupabase } = await buildController();
    const result = await controller.setOnboardingComplete(
      { username: 'messi10', country_code: 'GR', bio: 'Football fan' },
      buildReq(),
    );
    expect(result).toBeUndefined();
    expect(mockSupabase.updateProfileSetup).toHaveBeenCalledTimes(1);
    expect(mockSupabase.updateProfileSetup).toHaveBeenCalledWith(
      'user-uuid-1',
      {
        username: 'messi10',
        country_code: 'GR',
        bio: 'Football fan',
        leaderboard_consent: false,
      },
    );
  });

  it('throws ConflictException (409) when supabase returns code 23505 (dup username)', async () => {
    const { controller } = await buildController({
      updateProfileSetup: jest.fn().mockRejectedValue({ code: '23505' }),
    });
    await expect(
      controller.setOnboardingComplete(
        { username: 'messi10', country_code: 'GR', bio: null },
        buildReq(),
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('throws BadRequestException (400) for invalid username (too short)', async () => {
    const { controller } = await buildController();
    await expect(
      controller.setOnboardingComplete(
        { username: 'ab', country_code: 'GR', bio: null },
        buildReq(),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws BadRequestException (400) for invalid country_code ("usa" — not 2 uppercase chars)', async () => {
    const { controller } = await buildController();
    await expect(
      controller.setOnboardingComplete(
        { username: 'messi10', country_code: 'usa', bio: null },
        buildReq(),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws BadRequestException (400) when bio exceeds 160 characters', async () => {
    const { controller } = await buildController();
    const longBio = 'a'.repeat(161);
    await expect(
      controller.setOnboardingComplete(
        { username: 'messi10', country_code: 'GR', bio: longBio },
        buildReq(),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('bio 160-char error message mentions bio length', async () => {
    const { controller } = await buildController();
    const longBio = 'a'.repeat(161);
    try {
      await controller.setOnboardingComplete(
        { username: 'messi10', country_code: 'GR', bio: longBio },
        buildReq(),
      );
    } catch (err: any) {
      expect(err).toBeInstanceOf(BadRequestException);
      const msg: string = err?.message ?? '';
      expect(msg.toLowerCase()).toMatch(/bio|160/);
    }
  });

  it('null bio → 204 success and service called with bio: null', async () => {
    const { controller, mockSupabase } = await buildController();
    await controller.setOnboardingComplete(
      { username: 'messi10', country_code: 'GR', bio: null },
      buildReq(),
    );
    expect(mockSupabase.updateProfileSetup).toHaveBeenCalledWith(
      'user-uuid-1',
      {
        username: 'messi10',
        country_code: 'GR',
        bio: null,
        leaderboard_consent: false,
      },
    );
  });

  it('empty string bio → 204 success and service called with bio: null', async () => {
    const { controller, mockSupabase } = await buildController();
    await controller.setOnboardingComplete(
      { username: 'messi10', country_code: 'GR', bio: '' },
      buildReq(),
    );
    expect(mockSupabase.updateProfileSetup).toHaveBeenCalledWith(
      'user-uuid-1',
      {
        username: 'messi10',
        country_code: 'GR',
        bio: null,
        leaderboard_consent: false,
      },
    );
  });
});

// ---------------------------------------------------------------------------
// Concurrent username claim — race condition
// ---------------------------------------------------------------------------

describe('ProfileController — setUsername (concurrent claim race)', () => {
  it('exactly one of two concurrent claims for the same username wins; the loser throws ConflictException', async () => {
    // Simulate DB uniqueness enforcement: the first call succeeds, the
    // second (concurrent loser) gets a 23505 violation.
    let callCount = 0;
    const updateUsername = jest.fn().mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) return Promise.resolve(undefined);
      return Promise.reject({ code: '23505' });
    });

    const { controller } = await buildController({ updateUsername });

    const results = await Promise.allSettled([
      controller.setUsername({ username: 'alice' }, buildReq('user-A')),
      controller.setUsername({ username: 'alice' }, buildReq('user-B')),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const loser = rejected[0] as PromiseRejectedResult;
    expect(loser.reason).toBeInstanceOf(ConflictException);
    // The loser must receive a domain error (ConflictException),
    // not the raw postgres code object.
    expect((loser.reason as ConflictException).message).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Country-update authorization — authenticated user id is always used
// ---------------------------------------------------------------------------

describe('ProfileController — setCountry (authorization)', () => {
  it('ignores any user_id field in the body and always updates the authenticated user', async () => {
    // If a caller tried to smuggle a target user_id through the body,
    // the controller must still call updateCountryCode with req.user.id only.
    const { controller, mockSupabase } = await buildController();

    // Cast to any to simulate a client sending an extra body field.
    await controller.setCountry(
      { country_code: 'DE', user_id: 'user-B-attacker' } as any,
      buildReq('user-A'),
    );

    expect(mockSupabase.updateCountryCode).toHaveBeenCalledTimes(1);
    expect(mockSupabase.updateCountryCode).toHaveBeenCalledWith('user-A', 'DE');
    expect(mockSupabase.updateCountryCode).not.toHaveBeenCalledWith(
      'user-B-attacker',
      expect.anything(),
    );
  });
});
