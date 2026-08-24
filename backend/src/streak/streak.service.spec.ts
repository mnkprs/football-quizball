import { ConflictException } from '@nestjs/common';
import { StreakService } from './streak.service';
import { POINTS_VALUES } from '../stepovr/stepovr.constants';
import { STREAK_FREEZE_COST } from '../cosmetics/cosmetics.constants';

/**
 * StreakService.claimDaily maps the atomic claim_daily_streak_reward RPC verdict
 * onto HTTP: success → the award + new balance; not-claimable (play_first /
 * already_claimed) → 409. The once/day + play-gate themselves live in the DB.
 */
describe('StreakService.claimDaily', () => {
  let claim: jest.Mock;
  let service: StreakService;

  beforeEach(() => {
    claim = jest.fn();
    service = new StreakService({ claimDailyStreakReward: claim } as any);
  });

  it('forwards the configured daily points amount to the data layer', async () => {
    claim.mockResolvedValue({
      claimed: true,
      points_awarded: 10,
      remaining_points: 60,
    });
    await service.claimDaily('user-1');
    expect(claim).toHaveBeenCalledWith('user-1', POINTS_VALUES.DAILY_LOGIN);
  });

  it('returns the award + new balance on a successful claim', async () => {
    claim.mockResolvedValue({
      claimed: true,
      points_awarded: 10,
      remaining_points: 60,
    });
    const res = await service.claimDaily('user-1');
    expect(res).toEqual({
      claimed: true,
      points_awarded: 10,
      pro_bonus: 0,
      remaining_points: 60,
    });
  });

  it('passes the Pro +50% bonus through beside the base award (own ledger row, not folded in)', async () => {
    claim.mockResolvedValue({
      claimed: true,
      points_awarded: 10,
      pro_bonus: 5,
      remaining_points: 75,
    });
    const res = await service.claimDaily('user-1');
    expect(res).toEqual({
      claimed: true,
      points_awarded: 10,
      pro_bonus: 5,
      remaining_points: 75,
    });
  });

  it('throws 409 when the user has not played today (play_first)', async () => {
    claim.mockResolvedValue({
      claimed: false,
      error: 'play_first',
      remaining_points: 50,
    });
    await expect(service.claimDaily('user-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('throws 409 when already claimed today', async () => {
    claim.mockResolvedValue({
      claimed: false,
      error: 'already_claimed',
      remaining_points: 50,
    });
    await expect(service.claimDaily('user-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

/**
 * StreakService.purchaseFreeze — banks a Streak Freeze (Monetization v3
 * Phase 5, advisory §2 #3). The spend + bank-cap live atomically in the
 * purchase_streak_freeze RPC; the service pins the server-side price and maps
 * bank_full / insufficient_points onto 409 buy-flow states.
 */
describe('StreakService.purchaseFreeze', () => {
  let rpc: jest.Mock;
  let service: StreakService;

  beforeEach(() => {
    rpc = jest.fn();
    service = new StreakService({ client: { rpc } } as any);
  });

  it('spends the server-side price (150) through the atomic RPC', async () => {
    rpc.mockResolvedValue({
      data: { success: true, banked: 1, remaining_points: 40 },
      error: null,
    });

    const res = await service.purchaseFreeze('user-1', 'req-12345678');

    expect(rpc).toHaveBeenCalledWith('purchase_streak_freeze', {
      p_user_id: 'user-1',
      p_cost: STREAK_FREEZE_COST,
      p_request_id: 'req-12345678',
    });
    expect(res).toEqual({ banked: 1, remaining_points: 40 });
  });

  it('throws 409 when the bank is full (cap 2)', async () => {
    rpc.mockResolvedValue({
      data: { success: false, error: 'bank_full', banked: 2 },
      error: null,
    });
    await expect(
      service.purchaseFreeze('user-1', 'req-12345678'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('throws 409 with the shortfall on insufficient points', async () => {
    rpc.mockResolvedValue({
      data: {
        success: false,
        error: 'insufficient_points',
        available: 90,
        required: 150,
      },
      error: null,
    });
    const thrown: unknown = await service
      .purchaseFreeze('user-1', 'req-12345678')
      .catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(ConflictException);
    expect((thrown as ConflictException).getResponse()).toMatchObject({
      error: 'insufficient_points',
      available: 90,
      required: 150,
    });
  });

  it('a replayed tap reports the original success (idempotent, no double charge)', async () => {
    rpc.mockResolvedValue({
      data: { success: true, idempotent: true, banked: 1, remaining_points: 40 },
      error: null,
    });
    await expect(
      service.purchaseFreeze('user-1', 'req-12345678'),
    ).resolves.toEqual({ banked: 1, remaining_points: 40 });
  });
});
