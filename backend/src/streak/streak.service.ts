import {
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { POINTS_VALUES } from '../stepovr/stepovr.constants';
import { STREAK_FREEZE_COST } from '../cosmetics/cosmetics.constants';

export interface ClaimResult {
  claimed: true;
  /** The base daily amount (POINTS_VALUES.DAILY_LOGIN) — the promise on the button. */
  points_awarded: number;
  /** Pro's +50% on top, credited as its own ledger row (0 for free users). */
  pro_bonus: number;
  remaining_points: number;
}

export interface FreezePurchaseResult {
  banked: number;
  remaining_points: number;
}

@Injectable()
export class StreakService {
  private readonly logger = new Logger(StreakService.name);

  constructor(private readonly supabaseService: SupabaseService) {}

  /**
   * Claim today's streak Stepover Points. The grant is atomic, once-per-day, and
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
      pro_bonus: res.pro_bonus ?? 0,
      remaining_points: res.remaining_points ?? 0,
    };
  }

  /**
   * Buy one Streak Freeze (Monetization v3 Phase 5 — advisory §2 #3): 150 pts
   * through the ledger inside purchase_streak_freeze, banked up to 2. A banked
   * freeze is consumed automatically (consume_streak_freeze, called from
   * SupabaseService.updateDailyStreak) when EXACTLY one day was missed — the
   * streak is preserved instead of resetting. bank_full / insufficient_points
   * are 409 buy-flow states, not server errors.
   */
  async purchaseFreeze(
    userId: string,
    requestId: string,
  ): Promise<FreezePurchaseResult> {
    const { data, error } = await this.supabaseService.client.rpc(
      'purchase_streak_freeze',
      {
        p_user_id: userId,
        p_cost: STREAK_FREEZE_COST,
        p_request_id: requestId,
      },
    );
    if (error) {
      this.logger.error(`purchase_streak_freeze failed: ${error.message}`);
      throw new ServiceUnavailableException('Could not purchase streak freeze');
    }
    const result = (data ?? {}) as {
      success?: boolean;
      error?: string;
      banked?: number;
      available?: number;
      required?: number;
      remaining_points?: number;
    };
    if (!result.success) {
      throw new ConflictException({
        error: result.error ?? 'purchase_failed',
        banked: result.banked,
        available: result.available,
        required: result.required,
      });
    }
    return {
      banked: result.banked ?? 0,
      remaining_points: result.remaining_points ?? 0,
    };
  }
}
