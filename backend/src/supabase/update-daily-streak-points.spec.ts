import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { SupabaseService } from './supabase.service';
import { RedisService } from '../redis/redis.service';

/**
 * SupabaseService.updateDailyStreak — after the claim refactor, the daily StepOvr
 * Points are NO LONGER auto-granted here; they're claimed via /api/streak/claim.
 * updateDailyStreak still advances the streak and auto-grants the daily-streak XP.
 * These tests pin that decoupling so a regression can't silently re-introduce a
 * points auto-grant (which would be a second, uncapped faucet alongside the claim).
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

function dateStr(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

describe('SupabaseService.updateDailyStreak — XP auto-grant, points decoupled', () => {
  let service: SupabaseService;
  let rpc: jest.Mock;
  let maybeSingle: jest.Mock;
  // Rows returned by the conditional claim UPDATE ... .select('id'). One row =
  // this call won the day; empty = it lost the race (another call advanced first).
  let claimRows: Array<{ id: string }>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SupabaseService,
        { provide: ConfigService, useValue: buildConfigStub() },
        { provide: RedisService, useValue: buildRedisStub() },
      ],
    }).compile();
    service = module.get<SupabaseService>(SupabaseService);

    claimRows = [{ id: 'user-1' }];
    maybeSingle = jest.fn();
    const selectChain = { eq: jest.fn().mockReturnValue({ maybeSingle }) };
    const updateChain = {
      eq: jest.fn().mockReturnValue({
        or: jest.fn().mockReturnValue({
          select: jest.fn(() =>
            Promise.resolve({ data: claimRows, error: null }),
          ),
        }),
      }),
    };
    const from = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue(selectChain),
      update: jest.fn().mockReturnValue(updateChain),
    });
    rpc = jest.fn().mockResolvedValue({ error: null });
    (service.client as any).from = from;
    (service.client as any).rpc = rpc;
  });

  it('awards daily-streak XP but NOT StepOvr Points on a new-day advance', async () => {
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(-1), current_daily_streak: 2 },
    });

    const res = await service.updateDailyStreak('user-1');

    expect(res).toEqual({ current_daily_streak: 3, awarded_today: true });
    expect(rpc).toHaveBeenCalledWith(
      'award_xp',
      expect.objectContaining({
        p_user_id: 'user-1',
        p_source: 'daily_streak',
      }),
    );
    // Points are claimed now, never auto-granted here.
    expect(rpc).not.toHaveBeenCalledWith(
      'award_stepovr_points',
      expect.anything(),
    );
  });

  it('does nothing on a same-day repeat (no XP, no points)', async () => {
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(0), current_daily_streak: 5 },
    });

    const res = await service.updateDailyStreak('user-1');

    expect(res).toEqual({ current_daily_streak: 5, awarded_today: false });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('awards nothing when it loses the day-boundary race (conditional claim updates 0 rows)', async () => {
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(-1), current_daily_streak: 2 },
    });
    claimRows = [];

    const res = await service.updateDailyStreak('user-1');

    expect(res).toEqual({ current_daily_streak: 3, awarded_today: false });
    expect(rpc).not.toHaveBeenCalled();
  });
});
