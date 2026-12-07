import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { SupabaseService } from './supabase.service';
import { RedisService } from '../redis/redis.service';
import { POINTS_VALUES } from '../stepovr/stepovr.constants';

/**
 * SupabaseService.updateDailyStreak — advances the streak, marks today active,
 * awards the daily-streak XP, and AUTO-CLAIMS the daily Stepover Points (via the
 * atomic claim_daily_streak_reward RPC; the manual /api/streak/claim endpoint
 * remains as a fallback). These tests pin: on a new day it updates + awards XP +
 * auto-claims; same-day is a no-op; a failed streak update awards nothing. They
 * also guard the regression where a conditional `.or()` update silently matched
 * zero rows and dead-locked the streak — the update is a plain update().eq().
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
  return new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
}

describe('SupabaseService.updateDailyStreak — XP auto-grant, points decoupled', () => {
  let service: SupabaseService;
  let rpc: jest.Mock;
  let maybeSingle: jest.Mock;
  let updateEq: jest.Mock;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SupabaseService,
        { provide: ConfigService, useValue: buildConfigStub() },
        { provide: RedisService, useValue: buildRedisStub() },
      ],
    }).compile();
    service = module.get<SupabaseService>(SupabaseService);

    maybeSingle = jest.fn();
    const selectChain = { eq: jest.fn().mockReturnValue({ maybeSingle }) };
    // Plain update().eq() — resolves { error } (no .or()/.select() chain anymore).
    updateEq = jest.fn().mockResolvedValue({ error: null });
    const from = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue(selectChain),
      update: jest.fn().mockReturnValue({ eq: updateEq }),
    });
    rpc = jest.fn().mockResolvedValue({ error: null });
    (service.client as any).from = from;
    (service.client as any).rpc = rpc;
  });

  it('marks today active, awards XP, and AUTO-CLAIMS the daily points on a new-day advance', async () => {
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(-1), current_daily_streak: 2 },
    });

    const res = await service.updateDailyStreak('user-1');

    expect(res).toEqual({ current_daily_streak: 3, awarded_today: true });
    expect(updateEq).toHaveBeenCalledWith('id', 'user-1');
    expect(rpc).toHaveBeenCalledWith(
      'award_xp',
      expect.objectContaining({
        p_user_id: 'user-1',
        p_source: 'daily_streak',
      }),
    );
    // Points are auto-claimed on play (no manual tap) via the atomic claim RPC.
    expect(rpc).toHaveBeenCalledWith('claim_daily_streak_reward', {
      p_user_id: 'user-1',
      p_points: POINTS_VALUES.DAILY_LOGIN,
    });
  });

  it('does nothing on a same-day repeat (no update, no awards)', async () => {
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(0), current_daily_streak: 5 },
    });

    const res = await service.updateDailyStreak('user-1');

    expect(res).toEqual({ current_daily_streak: 5, awarded_today: false });
    expect(updateEq).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('does not award when the streak update errors', async () => {
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(-1), current_daily_streak: 2 },
    });
    updateEq.mockResolvedValueOnce({ error: { message: 'db down' } });

    const res = await service.updateDailyStreak('user-1');

    expect(res).toEqual({ current_daily_streak: 2, awarded_today: false });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('computes yesterday in UTC, not the server timezone (DST-end day)', async () => {
    // 2026-10-26T00:30Z is 02:30 in Athens, the day after its 25-hour DST-end day:
    // a local "minus one day" lands on 2026-10-24 UTC and broke the streak.
    const originalTz = process.env.TZ;
    process.env.TZ = 'Europe/Athens';
    jest.useFakeTimers({ now: new Date('2026-10-26T00:30:00Z') });
    try {
      maybeSingle.mockResolvedValue({
        data: { last_active_date: '2026-10-25', current_daily_streak: 4 },
      });

      const res = await service.updateDailyStreak('user-1');

      expect(res).toEqual({ current_daily_streak: 5, awarded_today: true });
    } finally {
      jest.useRealTimers();
      process.env.TZ = originalTz;
    }
  });
});
