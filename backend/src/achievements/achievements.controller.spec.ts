/**
 * AchievementsController characterization tests (Wave 3 Step 4).
 *
 * Method: lock CURRENT behavior — no source changes.
 * Anomalies → .skip + // FIXME(tdd-wave3).
 *
 * Endpoints:
 *   GET /api/achievements/:userId — NO AuthGuard (public by implementation)
 *
 * CRITICAL anomaly: GET /:userId is fully unguarded. Any caller can fetch
 * achievement data for any user by UUID. This leaks user activity/progress
 * data without authentication.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { AchievementsController } from './achievements.controller';
import { AchievementsService } from './achievements.service';
import { AuthGuard } from '../auth/auth.guard';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function buildMockService() {
  return {
    getForUserWithProgress: jest.fn().mockResolvedValue([]),
  };
}

async function buildController(
  overrides: Partial<ReturnType<typeof buildMockService>> = {},
) {
  const mockService = { ...buildMockService(), ...overrides };

  const module: TestingModule = await Test.createTestingModule({
    controllers: [AchievementsController],
    providers: [{ provide: AchievementsService, useValue: mockService }],
  }).compile();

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

  // FIXME(tdd-wave3): CRITICAL — GET /api/achievements/:userId has NO AuthGuard.
  // Any unauthenticated client can enumerate achievements for any user by UUID.
  // This leaks user progress data (games played, ELO tier reached, streaks, etc.)
  // without authentication. An AuthGuard should be added, or the endpoint
  // should only return data for the requesting user.
  it.skip('getForUser carries @UseGuards(AuthGuard) — MISSING, endpoint is fully public', () => {
    // FIXME(tdd-wave3): CRITICAL — unguarded read endpoint leaks user activity by UUID.
    const guards = guardsFor('getForUser');
    expect(guards).toContain(AuthGuard);
  });

  it('getForUser currently has NO AuthGuard (characterization — locks current behavior)', () => {
    const guards = guardsFor('getForUser');
    expect(guards).not.toContain(AuthGuard);
  });
});

// ---------------------------------------------------------------------------
// GET /api/achievements/:userId — delegation and envelope
// ---------------------------------------------------------------------------

describe('AchievementsController — getForUser', () => {
  it('delegates to achievementsService.getForUserWithProgress with userId param', async () => {
    const { controller, mockService } = await buildController();
    await controller.getForUser('user-abc');
    expect(mockService.getForUserWithProgress).toHaveBeenCalledWith('user-abc');
  });

  it('returns the achievements array from the service', async () => {
    const achievements = [
      { id: 'first_solo_win', earned_at: '2026-01-01', current: 1, target: 1 },
    ];
    const { controller } = await buildController({
      getForUserWithProgress: jest.fn().mockResolvedValue(achievements),
    });
    const result = await controller.getForUser('user-abc');
    expect(result).toBe(achievements);
  });

  it('returns empty array when user has no achievements', async () => {
    const { controller } = await buildController({
      getForUserWithProgress: jest.fn().mockResolvedValue([]),
    });
    const result = await controller.getForUser('user-abc');
    expect(result).toEqual([]);
  });

  it('propagates service errors', async () => {
    const { controller } = await buildController({
      getForUserWithProgress: jest
        .fn()
        .mockRejectedValue(new Error('supabase error')),
    });
    await expect(controller.getForUser('user-abc')).rejects.toThrow(
      'supabase error',
    );
  });

  it('passes arbitrary userId param through to service without modification', async () => {
    const { controller, mockService } = await buildController();
    const weirdId = 'user-with-special_chars-123';
    await controller.getForUser(weirdId);
    expect(mockService.getForUserWithProgress).toHaveBeenCalledWith(weirdId);
  });
});
