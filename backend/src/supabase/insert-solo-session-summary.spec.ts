import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { SupabaseService } from './supabase.service';
import { RedisService } from '../redis/redis.service';

/**
 * SupabaseService.insertSoloSessionSummary — feeds the Daily Records
 * matview (records_current). The guard against zero-question rows matters
 * because the matview's accuracy CTEs divide by questions_answered.
 */

function buildConfigStub() {
  return {
    get: jest.fn((key: string) => {
      if (key === 'SUPABASE_URL') return 'http://localhost:54321';
      if (key === 'SUPABASE_SERVICE_ROLE_KEY') return 'stub-key';
      return undefined;
    }),
  } as Partial<ConfigService>;
}

function buildRedisStub() {
  return {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
  } as Partial<RedisService>;
}

describe('SupabaseService.insertSoloSessionSummary', () => {
  let service: SupabaseService;
  let insertMock: jest.Mock;
  let fromMock: jest.Mock;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SupabaseService,
        { provide: ConfigService, useValue: buildConfigStub() },
        { provide: RedisService, useValue: buildRedisStub() },
      ],
    }).compile();
    service = module.get<SupabaseService>(SupabaseService);

    insertMock = jest.fn().mockResolvedValue({ error: null });
    fromMock = jest.fn().mockReturnValue({ insert: insertMock });
    (service.client as any).from = fromMock;
  });

  it('inserts a row when questions_answered > 0', async () => {
    await service.insertSoloSessionSummary({
      user_id: 'u1',
      mode: 'solo',
      questions_answered: 10,
      correct_count: 7,
      max_streak: 4,
      elo_delta: 32,
    });

    expect(fromMock).toHaveBeenCalledWith('solo_session_summaries');
    expect(insertMock).toHaveBeenCalledTimes(1);
    expect(insertMock).toHaveBeenCalledWith({
      user_id: 'u1',
      mode: 'solo',
      questions_answered: 10,
      correct_count: 7,
      max_streak: 4,
      elo_delta: 32,
    });
  });

  it('skips when questions_answered === 0 (matview accuracy CTEs divide by this)', async () => {
    await service.insertSoloSessionSummary({
      user_id: 'u1',
      mode: 'solo',
      questions_answered: 0,
      correct_count: 0,
      max_streak: 0,
      elo_delta: 0,
    });

    expect(fromMock).not.toHaveBeenCalled();
    expect(insertMock).not.toHaveBeenCalled();
  });

  it('skips when questions_answered is negative (defense against bad callers)', async () => {
    await service.insertSoloSessionSummary({
      user_id: 'u1',
      mode: 'logo_solo',
      questions_answered: -1,
      correct_count: 0,
      max_streak: 0,
      elo_delta: 0,
    });

    expect(fromMock).not.toHaveBeenCalled();
  });

  it('passes logo_solo mode through unchanged', async () => {
    await service.insertSoloSessionSummary({
      user_id: 'u2',
      mode: 'logo_solo',
      questions_answered: 15,
      correct_count: 12,
      max_streak: 0,
      elo_delta: 45,
    });

    expect(insertMock).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'logo_solo' }),
    );
  });
});
