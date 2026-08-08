/**
 * DuelController characterization tests — Wave 3 Step 2.
 *
 * Covers:
 *   - AuthGuard presence on every endpoint (all 10 routes are guarded).
 *   - DuelProGuard presence on the 3 quota-restricted routes:
 *     createGame, joinQueue, joinByCode.
 *   - Service delegation: each route calls the correct service method.
 *
 * No public (unguarded) endpoints exist in this controller.
 *
 * DTO validation note: class-validator fires only when ValidationPipe is
 * registered globally. Direct method invocation cannot assert 400s — those
 * belong in a supertest/e2e harness.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { DuelController } from './duel.controller';
import { DuelService } from './duel.service';
import { SupabaseService } from '../supabase/supabase.service';
import { AuthGuard } from '../auth/auth.guard';
import { DuelProGuard } from '../auth/duel-pro.guard';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const STUB_VIEW = {
  id: 'duel-1',
  status: 'active' as const,
  players: [],
  questions: [],
};

// ---------------------------------------------------------------------------
// Build helper
// ---------------------------------------------------------------------------

async function buildController(): Promise<{
  controller: DuelController;
  service: jest.Mocked<DuelService>;
}> {
  const mockService: Partial<jest.Mocked<DuelService>> = {
    createGame: jest.fn().mockResolvedValue(STUB_VIEW),
    listMyGames: jest.fn().mockResolvedValue([]),
    joinQueue: jest.fn().mockResolvedValue(STUB_VIEW),
    joinByCode: jest.fn().mockResolvedValue(STUB_VIEW),
    getGame: jest.fn().mockResolvedValue(STUB_VIEW),
    markReady: jest.fn().mockResolvedValue(STUB_VIEW),
    acceptGame: jest.fn().mockResolvedValue(STUB_VIEW),
    submitAnswer: jest.fn().mockResolvedValue(STUB_VIEW),
    timeoutQuestion: jest.fn().mockResolvedValue(STUB_VIEW),
    abandonGame: jest.fn().mockResolvedValue({ ok: true }),
  };

  const mockSupabase = { client: {} };

  const module: TestingModule = await Test.createTestingModule({
    controllers: [DuelController],
    providers: [
      { provide: DuelService, useValue: mockService },
      { provide: SupabaseService, useValue: mockSupabase },
    ],
  })
    .overrideGuard(AuthGuard)
    .useValue({ canActivate: () => true })
    .overrideGuard(DuelProGuard)
    .useValue({ canActivate: () => true })
    .compile();

  return {
    controller: module.get<DuelController>(DuelController),
    service: module.get<DuelService>(DuelService) as jest.Mocked<DuelService>,
  };
}

// ---------------------------------------------------------------------------
// AuthGuard enforcement
// ---------------------------------------------------------------------------

describe('DuelController — AuthGuard enforcement', () => {
  const GUARDS_METADATA = '__guards__';

  function guardsFor(methodName: keyof DuelController): unknown[] {
    return (
      (Reflect.getMetadata(
        GUARDS_METADATA,
        DuelController.prototype[methodName] as object,
      ) as unknown[]) ?? []
    );
  }

  // All 10 endpoints must carry AuthGuard.
  const authGuardedRoutes: Array<keyof DuelController> = [
    'createGame',
    'listMyGames',
    'joinQueue',
    'joinByCode',
    'getGame',
    'markReady',
    'acceptGame',
    'submitAnswer',
    'timeoutQuestion',
    'abandonGame',
  ];

  it.each(authGuardedRoutes)(
    '%s endpoint carries @UseGuards(AuthGuard)',
    (method) => {
      const guards = guardsFor(method);
      expect(guards).toContain(AuthGuard);
    },
  );
});

// ---------------------------------------------------------------------------
// DuelProGuard enforcement — quota-restricted routes only
// ---------------------------------------------------------------------------

describe('DuelController — DuelProGuard enforcement', () => {
  const GUARDS_METADATA = '__guards__';

  function guardsFor(methodName: keyof DuelController): unknown[] {
    return (
      (Reflect.getMetadata(
        GUARDS_METADATA,
        DuelController.prototype[methodName] as object,
      ) as unknown[]) ?? []
    );
  }

  const proGuardedRoutes: Array<keyof DuelController> = [
    'createGame',
    'joinQueue',
    'joinByCode',
  ];

  it.each(proGuardedRoutes)(
    '%s endpoint carries @UseGuards(DuelProGuard)',
    (method) => {
      const guards = guardsFor(method);
      expect(guards).toContain(DuelProGuard);
    },
  );

  // Routes that must NOT carry DuelProGuard (regular auth-only routes)
  const nonProRoutes: Array<keyof DuelController> = [
    'getGame',
    'markReady',
    'acceptGame',
    'submitAnswer',
    'timeoutQuestion',
    'abandonGame',
  ];

  it.each(nonProRoutes)('%s endpoint does NOT carry DuelProGuard', (method) => {
    const guards = guardsFor(method);
    expect(guards).not.toContain(DuelProGuard);
  });
});

// ---------------------------------------------------------------------------
// Service delegation — verify controller routes to service correctly
// ---------------------------------------------------------------------------

const FAKE_REQ = { user: { id: 'user-host' } };

describe('DuelController — createGame', () => {
  it('delegates to service.createGame with userId and dto', async () => {
    const { controller, service } = await buildController();
    const dto = { gameType: 'standard' as const };
    const result = await controller.createGame(FAKE_REQ as any, dto as any);
    expect(service.createGame).toHaveBeenCalledWith('user-host', dto);
    expect(result).toBe(STUB_VIEW);
  });
});

describe('DuelController — listMyGames', () => {
  it('delegates to service.listMyGames with userId and optional gameType', async () => {
    const { controller, service } = await buildController();
    service.listMyGames.mockResolvedValue([]);
    const result = await controller.listMyGames(
      FAKE_REQ as any,
      'standard' as any,
    );
    expect(service.listMyGames).toHaveBeenCalledWith('user-host', 'standard');
    expect(result).toEqual([]);
  });

  it('delegates without gameType when omitted', async () => {
    const { controller, service } = await buildController();
    service.listMyGames.mockResolvedValue([]);
    await controller.listMyGames(FAKE_REQ as any, undefined);
    expect(service.listMyGames).toHaveBeenCalledWith('user-host', undefined);
  });
});

describe('DuelController — joinQueue', () => {
  it('delegates to service.joinQueue with userId and dto', async () => {
    const { controller, service } = await buildController();
    const dto = { gameType: 'standard' as const };
    const result = await controller.joinQueue(FAKE_REQ as any, dto as any);
    expect(service.joinQueue).toHaveBeenCalledWith('user-host', dto);
    expect(result).toBe(STUB_VIEW);
  });
});

describe('DuelController — joinByCode', () => {
  it('delegates to service.joinByCode with userId and dto', async () => {
    const { controller, service } = await buildController();
    const dto = { inviteCode: 'XYZ999' };
    const result = await controller.joinByCode(FAKE_REQ as any, dto as any);
    expect(service.joinByCode).toHaveBeenCalledWith('user-host', dto);
    expect(result).toBe(STUB_VIEW);
  });
});

describe('DuelController — getGame', () => {
  it('delegates to service.getGame with userId, gameId and omitDeck=false when the param is absent', async () => {
    const { controller, service } = await buildController();
    const result = await controller.getGame(FAKE_REQ as any, 'duel-1');
    expect(service.getGame).toHaveBeenCalledWith('user-host', 'duel-1', false);
    expect(result).toBe(STUB_VIEW);
  });

  it('passes omitDeck=true only for the exact opt-in value omit_deck=1', async () => {
    const { controller, service } = await buildController();
    await controller.getGame(FAKE_REQ as any, 'duel-1', '1');
    expect(service.getGame).toHaveBeenCalledWith('user-host', 'duel-1', true);
  });

  it('treats any other omit_deck value as the legacy full payload', async () => {
    const { controller, service } = await buildController();
    // Old clients never send the param; anything but '1' must not slim.
    await controller.getGame(FAKE_REQ as any, 'duel-1', '0');
    await controller.getGame(FAKE_REQ as any, 'duel-1', 'true');
    for (const call of service.getGame.mock.calls) {
      expect(call[2]).toBe(false);
    }
  });
});

describe('DuelController — markReady', () => {
  it('delegates to service.markReady with userId and gameId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.markReady(FAKE_REQ as any, 'duel-1');
    expect(service.markReady).toHaveBeenCalledWith('user-host', 'duel-1');
    expect(result).toBe(STUB_VIEW);
  });
});

describe('DuelController — acceptGame', () => {
  it('delegates to service.acceptGame with userId and gameId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.acceptGame(FAKE_REQ as any, 'duel-1');
    expect(service.acceptGame).toHaveBeenCalledWith('user-host', 'duel-1');
    expect(result).toBe(STUB_VIEW);
  });
});

describe('DuelController — submitAnswer', () => {
  it('delegates to service.submitAnswer with userId, gameId and dto', async () => {
    const { controller, service } = await buildController();
    const dto = { questionIndex: 0, answer: 'Argentina' };
    const result = await controller.submitAnswer(
      FAKE_REQ as any,
      'duel-1',
      dto as any,
    );
    expect(service.submitAnswer).toHaveBeenCalledWith(
      'user-host',
      'duel-1',
      dto,
    );
    expect(result).toBe(STUB_VIEW);
  });
});

describe('DuelController — timeoutQuestion', () => {
  it('delegates to service.timeoutQuestion with userId, gameId and questionIndex from dto', async () => {
    const { controller, service } = await buildController();
    const dto = { questionIndex: 2 };
    await controller.timeoutQuestion(FAKE_REQ as any, 'duel-1', dto as any);
    expect(service.timeoutQuestion).toHaveBeenCalledWith(
      'user-host',
      'duel-1',
      2,
    );
  });
});

describe('DuelController — abandonGame', () => {
  it('delegates to service.abandonGame with userId and gameId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.abandonGame(FAKE_REQ as any, 'duel-1');
    expect(service.abandonGame).toHaveBeenCalledWith('user-host', 'duel-1');
    expect(result).toEqual({ ok: true });
  });
});
