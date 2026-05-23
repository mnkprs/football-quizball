/**
 * OnlineGameController characterization tests — Wave 3 Step 2.
 *
 * Covers:
 *   - AuthGuard presence on every per-user endpoint (metadata reflection,
 *     mirrors the #212 pattern from game.controller.spec.ts).
 *   - Service delegation: each route calls the correct service method.
 *
 * Public endpoints (previewInvite, getOnlineCount) are asserted to have
 * NO AuthGuard — that's intentional per the controller comments.
 *
 * DTO validation note: class-validator fires only when ValidationPipe is
 * registered globally. Direct method invocation cannot assert 400s — those
 * belong in a supertest/e2e harness.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { OnlineGameController } from './online-game.controller';
import { OnlineGameService } from './online-game.service';
import { AuthGuard } from '../auth/auth.guard';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const STUB_VIEW = {
  id: 'game-1',
  inviteCode: 'ABC123',
  status: 'active' as const,
  myRole: 'host' as const,
  myPlayerIndex: 0 as const,
  players: [
    { name: 'Host', score: 0, lifelineUsed: false, doubleUsed: false },
    { name: 'Guest', score: 0, lifelineUsed: false, doubleUsed: false },
  ],
  currentPlayerIndex: 0 as const,
  board: [],
  categories: [],
  hostReady: true,
  guestReady: true,
  turnState: null,
  lastResult: null,
};

// ---------------------------------------------------------------------------
// Build helper
// ---------------------------------------------------------------------------

async function buildController(): Promise<{
  controller: OnlineGameController;
  service: jest.Mocked<OnlineGameService>;
}> {
  const mockService: Partial<jest.Mocked<OnlineGameService>> = {
    createGame: jest.fn().mockResolvedValue(STUB_VIEW),
    listMyGames: jest.fn().mockResolvedValue([]),
    getGameCount: jest
      .fn()
      .mockResolvedValue({ count: 0, isPro: false, max: 2 }),
    joinQueue: jest.fn().mockResolvedValue(STUB_VIEW),
    previewInvite: jest
      .fn()
      .mockResolvedValue({ hostUsername: 'Host', status: 'waiting' }),
    getOnlineCount: jest.fn().mockResolvedValue({ count: 42 }),
    joinByCode: jest.fn().mockResolvedValue(STUB_VIEW),
    getGame: jest.fn().mockResolvedValue(STUB_VIEW),
    markReady: jest.fn().mockResolvedValue(STUB_VIEW),
    selectQuestion: jest.fn().mockResolvedValue(STUB_VIEW),
    continueToBoard: jest.fn().mockResolvedValue(STUB_VIEW),
    getQuestion: jest
      .fn()
      .mockResolvedValue({ id: 'q1', question_text: 'Q?' } as any),
    submitAnswer: jest.fn().mockResolvedValue(STUB_VIEW),
    useLifeline: jest
      .fn()
      .mockResolvedValue({ options: ['A', 'B'], points_if_correct: 1 }),
    submitTop5Guess: jest.fn().mockResolvedValue(STUB_VIEW),
    stopTop5Early: jest.fn().mockResolvedValue(STUB_VIEW),
    abandonGame: jest.fn().mockResolvedValue({ ok: true }),
  };

  const module: TestingModule = await Test.createTestingModule({
    controllers: [OnlineGameController],
    providers: [{ provide: OnlineGameService, useValue: mockService }],
  })
    .overrideGuard(AuthGuard)
    .useValue({ canActivate: () => true })
    .compile();

  return {
    controller: module.get<OnlineGameController>(OnlineGameController),
    service: module.get<OnlineGameService>(
      OnlineGameService,
    ) as jest.Mocked<OnlineGameService>,
  };
}

// ---------------------------------------------------------------------------
// AuthGuard enforcement (mirrors #212 pattern)
// ---------------------------------------------------------------------------

describe('OnlineGameController — AuthGuard enforcement', () => {
  const GUARDS_METADATA = '__guards__';

  function guardsFor(methodName: keyof OnlineGameController): unknown[] {
    return (
      (Reflect.getMetadata(
        GUARDS_METADATA,
        OnlineGameController.prototype[methodName] as object,
      ) as unknown[]) ?? []
    );
  }

  // All per-user mutating/reading endpoints must carry AuthGuard.
  const authGuardedRoutes: Array<keyof OnlineGameController> = [
    'createGame',
    'listMyGames',
    'getGameCount',
    'joinQueue',
    'joinByCode',
    'getGame',
    'markReady',
    'selectQuestion',
    'continueToBoard',
    'getQuestion',
    'submitAnswer',
    'useLifeline',
    'submitTop5Guess',
    'stopTop5Early',
    'abandonGame',
  ];

  it.each(authGuardedRoutes)(
    '%s endpoint carries @UseGuards(AuthGuard)',
    (method) => {
      const guards = guardsFor(method);
      expect(guards).toContain(AuthGuard);
    },
  );

  it('previewInvite is a public endpoint (no AuthGuard)', () => {
    // INTENTIONAL: public preview of invite link, see controller comment
    const guards = guardsFor('previewInvite');
    expect(guards).not.toContain(AuthGuard);
  });

  it('getOnlineCount is a public endpoint (no AuthGuard)', () => {
    // INTENTIONAL: social-proof count for home screen, see controller comment
    const guards = guardsFor('getOnlineCount');
    expect(guards).not.toContain(AuthGuard);
  });
});

// ---------------------------------------------------------------------------
// Service delegation — verify controller routes to service correctly
// ---------------------------------------------------------------------------

const FAKE_REQ = { user: { id: 'user-host' } };

describe('OnlineGameController — createGame', () => {
  it('delegates to service.createGame and returns the result', async () => {
    const { controller, service } = await buildController();
    const result = await controller.createGame(FAKE_REQ, {});
    expect(service.createGame).toHaveBeenCalledWith('user-host', {});
    expect(result).toBe(STUB_VIEW);
  });
});

describe('OnlineGameController — listMyGames', () => {
  it('delegates to service.listMyGames', async () => {
    const { controller, service } = await buildController();
    service.listMyGames.mockResolvedValue([]);
    const result = await controller.listMyGames(FAKE_REQ);
    expect(service.listMyGames).toHaveBeenCalledWith('user-host');
    expect(result).toEqual([]);
  });
});

describe('OnlineGameController — getGameCount', () => {
  it('delegates to service.getGameCount', async () => {
    const { controller, service } = await buildController();
    const result = await controller.getGameCount(FAKE_REQ);
    expect(service.getGameCount).toHaveBeenCalledWith('user-host');
    expect(result).toEqual({ count: 0, isPro: false, max: 2 });
  });
});

describe('OnlineGameController — joinQueue', () => {
  it('delegates to service.joinQueue', async () => {
    const { controller, service } = await buildController();
    const result = await controller.joinQueue(FAKE_REQ);
    expect(service.joinQueue).toHaveBeenCalledWith('user-host');
    expect(result).toBe(STUB_VIEW);
  });
});

describe('OnlineGameController — previewInvite', () => {
  it('delegates to service.previewInvite with the invite code', async () => {
    const { controller, service } = await buildController();
    const result = await controller.previewInvite('ABC123');
    expect(service.previewInvite).toHaveBeenCalledWith('ABC123');
    expect(result).toEqual({ hostUsername: 'Host', status: 'waiting' });
  });
});

describe('OnlineGameController — getOnlineCount', () => {
  it('delegates to service.getOnlineCount', async () => {
    const { controller, service } = await buildController();
    const result = await controller.getOnlineCount();
    expect(service.getOnlineCount).toHaveBeenCalled();
    expect(result).toEqual({ count: 42 });
  });
});

describe('OnlineGameController — joinByCode', () => {
  it('delegates to service.joinByCode with userId and DTO', async () => {
    const { controller, service } = await buildController();
    const dto = { inviteCode: 'XYZ999' };
    const result = await controller.joinByCode(FAKE_REQ, dto);
    expect(service.joinByCode).toHaveBeenCalledWith('user-host', dto);
    expect(result).toBe(STUB_VIEW);
  });
});

describe('OnlineGameController — getGame', () => {
  it('delegates to service.getGame with userId and gameId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.getGame(FAKE_REQ, 'game-1');
    expect(service.getGame).toHaveBeenCalledWith('user-host', 'game-1');
    expect(result).toBe(STUB_VIEW);
  });
});

describe('OnlineGameController — markReady', () => {
  it('delegates to service.markReady', async () => {
    const { controller, service } = await buildController();
    const result = await controller.markReady(FAKE_REQ, 'game-1');
    expect(service.markReady).toHaveBeenCalledWith('user-host', 'game-1');
    expect(result).toBe(STUB_VIEW);
  });
});

describe('OnlineGameController — selectQuestion', () => {
  it('delegates to service.selectQuestion with dto', async () => {
    const { controller, service } = await buildController();
    const dto = { questionId: 'q-1' };
    const result = await controller.selectQuestion(FAKE_REQ, 'game-1', dto);
    expect(service.selectQuestion).toHaveBeenCalledWith(
      'user-host',
      'game-1',
      dto,
    );
    expect(result).toBe(STUB_VIEW);
  });
});

describe('OnlineGameController — continueToBoard', () => {
  it('delegates to service.continueToBoard', async () => {
    const { controller, service } = await buildController();
    const result = await controller.continueToBoard(FAKE_REQ, 'game-1');
    expect(service.continueToBoard).toHaveBeenCalledWith('user-host', 'game-1');
    expect(result).toBe(STUB_VIEW);
  });
});

describe('OnlineGameController — getQuestion', () => {
  it('delegates to service.getQuestion with gameId and questionId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.getQuestion(FAKE_REQ, 'game-1', 'q-1');
    expect(service.getQuestion).toHaveBeenCalledWith(
      'user-host',
      'game-1',
      'q-1',
    );
    expect(result).toBeDefined();
  });
});

describe('OnlineGameController — submitAnswer', () => {
  it('delegates to service.submitAnswer with dto', async () => {
    const { controller, service } = await buildController();
    const dto = { questionId: 'q-1', answer: 'Argentina' };
    const result = await controller.submitAnswer(FAKE_REQ, 'game-1', dto);
    expect(service.submitAnswer).toHaveBeenCalledWith(
      'user-host',
      'game-1',
      dto,
    );
    expect(result).toBe(STUB_VIEW);
  });
});

describe('OnlineGameController — useLifeline (fifty-fifty)', () => {
  it('delegates to service.useLifeline', async () => {
    const { controller, service } = await buildController();
    const dto = { questionId: 'q-1' };
    const result = await controller.useLifeline(FAKE_REQ, 'game-1', dto);
    expect(service.useLifeline).toHaveBeenCalledWith(
      'user-host',
      'game-1',
      dto,
    );
    expect(result).toEqual({ options: ['A', 'B'], points_if_correct: 1 });
  });
});

describe('OnlineGameController — submitTop5Guess', () => {
  it('delegates to service.submitTop5Guess with dto', async () => {
    const { controller, service } = await buildController();
    const dto = { questionId: 'q-1', answer: 'Messi' };
    const result = await controller.submitTop5Guess(FAKE_REQ, 'game-1', dto);
    expect(service.submitTop5Guess).toHaveBeenCalledWith(
      'user-host',
      'game-1',
      dto,
    );
    expect(result).toBe(STUB_VIEW);
  });
});

describe('OnlineGameController — stopTop5Early', () => {
  it('delegates to service.stopTop5Early with questionId extracted from dto', async () => {
    const { controller, service } = await buildController();
    const dto = { questionId: 'q-1' };
    const result = await controller.stopTop5Early(FAKE_REQ, 'game-1', dto);
    expect(service.stopTop5Early).toHaveBeenCalledWith(
      'user-host',
      'game-1',
      'q-1',
    );
    expect(result).toBe(STUB_VIEW);
  });
});

describe('OnlineGameController — abandonGame', () => {
  it('delegates to service.abandonGame', async () => {
    const { controller, service } = await buildController();
    const result = await controller.abandonGame(FAKE_REQ, 'game-1');
    expect(service.abandonGame).toHaveBeenCalledWith('user-host', 'game-1');
    expect(result).toEqual({ ok: true });
  });
});
