/**
 * BattleRoyaleController characterization tests — Wave 3 Step 2.
 *
 * Covers:
 *   - AuthGuard presence on every endpoint (all 10 routes are guarded).
 *   - Service delegation: each route calls the correct service method.
 *
 * NOTE: This controller uses reversed decorator order (@Post() @UseGuards(AuthGuard))
 * rather than the standard @UseGuards @Post() ordering. NestJS applies both
 * decorators to the same prototype method regardless of order, so
 * Reflect.getMetadata('__guards__', ...) still detects the guard correctly.
 *
 * No public (unguarded) endpoints exist in this controller.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { BattleRoyaleController } from './battle-royale.controller';
import { BattleRoyaleService } from './battle-royale.service';
import { SupabaseService } from '../supabase/supabase.service';
import { AuthGuard } from '../auth/auth.guard';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const STUB_ROOM = {
  id: 'room-1',
  inviteCode: 'ABC123',
  status: 'waiting' as const,
  players: [],
  questions: [],
};

// ---------------------------------------------------------------------------
// Build helper
// ---------------------------------------------------------------------------

async function buildController(): Promise<{
  controller: BattleRoyaleController;
  service: jest.Mocked<BattleRoyaleService>;
}> {
  const mockService: Partial<jest.Mocked<BattleRoyaleService>> = {
    createRoom: jest
      .fn()
      .mockResolvedValue({ roomId: 'room-1', inviteCode: 'ABC123' }),
    joinByCode: jest.fn().mockResolvedValue(STUB_ROOM),
    joinQueue: jest.fn().mockResolvedValue(STUB_ROOM),
    getPublicRooms: jest.fn().mockResolvedValue([]),
    createTeamLogoRoom: jest
      .fn()
      .mockResolvedValue({ roomId: 'room-2', inviteCode: 'XYZ999' }),
    getRoom: jest.fn().mockResolvedValue(STUB_ROOM),
    startRoom: jest.fn().mockResolvedValue(undefined),
    submitAnswer: jest.fn().mockResolvedValue({ correct: true, score: 100 }),
    getLeaderboard: jest.fn().mockResolvedValue([]),
    leaveRoom: jest.fn().mockResolvedValue(undefined),
  };

  const mockSupabase = { client: {} };

  const module: TestingModule = await Test.createTestingModule({
    controllers: [BattleRoyaleController],
    providers: [
      { provide: BattleRoyaleService, useValue: mockService },
      { provide: SupabaseService, useValue: mockSupabase },
    ],
  })
    .overrideGuard(AuthGuard)
    .useValue({ canActivate: () => true })
    .compile();

  return {
    controller: module.get<BattleRoyaleController>(BattleRoyaleController),
    service: module.get<BattleRoyaleService>(
      BattleRoyaleService,
    ) as jest.Mocked<BattleRoyaleService>,
  };
}

// ---------------------------------------------------------------------------
// AuthGuard enforcement
// ---------------------------------------------------------------------------

describe('BattleRoyaleController — AuthGuard enforcement', () => {
  const GUARDS_METADATA = '__guards__';

  function guardsFor(methodName: keyof BattleRoyaleController): unknown[] {
    return (
      (Reflect.getMetadata(
        GUARDS_METADATA,
        BattleRoyaleController.prototype[methodName] as object,
      ) as unknown[]) ?? []
    );
  }

  // All 10 endpoints must carry AuthGuard.
  const authGuardedRoutes: Array<keyof BattleRoyaleController> = [
    'createRoom',
    'joinByCode',
    'joinQueue',
    'getPublicRooms',
    'createTeamLogoRoom',
    'getRoom',
    'startRoom',
    'submitAnswer',
    'getLeaderboard',
    'leaveRoom',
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
// Service delegation
// ---------------------------------------------------------------------------

const FAKE_REQ = { user: { id: 'user-1', email: 'user@example.com' } };

describe('BattleRoyaleController — createRoom', () => {
  it('delegates to service.createRoom with userId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.createRoom(FAKE_REQ as any, {} as any);
    expect(service.createRoom).toHaveBeenCalledWith('user-1');
    expect(result).toEqual({ roomId: 'room-1', inviteCode: 'ABC123' });
  });
});

describe('BattleRoyaleController — joinByCode', () => {
  it('delegates to service.joinByCode with userId, undefined, and inviteCode', async () => {
    const { controller, service } = await buildController();
    const dto = { inviteCode: 'ABC123' };
    await controller.joinByCode(FAKE_REQ as any, dto as any);
    expect(service.joinByCode).toHaveBeenCalledWith(
      'user-1',
      undefined,
      'ABC123',
    );
  });
});

describe('BattleRoyaleController — joinQueue', () => {
  it('delegates to service.joinQueue with userId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.joinQueue(FAKE_REQ as any);
    expect(service.joinQueue).toHaveBeenCalledWith('user-1');
    expect(result).toBe(STUB_ROOM);
  });
});

describe('BattleRoyaleController — getPublicRooms', () => {
  it('delegates to service.getPublicRooms (no userId forwarded)', async () => {
    const { controller, service } = await buildController();
    const result = await controller.getPublicRooms(FAKE_REQ as any);
    expect(service.getPublicRooms).toHaveBeenCalled();
    expect(result).toEqual([]);
  });
});

describe('BattleRoyaleController — createTeamLogoRoom', () => {
  it('delegates to service.createTeamLogoRoom with userId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.createTeamLogoRoom(FAKE_REQ as any);
    expect(service.createTeamLogoRoom).toHaveBeenCalledWith('user-1');
    expect(result).toEqual({ roomId: 'room-2', inviteCode: 'XYZ999' });
  });
});

describe('BattleRoyaleController — getRoom', () => {
  it('delegates to service.getRoom with roomId and userId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.getRoom('room-1', FAKE_REQ as any);
    expect(service.getRoom).toHaveBeenCalledWith('room-1', 'user-1');
    expect(result).toBe(STUB_ROOM);
  });
});

describe('BattleRoyaleController — startRoom', () => {
  it('delegates to service.startRoom with roomId and userId and returns { ok: true }', async () => {
    const { controller, service } = await buildController();
    const result = await controller.startRoom('room-1', FAKE_REQ as any);
    expect(service.startRoom).toHaveBeenCalledWith('room-1', 'user-1');
    expect(result).toEqual({ ok: true });
  });
});

describe('BattleRoyaleController — submitAnswer', () => {
  it('delegates to service.submitAnswer with roomId, userId, questionIndex and answer', async () => {
    const { controller, service } = await buildController();
    const dto = { questionIndex: 0, answer: 'Argentina' };
    await controller.submitAnswer('room-1', FAKE_REQ as any, dto as any);
    expect(service.submitAnswer).toHaveBeenCalledWith(
      'room-1',
      'user-1',
      0,
      'Argentina',
    );
  });
});

describe('BattleRoyaleController — getLeaderboard', () => {
  it('delegates to service.getLeaderboard with roomId', async () => {
    const { controller, service } = await buildController();
    const result = await controller.getLeaderboard('room-1');
    expect(service.getLeaderboard).toHaveBeenCalledWith('room-1');
    expect(result).toEqual([]);
  });
});

describe('BattleRoyaleController — leaveRoom', () => {
  it('delegates to service.leaveRoom with roomId and userId and returns { ok: true }', async () => {
    const { controller, service } = await buildController();
    const result = await controller.leaveRoom('room-1', FAKE_REQ as any);
    expect(service.leaveRoom).toHaveBeenCalledWith('room-1', 'user-1');
    expect(result).toEqual({ ok: true });
  });
});
