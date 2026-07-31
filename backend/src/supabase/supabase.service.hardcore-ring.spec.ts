import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { SupabaseService } from './supabase.service';
import { RedisService } from '../redis/redis.service';

/**
 * Hardcore-ring behaviors added to SupabaseService (Monetization v3 Phase 5):
 *
 *  1. updateDailyStreak + Streak Freeze — a 1-day-missed streak consults
 *     consume_streak_freeze at the EXACT spot it used to reset: consumed →
 *     streak preserved (+1 as if unbroken); not consumed → reset to 1. A 2+
 *     day gap never consults the bank. Fail-closed on RPC errors.
 *
 *  2. getUnlockedQuizKeys refund-and-keep filter — a suspended unlock counts
 *     as owned only while the balance is >= 0 (read-time auto-lift; no
 *     un-suspend write exists).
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

async function buildService(): Promise<SupabaseService> {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      SupabaseService,
      { provide: ConfigService, useValue: buildConfigStub() },
      { provide: RedisService, useValue: buildRedisStub() },
    ],
  }).compile();
  return module.get<SupabaseService>(SupabaseService);
}

describe('SupabaseService.updateDailyStreak — Streak Freeze consume decision', () => {
  let service: SupabaseService;
  let rpc: jest.Mock;
  let maybeSingle: jest.Mock;
  let updateEq: jest.Mock;

  beforeEach(async () => {
    service = await buildService();
    maybeSingle = jest.fn();
    const selectChain = { eq: jest.fn().mockReturnValue({ maybeSingle }) };
    updateEq = jest.fn().mockResolvedValue({ error: null });
    const from = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue(selectChain),
      update: jest.fn().mockReturnValue({ eq: updateEq }),
    });
    rpc = jest.fn().mockResolvedValue({ data: null, error: null });
    (service.client as any).from = from;
    (service.client as any).rpc = rpc;
  });

  it('one missed day + a banked freeze → freeze burned, streak PRESERVED', async () => {
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(-2), current_daily_streak: 7 },
    });
    rpc.mockImplementation((fn: string) =>
      Promise.resolve(
        fn === 'consume_streak_freeze'
          ? { data: { consumed: true, banked: 1 }, error: null }
          : { data: null, error: null },
      ),
    );

    const res = await service.updateDailyStreak('user-1');

    // Preserved: advances as if the day was never missed (7 → 8).
    expect(res).toEqual({ current_daily_streak: 8, awarded_today: true });
    // The missed day (yesterday) is the idempotency anchor.
    expect(rpc).toHaveBeenCalledWith('consume_streak_freeze', {
      p_user_id: 'user-1',
      p_missed_date: dateStr(-1),
    });
  });

  it('one missed day + empty bank → streak resets to 1', async () => {
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(-2), current_daily_streak: 7 },
    });
    rpc.mockImplementation((fn: string) =>
      Promise.resolve(
        fn === 'consume_streak_freeze'
          ? { data: { consumed: false, banked: 0 }, error: null }
          : { data: null, error: null },
      ),
    );

    const res = await service.updateDailyStreak('user-1');

    expect(res).toEqual({ current_daily_streak: 1, awarded_today: true });
  });

  it('a 2+ day gap NEVER consults the freeze bank — always resets', async () => {
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(-3), current_daily_streak: 7 },
    });

    const res = await service.updateDailyStreak('user-1');

    expect(res).toEqual({ current_daily_streak: 1, awarded_today: true });
    expect(rpc).not.toHaveBeenCalledWith(
      'consume_streak_freeze',
      expect.anything(),
    );
  });

  it('an unbroken streak (played yesterday) never touches the bank', async () => {
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(-1), current_daily_streak: 7 },
    });

    const res = await service.updateDailyStreak('user-1');

    expect(res).toEqual({ current_daily_streak: 8, awarded_today: true });
    expect(rpc).not.toHaveBeenCalledWith(
      'consume_streak_freeze',
      expect.anything(),
    );
  });

  it('fails CLOSED: a consume RPC error resets rather than preserving for free', async () => {
    maybeSingle.mockResolvedValue({
      data: { last_active_date: dateStr(-2), current_daily_streak: 7 },
    });
    rpc.mockImplementation((fn: string) =>
      Promise.resolve(
        fn === 'consume_streak_freeze'
          ? { data: null, error: { message: 'db down' } }
          : { data: null, error: null },
      ),
    );

    const res = await service.updateDailyStreak('user-1');

    expect(res).toEqual({ current_daily_streak: 1, awarded_today: true });
  });
});

describe('SupabaseService.getUnlockedQuizKeys — refund-and-keep suspension filter', () => {
  let service: SupabaseService;
  let unlocksEq: jest.Mock;
  let profileMaybeSingle: jest.Mock;
  let from: jest.Mock;

  beforeEach(async () => {
    service = await buildService();
    unlocksEq = jest.fn();
    profileMaybeSingle = jest.fn();
    from = jest.fn((table: string) => {
      if (table === 'user_quiz_unlocks') {
        return { select: jest.fn().mockReturnValue({ eq: unlocksEq }) };
      }
      return {
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({ maybeSingle: profileMaybeSingle }),
        }),
      };
    });
    (service.client as any).from = from;
  });

  it('filters suspended unlocks while the balance is negative', async () => {
    unlocksEq.mockResolvedValue({
      data: [
        { quiz_key: 'ucl2026', suspended: true },
        { quiz_key: 'mundial2026', suspended: false },
      ],
      error: null,
    });
    profileMaybeSingle.mockResolvedValue({
      data: { stepovr_points: -80 },
      error: null,
    });

    await expect(service.getUnlockedQuizKeys('user-1')).resolves.toEqual([
      'mundial2026',
    ]);
  });

  it('auto-lifts: the same suspended row counts as owned once the balance is restored', async () => {
    unlocksEq.mockResolvedValue({
      data: [{ quiz_key: 'ucl2026', suspended: true }],
      error: null,
    });
    profileMaybeSingle.mockResolvedValue({
      data: { stepovr_points: 5 },
      error: null,
    });

    await expect(service.getUnlockedQuizKeys('user-1')).resolves.toEqual([
      'ucl2026',
    ]);
  });

  it('skips the balance read entirely when nothing is suspended', async () => {
    unlocksEq.mockResolvedValue({
      data: [
        { quiz_key: 'ucl2026', suspended: false },
        { quiz_key: 'mundial2026', suspended: false },
      ],
      error: null,
    });

    await expect(service.getUnlockedQuizKeys('user-1')).resolves.toEqual([
      'ucl2026',
      'mundial2026',
    ]);
    expect(from).toHaveBeenCalledTimes(1); // no profiles query
  });

  it('degrades to an empty list on a read error (unchanged contract)', async () => {
    unlocksEq.mockResolvedValue({ data: null, error: { message: 'boom' } });
    await expect(service.getUnlockedQuizKeys('user-1')).resolves.toEqual([]);
  });
});
