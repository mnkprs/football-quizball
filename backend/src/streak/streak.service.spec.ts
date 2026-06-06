import { ConflictException } from '@nestjs/common';
import { StreakService } from './streak.service';
import { POINTS_VALUES } from '../stepovr/stepovr.constants';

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
      remaining_points: 60,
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
