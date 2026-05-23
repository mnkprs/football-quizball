import {
  Injectable,
  Logger,
  InternalServerErrorException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { XP_VALUES, getStreakBonus } from './xp.constants';

export interface XpAwardResult {
  xp_gained: number;
  total_xp: number;
  level: number;
  leveled_up: boolean;
}

@Injectable()
export class XpService {
  private readonly logger = new Logger(XpService.name);

  constructor(private readonly supabase: SupabaseService) {}

  /**
   * Award XP to a user. Returns the result including level-up info.
   *
   * **Idempotency key derivation (in priority order):**
   * 1. `metadata.idempotency_key` — caller-supplied explicit key (highest priority).
   * 2. `${userId}:${metadata.match_id}:${source}` — derived from match identity when
   *    `metadata.match_id` is present. Identical retries for the same match event will
   *    carry the same key and can be deduplicated by the `award_xp` DB function.
   * 3. `crypto.randomUUID()` — random per-call key when no match context is available.
   *    This prevents accidental deduplication of unrelated events but does NOT protect
   *    against retries. Callers that need retry safety must supply `metadata.idempotency_key`
   *    or `metadata.match_id`.
   *
   * @throws {InternalServerErrorException} when the `award_xp` RPC returns an error.
   */
  async award(
    userId: string,
    source: string,
    amount: number,
    metadata?: Record<string, unknown>,
  ): Promise<XpAwardResult> {
    const meta = metadata ?? {};

    const idempotencyKey: string =
      typeof meta['idempotency_key'] === 'string'
        ? meta['idempotency_key']
        : typeof meta['match_id'] === 'string'
          ? `${userId}:${meta['match_id']}:${source}`
          : crypto.randomUUID();

    const client = this.supabase.getServiceClient();
    const { data, error } = await client.rpc('award_xp', {
      p_user_id: userId,
      p_amount: amount,
      p_source: source,
      p_metadata: meta,
      p_idempotency_key: idempotencyKey,
    });

    if (error || !data) {
      this.logger.warn(
        `[award] award_xp RPC failed for user=${userId} source=${source}: ${(error as Error | null)?.message ?? 'no data returned'}`,
      );
      throw new InternalServerErrorException(
        `Failed to award XP for user ${userId}: ${(error as Error | null)?.message ?? 'no data returned'}`,
      );
    }

    return {
      xp_gained: data.xp_gained,
      total_xp: data.total_xp,
      level: data.level,
      leveled_up: data.leveled_up,
    };
  }

  /** Award XP for a correct/wrong answer. Returns the result. */
  async awardForAnswer(
    userId: string,
    correct: boolean,
    mode: string,
  ): Promise<XpAwardResult> {
    const amount = correct ? XP_VALUES.CORRECT_ANSWER : XP_VALUES.WRONG_ANSWER;
    return this.award(
      userId,
      correct ? 'correct_answer' : 'wrong_answer',
      amount,
      { mode },
    );
  }

  /** Award streak bonus XP if the streak is >= 3. Returns null if no bonus. */
  async awardStreakBonus(
    userId: string,
    currentStreak: number,
    mode: string,
  ): Promise<XpAwardResult | null> {
    const bonus = getStreakBonus(currentStreak);
    if (bonus === 0) return null;
    return this.award(userId, 'streak_bonus', bonus, {
      streak: currentStreak,
      mode,
    });
  }
}
