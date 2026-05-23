/**
 * BlitzController characterization tests — Wave 3 Step 2.
 *
 * Covers:
 *   - AuthGuard presence on 5 of 6 endpoints.
 *   - getLeaderboard is intentionally public (social-proof for lobby screen).
 *   - Service delegation: each route calls the correct service method.
 *
 * Public endpoints:
 *   - getLeaderboard (GET /leaderboard) — no AuthGuard, intentional
 */

import { Test, TestingModule } from '@nestjs/testing';
import { BlitzController } from './blitz.controller';
import { BlitzService } from './blitz.service';
import { SupabaseService } from '../supabase/supabase.service';
import { AuthGuard } from '../auth/auth.guard';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const STUB_SESSION = {
  session_id: 'sess-1',
  time_limit: 60,
  first_question: { question_id: 'q1', question_text: 'Who won?' },
};

const STUB_ANSWER_RESULT = {
  correct: true,
  correct_answer: 'Argentina',
  score: 1,
  total_answered: 1,
  time_up: false,
  next_question: null,
};

// ---------------------------------------------------------------------------
// Build helper
// ---------------------------------------------------------------------------

async function buildController(): Promise<{
  controller: BlitzController;
  service: jest.Mocked<BlitzService>;
}> {
  const mockService: Partial<jest.Mocked<BlitzService>> = {
    startSession: jest.fn().mockResolvedValue(STUB_SESSION),
    submitAnswer: jest.fn().mockResolvedValue(STUB_ANSWER_RESULT),
    endSession: jest
      .fn()
      .mockResolvedValue({ score: 5, total_answered: 10, newly_unlocked: [] }),
    getMyLeaderboardEntry: jest.fn().mockResolvedValue({ rank: 3, score: 5 }),
    getLeaderboard: jest.fn().mockResolvedValue([]),
    getMyBlitzStats: jest
      .fn()
      .mockResolvedValue({ bestScore: 5, totalGames: 2, rank: 3 }),
  };

  const mockSupabase = { client: {} };

  const module: TestingModule = await Test.createTestingModule({
    controllers: [BlitzController],
    providers: [
      { provide: BlitzService, useValue: mockService },
      { provide: SupabaseService, useValue: mockSupabase },
    ],
  })
    .overrideGuard(AuthGuard)
    .useValue({ canActivate: () => true })
    .compile();

  return {
    controller: module.get<BlitzController>(BlitzController),
    service: module.get<BlitzService>(
      BlitzService,
    ) as jest.Mocked<BlitzService>,
  };
}

// ---------------------------------------------------------------------------
// AuthGuard enforcement
// ---------------------------------------------------------------------------

describe('BlitzController — AuthGuard enforcement', () => {
  const GUARDS_METADATA = '__guards__';

  function guardsFor(methodName: keyof BlitzController): unknown[] {
    return (
      (Reflect.getMetadata(
        GUARDS_METADATA,
        BlitzController.prototype[methodName] as object,
      ) as unknown[]) ?? []
    );
  }

  const authGuardedRoutes: Array<keyof BlitzController> = [
    'startSession',
    'submitAnswer',
    'endSession',
    'getMyLeaderboardEntry',
    'getMyStats',
  ];

  it.each(authGuardedRoutes)(
    '%s endpoint carries @UseGuards(AuthGuard)',
    (method) => {
      const guards = guardsFor(method);
      expect(guards).toContain(AuthGuard);
    },
  );

  it('getLeaderboard is a public endpoint (no AuthGuard)', () => {
    // INTENTIONAL: leaderboard is shown on the lobby/home screen without login
    const guards = guardsFor('getLeaderboard');
    expect(guards).not.toContain(AuthGuard);
  });
});

// ---------------------------------------------------------------------------
// Service delegation
// ---------------------------------------------------------------------------

const FAKE_REQ = { user: { id: 'user-1' } };

describe('BlitzController — startSession', () => {
  it('delegates to service.startSession with userId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.startSession(FAKE_REQ as any);
    expect(service.startSession).toHaveBeenCalledWith('user-1');
    expect(result).toBe(STUB_SESSION);
  });
});

describe('BlitzController — submitAnswer', () => {
  it('delegates to service.submitAnswer with sessionId, userId and answer', async () => {
    const { controller, service } = await buildController();
    const result = await controller.submitAnswer(
      'sess-1',
      { answer: 'Argentina' },
      FAKE_REQ as any,
    );
    expect(service.submitAnswer).toHaveBeenCalledWith(
      'sess-1',
      'user-1',
      'Argentina',
    );
    expect(result).toBe(STUB_ANSWER_RESULT);
  });

  it('passes empty string when answer field is missing from body', async () => {
    const { controller, service } = await buildController();
    // The controller does: body.answer ?? ''
    await controller.submitAnswer('sess-1', {} as any, FAKE_REQ as any);
    expect(service.submitAnswer).toHaveBeenCalledWith('sess-1', 'user-1', '');
  });
});

describe('BlitzController — endSession', () => {
  it('delegates to service.endSession with sessionId and userId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.endSession('sess-1', FAKE_REQ as any);
    expect(service.endSession).toHaveBeenCalledWith('sess-1', 'user-1');
    expect(result).toEqual({
      score: 5,
      total_answered: 10,
      newly_unlocked: [],
    });
  });
});

describe('BlitzController — getMyLeaderboardEntry', () => {
  it('delegates to service.getMyLeaderboardEntry with userId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.getMyLeaderboardEntry(FAKE_REQ as any);
    expect(service.getMyLeaderboardEntry).toHaveBeenCalledWith('user-1');
    expect(result).toEqual({ rank: 3, score: 5 });
  });
});

describe('BlitzController — getLeaderboard', () => {
  it('delegates to service.getLeaderboard with no arguments', async () => {
    const { controller, service } = await buildController();
    const result = await controller.getLeaderboard();
    expect(service.getLeaderboard).toHaveBeenCalled();
    expect(result).toEqual([]);
  });
});

describe('BlitzController — getMyStats', () => {
  it('delegates to service.getMyBlitzStats with userId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.getMyStats(FAKE_REQ as any);
    expect(service.getMyBlitzStats).toHaveBeenCalledWith('user-1');
    expect(result).toEqual({ bestScore: 5, totalGames: 2, rank: 3 });
  });
});
