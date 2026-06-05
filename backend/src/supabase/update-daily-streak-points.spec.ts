import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { SupabaseService } from './supabase.service';
import { RedisService } from '../redis/redis.service';
import { POINTS_VALUES } from '../stepovr/stepovr.constants';

/**
 * SupabaseService.updateDailyStreak — the StepOvr Points EARN hook.
 *
 * Points are credited on the SAME once-per-day boundary as the daily_streak XP:
 * exactly when the streak advances for a new day (awarded_today === true), and
 * never on a same-day repeat. This pins that contract so the earn side can't
 * silently start double-crediting or stop crediting.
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

describe('SupabaseService.updateDailyStreak — StepOvr Points earn hook', () => {
  let service: SupabaseService;
  let rpc: jest.Mock;
  let maybeSingle: jest.Mock;
  // Rows returned by the conditional claim UPDATE ... .select('id'). One row =
  // this call won the day; empty = it lost the race (another call already advanced).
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
    // update().eq().or().select('id') → resolves the claimed rows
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

  it('credits DAILY_LOGIN points once when the streak advances for a new day', async () => {
    // Last active yesterday → streak advances, awarded_today flips true.
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(-1), current_daily_streak: 2 },
    });

    const res = await service.updateDailyStreak('user-1');

    expect(res).toEqual({ current_daily_streak: 3, awarded_today: true });
    expect(rpc).toHaveBeenCalledWith('award_stepovr_points', {
      p_user_id: 'user-1',
      p_amount: POINTS_VALUES.DAILY_LOGIN,
    });
  });

  it('does NOT credit points on a same-day repeat (idempotent no-op)', async () => {
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(0), current_daily_streak: 5 },
    });

    const res = await service.updateDailyStreak('user-1');

    expect(res).toEqual({ current_daily_streak: 5, awarded_today: false });
    expect(rpc).not.toHaveBeenCalledWith(
      'award_stepovr_points',
      expect.anything(),
    );
  });

  it('does NOT award when it loses the day-boundary race (conditional claim updates 0 rows)', async () => {
    // Read sees yesterday (would advance), but a concurrent call already claimed
    // today, so the conditional UPDATE matches zero rows.
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(-1), current_daily_streak: 2 },
    });
    claimRows = [];

    const res = await service.updateDailyStreak('user-1');

    expect(res).toEqual({ current_daily_streak: 3, awarded_today: false });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('does not throw if the points RPC fails (non-critical earn)', async () => {
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(-1), current_daily_streak: 0 },
    });
    rpc.mockImplementation((fn: string) =>
      fn === 'award_stepovr_points'
        ? Promise.resolve({ error: { message: 'down' } })
        : Promise.resolve({ error: null }),
    );

    await expect(service.updateDailyStreak('user-1')).resolves.toMatchObject({
      awarded_today: true,
    });
  });
});
