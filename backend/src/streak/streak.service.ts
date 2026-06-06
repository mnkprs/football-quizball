import { ConflictException, Injectable } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { POINTS_VALUES } from '../stepovr/stepovr.constants';

export interface ClaimResult {
  claimed: true;
  points_awarded: number;
  remaining_points: number;
}

@Injectable()
export class StreakService {
  constructor(private readonly supabaseService: SupabaseService) {}

  /**
   * Claim today's streak StepOvr Points. The grant is atomic, once-per-day, and
   * play-gated inside claim_daily_streak_reward; here we just map the verdict to
   * HTTP. Claiming before playing today, or re-tapping after claiming, is a 409 —
   * a normal "not available" state, not a server error.
   */
  async claimDaily(userId: string): Promise<ClaimResult> {
    const res = await this.supabaseService.claimDailyStreakReward(
      userId,
      POINTS_VALUES.DAILY_LOGIN,
    );
    if (!res.claimed) {
      throw new ConflictException({
        error: res.error ?? 'not_claimable',
        message:
          res.error === 'play_first'
            ? 'Play today to claim your streak reward.'
            : res.error === 'already_claimed'
              ? 'You already claimed today — come back tomorrow.'
              : 'Reward not available to claim.',
        remaining_points: res.remaining_points ?? 0,
      });
    }
    return {
      claimed: true,
      points_awarded: res.points_awarded ?? 0,
      remaining_points: res.remaining_points ?? 0,
    };
  }
}
