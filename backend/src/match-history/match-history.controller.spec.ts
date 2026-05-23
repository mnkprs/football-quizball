/**
 * MatchHistoryController characterization tests (Wave 3 Step 4).
 *
 * Method: lock CURRENT behavior — no source changes.
 * Anomalies → .skip + // FIXME(tdd-wave3).
 *
 * Endpoints:
 *   POST /api/match-history            — @UseGuards(AuthGuard) ✓
 *   GET  /api/match-history/:matchId/details — @UseGuards(AuthGuard) ✓
 *   GET  /api/match-history/:userId    — @UseGuards(AuthGuard) ✓
 *
 * Note: match-history.service.spec.ts already covers service-level pro-gating.
 * This file locks the CONTROLLER shape: guard presence, delegation, envelope.
 *
 * Pagination note: there is NO ?limit query param on the GET /:userId endpoint.
 * The limit is determined by the service (pro-gating). The controller itself
 * performs no limit enforcement — documented and skipped.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { MatchHistoryController } from './match-history.controller';
import { MatchHistoryService } from './match-history.service';
import { AuthGuard } from '../auth/auth.guard';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function buildMockService() {
  return {
    saveMatch: jest.fn().mockResolvedValue(undefined),
    getMatchDetail: jest
      .fn()
      .mockResolvedValue({ id: 'm1', questionsAvailable: false }),
    getHistory: jest.fn().mockResolvedValue([]),
  };
}

function buildReq(userId = 'user-uuid-1') {
  return { user: { id: userId } };
}

async function buildController(
  overrides: Partial<ReturnType<typeof buildMockService>> = {},
) {
  const mockService = { ...buildMockService(), ...overrides };

  const module: TestingModule = await Test.createTestingModule({
    controllers: [MatchHistoryController],
    providers: [{ provide: MatchHistoryService, useValue: mockService }],
  })
    .overrideGuard(AuthGuard)
    .useValue({ canActivate: () => true })
    .compile();

  const controller = module.get<MatchHistoryController>(MatchHistoryController);
  return { controller, mockService };
}

// ---------------------------------------------------------------------------
// AuthGuard enforcement — metadata reflection
// ---------------------------------------------------------------------------

describe('MatchHistoryController — AuthGuard enforcement', () => {
  const GUARDS_METADATA = '__guards__';

  function guardsFor(method: string): unknown[] {
    return (
      (Reflect.getMetadata(
        GUARDS_METADATA,
        (MatchHistoryController.prototype as Record<string, unknown>)[
          method
        ] as object,
      ) as unknown[]) ?? []
    );
  }

  const authGuardedRoutes = ['saveMatch', 'getMatchDetail', 'getHistory'];

  it.each(authGuardedRoutes)('%s carries @UseGuards(AuthGuard)', (method) => {
    const guards = guardsFor(method);
    expect(guards).toContain(AuthGuard);
  });
});

// ---------------------------------------------------------------------------
// POST /api/match-history — saveMatch
// ---------------------------------------------------------------------------

describe('MatchHistoryController — saveMatch', () => {
  const validBody = {
    player1_id: 'u1',
    player2_id: 'u2',
    player1_username: 'messi',
    player2_username: 'ronaldo',
    winner_id: 'u1',
    player1_score: 5,
    player2_score: 3,
    match_mode: 'duel' as const,
  };

  it('delegates to matchHistoryService.saveMatch with requesting userId and body', async () => {
    const { controller, mockService } = await buildController();
    await controller.saveMatch(buildReq('u1'), validBody);
    expect(mockService.saveMatch).toHaveBeenCalledWith('u1', validBody);
  });

  it('returns { ok: true } on success', async () => {
    const { controller } = await buildController();
    const result = await controller.saveMatch(buildReq(), validBody);
    expect(result).toEqual({ ok: true });
  });

  it('propagates service errors', async () => {
    const { controller } = await buildController({
      saveMatch: jest.fn().mockRejectedValue(new Error('save failed')),
    });
    await expect(controller.saveMatch(buildReq(), validBody)).rejects.toThrow(
      'save failed',
    );
  });
});

// ---------------------------------------------------------------------------
// GET /api/match-history/:matchId/details
// ---------------------------------------------------------------------------

describe('MatchHistoryController — getMatchDetail', () => {
  it('delegates to matchHistoryService.getMatchDetail with matchId and requesting userId', async () => {
    const { controller, mockService } = await buildController();
    await controller.getMatchDetail(buildReq('u1'), 'match-abc');
    expect(mockService.getMatchDetail).toHaveBeenCalledWith('match-abc', 'u1');
  });

  it('returns the detail object from the service', async () => {
    const detail = {
      id: 'match-abc',
      questionsAvailable: true,
      questionsLocked: false,
    };
    const { controller } = await buildController({
      getMatchDetail: jest.fn().mockResolvedValue(detail),
    });
    const result = await controller.getMatchDetail(buildReq(), 'match-abc');
    expect(result).toBe(detail);
  });

  it('propagates service errors', async () => {
    const { controller } = await buildController({
      getMatchDetail: jest.fn().mockRejectedValue(new Error('not found')),
    });
    await expect(
      controller.getMatchDetail(buildReq(), 'match-xyz'),
    ).rejects.toThrow('not found');
  });
});

// ---------------------------------------------------------------------------
// GET /api/match-history/:userId
// ---------------------------------------------------------------------------

describe('MatchHistoryController — getHistory', () => {
  it('delegates to matchHistoryService.getHistory with targetUserId and requestingUserId', async () => {
    const { controller, mockService } = await buildController();
    await controller.getHistory(buildReq('u1'), 'u2');
    expect(mockService.getHistory).toHaveBeenCalledWith('u2', 'u1');
  });

  it('returns history array from service', async () => {
    const history = [{ id: 'm1', match_mode: 'duel' }];
    const { controller } = await buildController({
      getHistory: jest.fn().mockResolvedValue(history),
    });
    const result = await controller.getHistory(buildReq('u1'), 'u1');
    expect(result).toBe(history);
  });

  it('uses requesting user id (not target user id) when viewing own history', async () => {
    // Both userId param and req.user.id are 'u1' for own-history view
    const { controller, mockService } = await buildController();
    await controller.getHistory(buildReq('u1'), 'u1');
    expect(mockService.getHistory).toHaveBeenCalledWith('u1', 'u1');
  });

  // FIXME(tdd-wave3): GET /:userId does not accept a ?limit query parameter.
  // The effective history depth cap is determined by the service (pro-gating:
  // 10 for free, 100 for pro). The controller performs no independent limit
  // enforcement. If a client passes ?limit=10000, the param is silently ignored.
  it.skip('caps ?limit=10000 to a maximum value (not implemented — limit is service-gated)', () => {
    // FIXME(tdd-wave3): controller has no limit query param. Skipped.
  });
});
