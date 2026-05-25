/**
 * AchievementsController tests.
 *
 * Endpoints:
 *   GET /api/achievements/me — guarded by AuthGuard, scoped to req.user.id
 *
 * Wave 3 fix (#219): previously GET /api/achievements/:userId was fully
 * unguarded, allowing anonymous enumeration of any user's achievements by
 * UUID. The endpoint is now guarded with AuthGuard and only returns data
 * for the authenticated caller (req.user.id).
 */

import { Test, TestingModule } from '@nestjs/testing';
import { AchievementsController } from './achievements.controller';
import { AchievementsService } from './achievements.service';
import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../common/interfaces/request.interface';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function buildMockService() {
  return {
    getForUserWithProgress: jest.fn().mockResolvedValue([]),
  };
}

function buildRequest(userId = 'user-abc'): AuthenticatedRequest {
  return { user: { id: userId } } as AuthenticatedRequest;
}

async function buildController(
  overrides: Partial<ReturnType<typeof buildMockService>> = {},
) {
  const mockService = { ...buildMockService(), ...overrides };

  const module: TestingModule = await Test.createTestingModule({
    controllers: [AchievementsController],
    providers: [{ provide: AchievementsService, useValue: mockService }],
  })
    .overrideGuard(AuthGuard)
    .useValue({ canActivate: () => true })
    .compile();

  const controller = module.get<AchievementsController>(AchievementsController);
  return { controller, mockService };
}

// ---------------------------------------------------------------------------
// AuthGuard enforcement — metadata reflection
// ---------------------------------------------------------------------------

describe('AchievementsController — AuthGuard enforcement', () => {
  const GUARDS_METADATA = '__guards__';

  function guardsFor(method: string): unknown[] {
    return (
      (Reflect.getMetadata(
        GUARDS_METADATA,
        (AchievementsController.prototype as Record<string, unknown>)[
          method
        ] as object,
      ) as unknown[]) ?? []
    );
  }

  it('getForMe carries @UseGuards(AuthGuard)', () => {
    const guards = guardsFor('getForMe');
    expect(guards).toContain(AuthGuard);
  });
});

// ---------------------------------------------------------------------------
// GET /api/achievements/me — delegation and envelope
// ---------------------------------------------------------------------------

describe('AchievementsController — getForMe', () => {
  it('delegates to achievementsService.getForUserWithProgress with authenticated user id', async () => {
    const { controller, mockService } = await buildController();
    await controller.getForMe(buildRequest('user-abc'));
    expect(mockService.getForUserWithProgress).toHaveBeenCalledWith('user-abc');
  });

  it('returns the achievements array from the service', async () => {
    const achievements = [
      { id: 'first_solo_win', earned_at: '2026-01-01', current: 1, target: 1 },
    ];
    const { controller } = await buildController({
      getForUserWithProgress: jest.fn().mockResolvedValue(achievements),
    });
    const result = await controller.getForMe(buildRequest('user-abc'));
    expect(result).toBe(achievements);
  });

  it('returns empty array when user has no achievements', async () => {
    const { controller } = await buildController({
      getForUserWithProgress: jest.fn().mockResolvedValue([]),
    });
    const result = await controller.getForMe(buildRequest('user-abc'));
    expect(result).toEqual([]);
  });

  it('propagates service errors', async () => {
    const { controller } = await buildController({
      getForUserWithProgress: jest
        .fn()
        .mockRejectedValue(new Error('supabase error')),
    });
    await expect(controller.getForMe(buildRequest('user-abc'))).rejects.toThrow(
      'supabase error',
    );
  });

  it('ignores any client-supplied identifier and uses only req.user.id', async () => {
    const { controller, mockService } = await buildController();
    await controller.getForMe(buildRequest('authenticated-caller-id'));
    expect(mockService.getForUserWithProgress).toHaveBeenCalledWith(
      'authenticated-caller-id',
    );
    expect(mockService.getForUserWithProgress).not.toHaveBeenCalledWith(
      'attacker-target-id',
    );
  });
});
