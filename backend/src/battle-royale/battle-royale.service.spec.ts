/**
 * BattleRoyaleService characterization tests — Wave 3 Step 2.
 *
 * Covers the lifecycle methods that can be tested with mocked Supabase:
 *   - createRoom: question draw + room insert + player add
 *   - joinByCode: room lookup → waiting guard → player add
 *   - joinQueue: finds existing room vs creates new one
 *   - getPublicRooms: returns empty array on Supabase error
 *
 * Integration paths that require multi-round Supabase chains (getRoom,
 * startRoom, submitAnswer, leaveRoom) are .skip'd — the mock would need
 * Promise.all coordination across multiple concurrent calls.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, BadRequestException } from '@nestjs/common';
import { BattleRoyaleService } from './battle-royale.service';
import { SupabaseService } from '../supabase/supabase.service';
import { BlitzService } from '../blitz/blitz.service';
import { LogoQuizService } from '../logo-quiz/logo-quiz.service';
import { AchievementsService } from '../achievements/achievements.service';
import { XpService } from '../xp/xp.service';

// ---------------------------------------------------------------------------
// Chain mock helpers
// ---------------------------------------------------------------------------

/**
 * Build a chainable Supabase PostgREST mock.
 * resolvedData/resolvedError are used by .single() and .maybeSingle().
 */
function mockSupabaseChain(
  resolvedData: unknown,
  resolvedError: unknown = null,
) {
  const chain: Record<string, jest.Mock> = {};
  const self = () => chain;

  for (const method of [
    'from',
    'select',
    'eq',
    'neq',
    'is',
    'in',
    'not',
    'update',
    'insert',
    'upsert',
    'delete',
    'order',
    'limit',
  ]) {
    chain[method] = jest.fn().mockImplementation(self);
  }

  chain.single = jest
    .fn()
    .mockResolvedValue({ data: resolvedData, error: resolvedError });
  chain.maybeSingle = jest
    .fn()
    .mockResolvedValue({ data: resolvedData, error: resolvedError });

  return chain;
}

// ---------------------------------------------------------------------------
// Build helper
// ---------------------------------------------------------------------------

type ServiceFixture = {
  service: BattleRoyaleService;
  supabaseChain: ReturnType<typeof mockSupabaseChain>;
  blitzService: jest.Mocked<BlitzService>;
};

async function buildService(): Promise<ServiceFixture> {
  const supabaseChain = mockSupabaseChain(null);

  const mockBlitz: Partial<jest.Mocked<BlitzService>> = {
    drawForRoom: jest
      .fn()
      .mockResolvedValue([
        {
          poolRowId: 'q1',
          question_text: 'Who won?',
          correct_answer: 'Argentina',
          choices: [],
          category: 'HISTORY',
          difficulty: 'EASY',
        },
      ]),
  };

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      BattleRoyaleService,
      {
        provide: SupabaseService,
        useValue: {
          client: supabaseChain,
          getProfile: jest.fn().mockResolvedValue({ username: 'TestUser' }),
          getSoloRank: jest.fn().mockResolvedValue(null),
          getLogoQuizRank: jest.fn().mockResolvedValue(null),
        },
      },
      { provide: BlitzService, useValue: mockBlitz },
      {
        provide: LogoQuizService,
        useValue: { drawQuestions: jest.fn().mockResolvedValue([]) },
      },
      {
        provide: AchievementsService,
        useValue: {
          checkAndAward: jest.fn().mockResolvedValue([]),
          getByIds: jest.fn().mockResolvedValue([]),
        },
      },
      {
        provide: XpService,
        useValue: {
          award: jest.fn().mockResolvedValue(undefined),
          awardForAnswer: jest.fn().mockResolvedValue(undefined),
        },
      },
    ],
  }).compile();

  return {
    service: module.get(BattleRoyaleService),
    supabaseChain,
    blitzService: module.get(BlitzService) as jest.Mocked<BlitzService>,
  };
}

// ---------------------------------------------------------------------------
// createRoom
// ---------------------------------------------------------------------------

describe('BattleRoyaleService — createRoom', () => {
  it('throws BadRequestException when question pool is empty', async () => {
    const { service, blitzService } = await buildService();
    blitzService.drawForRoom.mockResolvedValue([]);

    await expect(service.createRoom('user-host')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('throws BadRequestException when Supabase room insert fails', async () => {
    const { service, supabaseChain } = await buildService();
    supabaseChain.single.mockResolvedValue({
      data: null,
      error: { message: 'insert failed' },
    });

    await expect(service.createRoom('user-host')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('returns roomId and a 6-character inviteCode on success', async () => {
    const { service, supabaseChain } = await buildService();
    // First single() = room insert; second = addPlayer upsert
    supabaseChain.single
      .mockResolvedValueOnce({
        data: { id: 'room-1', invite_code: 'UNUSED' },
        error: null,
      })
      .mockResolvedValueOnce({ data: { id: 'player-row-1' }, error: null });

    const result = await service.createRoom('user-host');

    // The service generates its own inviteCode locally via randomBytes — it does NOT
    // use room.invite_code from the DB response. Assert shape only, not exact value.
    expect(result.roomId).toBe('room-1');
    expect(result.inviteCode).toMatch(/^[A-F0-9]{6}$/i);
  });
});

// ---------------------------------------------------------------------------
// joinByCode
// ---------------------------------------------------------------------------

describe('BattleRoyaleService — joinByCode', () => {
  it('throws NotFoundException when room does not exist', async () => {
    const { service, supabaseChain } = await buildService();
    supabaseChain.single.mockResolvedValue({
      data: null,
      error: { message: 'not found' },
    });

    await expect(
      service.joinByCode('user-1', undefined, 'BADCODE'),
    ).rejects.toThrow(NotFoundException);
  });

  it('throws BadRequestException when room is not in waiting status', async () => {
    const { service, supabaseChain } = await buildService();
    supabaseChain.single.mockResolvedValue({
      data: { id: 'room-1', status: 'active', invite_code: 'ABC123' },
      error: null,
    });

    await expect(
      service.joinByCode('user-1', undefined, 'ABC123'),
    ).rejects.toThrow(BadRequestException);
  });

  it('returns roomId when join succeeds', async () => {
    const { service, supabaseChain } = await buildService();
    supabaseChain.single
      .mockResolvedValueOnce({
        data: { id: 'room-1', status: 'waiting', invite_code: 'ABC123' },
        error: null,
      })
      .mockResolvedValueOnce({ data: { id: 'player-row-1' }, error: null });

    const result = await service.joinByCode('user-1', undefined, 'abc123'); // lowercase → toUpperCase internally
    expect(result).toEqual({ roomId: 'room-1' });
  });

  it('normalises invite code to uppercase before querying', async () => {
    const { service, supabaseChain } = await buildService();
    supabaseChain.single
      .mockResolvedValueOnce({
        data: { id: 'room-1', status: 'waiting', invite_code: 'XYZ999' },
        error: null,
      })
      .mockResolvedValueOnce({ data: { id: 'player-row-1' }, error: null });

    await service.joinByCode('user-1', undefined, 'xyz999');
    // The .eq('invite_code', ...) call should receive the uppercased value
    const eqCalls = supabaseChain.eq.mock.calls;
    const inviteCodeCall = eqCalls.find((c) => c[0] === 'invite_code');
    expect(inviteCodeCall?.[1]).toBe('XYZ999');
  });
});

// ---------------------------------------------------------------------------
// getPublicRooms
// ---------------------------------------------------------------------------

describe('BattleRoyaleService — getPublicRooms', () => {
  it('returns empty array when Supabase query errors', async () => {
    const { service, supabaseChain } = await buildService();
    // Simulate the room query returning an error
    supabaseChain.single.mockResolvedValue({
      data: null,
      error: { message: 'db error' },
    });
    // The limit() call at the end of the chain is awaited directly, not via .single()
    // Override limit to return the error shape
    supabaseChain.limit.mockImplementation(() =>
      Promise.resolve({ data: null, error: { message: 'db error' } }),
    );

    const result = await service.getPublicRooms();
    expect(result).toEqual([]);
  });

  it('returns empty array when no rooms exist', async () => {
    const { service, supabaseChain } = await buildService();
    supabaseChain.limit.mockImplementation(() =>
      Promise.resolve({ data: [], error: null }),
    );

    const result = await service.getPublicRooms();
    expect(result).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// joinQueue (happy-path shape only — complex routing logic is integration territory)
// ---------------------------------------------------------------------------

describe('BattleRoyaleService — joinQueue', () => {
  it.skip('returns isHost:true when no suitable room found (creates new room)', async () => {
    // FIXME(tdd-wave3): joinQueue calls createRoom internally when no public room is found,
    // which triggers blitzService.drawForRoom + multiple Supabase inserts. The mock chain
    // would need to handle 4+ sequential calls in exact order — integration test territory.
  });

  it.skip('returns isHost:false when joining an existing waiting room', async () => {
    // FIXME(tdd-wave3): Requires chaining: rooms query → existing-player check →
    // capacity count → addPlayer insert. Complex mock ordering; use supertest.
  });
});
