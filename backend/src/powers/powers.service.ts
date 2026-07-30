import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { RedisService } from '../redis/redis.service';
import {
  POWER_CATALOG,
  POWER_MARK_TTL_SEC,
  PowerKey,
  QUIZ_DRIP_DAILY_CAP,
  QUIZ_DRIP_POINTS,
} from './powers.constants';

export type PowerMode = 'solo' | 'logo_quiz' | 'logo_quiz_hardcore';

/** What POST /api/powers/use returns; effect payload depends on the power. */
export interface UsePowerResult {
  power: PowerKey;
  charges: number;
  /** fifty_fifty: the two wrong options the server removed (MC hosts hide them). */
  removed?: string[];
  /**
   * fifty_fifty: the two candidates left standing — the correct answer + one
   * wrong, shuffled. TYPED-ANSWER hosts (solo) render these as a pick-one UI,
   * since they have no on-screen options to remove.
   */
  choices?: string[];
  /** letter_reveal: revealed (index, char) pairs of the correct answer. */
  revealed?: Array<{ index: number; char: string }>;
  /** double_points: active for the rest of the current game/session. */
  doubleActive?: boolean;
}

/**
 * Powers — charge-based consumables, applied SERVER-SIDE (Monetization v2
 * Phase 4). Integrity invariants from the spec, enforced here:
 *   • hardcore sessions reject every power use (403), server-side — not UI-hidden
 *   • ELO is never touched by a power: double_points doubles only the
 *     quiz-completion Points drip; fifty_fifty/letter_reveal alter what the
 *     player sees, and their use is recorded per-answer (elo_history.power_used)
 *     so the anomaly flagger can discount assisted accuracy
 *   • all charge movement is atomic in SQL (consume_power_charge / recharge_power)
 */
@Injectable()
export class PowersService {
  private readonly logger = new Logger(PowersService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly redis: RedisService,
  ) {}

  private markKey(userId: string, questionId: string): string {
    return `power:mark:${userId}:${questionId}`;
  }
  private doubleKey(userId: string, mode: string): string {
    return `power:2x:${userId}:${mode}`;
  }

  /** Inventory + catalog. Seeds the one-time starter grant on first read. */
  async getInventory(userId: string): Promise<{
    charges: Record<string, number>;
    catalog: typeof POWER_CATALOG;
  }> {
    const { data, error } = await this.supabase.client.rpc(
      'init_power_charges',
      { p_user_id: userId },
    );
    if (error) {
      this.logger.error(`init_power_charges failed: ${error.message}`);
      throw new ServiceUnavailableException('Could not load powers');
    }
    return {
      charges: (data ?? {}) as Record<string, number>,
      catalog: POWER_CATALOG,
    };
  }

  /** Spend Points → +N charges (atomic + idempotent per-tap in SQL). */
  async recharge(
    userId: string,
    power: PowerKey,
    bundle: 1 | 5 | 15,
    requestId: string,
  ): Promise<{ charges: number; remaining_points: number }> {
    const def = POWER_CATALOG[power];
    if (!def) throw new BadRequestException('unknown_power');
    if (!def.available) throw new BadRequestException('power_not_available');
    const cost = def.bundles[bundle];
    if (!cost) throw new BadRequestException('invalid_bundle');

    const { data, error } = await this.supabase.client.rpc('recharge_power', {
      p_user_id: userId,
      p_power: power,
      p_charges: bundle,
      p_points_cost: cost,
      p_request_id: requestId,
    });
    if (error) {
      this.logger.error(`recharge_power failed: ${error.message}`);
      throw new ServiceUnavailableException('Could not recharge power');
    }
    const result = (data ?? {}) as {
      success?: boolean;
      error?: string;
      available?: number;
      required?: number;
      charges?: number;
      remaining_points?: number;
    };
    if (!result.success) {
      throw new ConflictException({
        error: result.error ?? 'recharge_failed',
        available: result.available ?? 0,
        required: result.required ?? cost,
      });
    }
    return {
      charges: result.charges ?? 0,
      remaining_points: result.remaining_points ?? 0,
    };
  }

  /**
   * Use a power. Consumes one charge and applies the effect server-side.
   * Re-using fifty_fifty / letter_reveal on the SAME question returns the
   * stored effect without a second charge (idempotent re-fetch after e.g. an
   * app restart mid-question).
   */
  async usePower(
    userId: string,
    power: PowerKey,
    mode: PowerMode,
    questionId?: string,
  ): Promise<UsePowerResult> {
    const def = POWER_CATALOG[power];
    if (!def) throw new BadRequestException('unknown_power');
    if (!def.available) throw new BadRequestException('power_not_available');

    // Spec §2 invariant: hardcore is the powers-free tier, enforced here.
    if (mode === 'logo_quiz_hardcore') {
      throw new ForbiddenException('powers_disabled_in_hardcore');
    }
    if (!def.modes.includes(mode)) {
      throw new BadRequestException('power_not_allowed_in_mode');
    }

    switch (power) {
      case 'double_points':
        return this.useDoublePoints(userId, mode);
      case 'fifty_fifty':
        return this.useFiftyFifty(userId, questionId);
      case 'letter_reveal':
        return this.useLetterReveal(userId, questionId);
      default:
        throw new BadRequestException('power_not_available');
    }
  }

  private async consume(userId: string, power: PowerKey): Promise<number> {
    const { data, error } = await this.supabase.client.rpc(
      'consume_power_charge',
      { p_user_id: userId, p_power: power },
    );
    if (error) {
      this.logger.error(`consume_power_charge failed: ${error.message}`);
      throw new ServiceUnavailableException('Could not use power');
    }
    const result = (data ?? {}) as {
      success?: boolean;
      error?: string;
      charges?: number;
    };
    if (!result.success) {
      throw new ConflictException({ error: result.error ?? 'no_charges' });
    }
    return result.charges ?? 0;
  }

  private async useDoublePoints(
    userId: string,
    mode: 'solo' | 'logo_quiz',
  ): Promise<UsePowerResult> {
    const key = this.doubleKey(userId, mode);
    const active = await this.redis.get<boolean>(key);
    if (active) {
      // Already armed for this game — don't burn a second charge.
      return { power: 'double_points', charges: -1, doubleActive: true };
    }
    const charges = await this.consume(userId, 'double_points');
    await this.redis.set(key, true, POWER_MARK_TTL_SEC);
    return { power: 'double_points', charges, doubleActive: true };
  }

  private async useFiftyFifty(
    userId: string,
    questionId?: string,
  ): Promise<UsePowerResult> {
    if (!questionId) throw new BadRequestException('question_id_required');

    const markKey = this.markKey(userId, questionId);
    const existing = await this.redis.get<{
      powers: string[];
      removed?: string[];
      choices?: string[];
    }>(markKey);
    if (existing?.removed) {
      // Idempotent re-fetch for the same question — no extra charge.
      return {
        power: 'fifty_fifty',
        charges: -1,
        removed: existing.removed,
        choices: existing.choices,
      };
    }

    const { data, error } = await this.supabase.client
      .from('question_pool')
      .select('question')
      .eq('id', questionId)
      .maybeSingle();
    if (error || !data) throw new NotFoundException('question_not_found');
    const q = data.question as {
      wrong_choices?: string[];
      correct_answer?: string;
    };
    const wrong = (q?.wrong_choices ?? []) as string[];
    const correct = q?.correct_answer ?? '';
    if (wrong.length < 3 || !correct) {
      // Not an MCQ-shaped pool question (or malformed) — 50/50 can't apply.
      throw new BadRequestException('power_not_applicable');
    }

    const charges = await this.consume(userId, 'fifty_fifty');
    // Remove 2 of the 3 wrong options at random; the survivor keeps the
    // question honest (correct + one wrong remain). MC hosts hide `removed`;
    // typed-answer hosts (solo has NO on-screen options) render `choices` —
    // the two standing candidates, shuffled — as a pick-one UI instead.
    const shuffled = [...wrong].sort(() => Math.random() - 0.5);
    const removed = shuffled.slice(0, 2);
    const choices = [correct, shuffled[2]].sort(() => Math.random() - 0.5);
    await this.redis.set(
      markKey,
      {
        powers: [...(existing?.powers ?? []), 'fifty_fifty'],
        removed,
        choices,
      },
      POWER_MARK_TTL_SEC,
    );
    return { power: 'fifty_fifty', charges, removed, choices };
  }

  private async useLetterReveal(
    userId: string,
    questionId?: string,
  ): Promise<UsePowerResult> {
    if (!questionId) throw new BadRequestException('question_id_required');

    // Hardcore laundering guard: the mode param is client-said, so also check
    // the serve-time sidecar written by LogoQuizService.markServed — a
    // question served into a hardcore run can never be letter-revealed, even
    // via a forged mode='logo_quiz' call (spec §2, server-side enforcement).
    const servedHardcore = await this.redis.get<boolean>(
      `logo:served:hardcore:${userId}:${questionId}`,
    );
    if (servedHardcore) {
      throw new ForbiddenException('powers_disabled_in_hardcore');
    }

    const markKey = this.markKey(userId, questionId);
    const existing = await this.redis.get<{
      powers: string[];
      revealed?: Array<{ index: number; char: string }>;
    }>(markKey);
    if (existing?.revealed) {
      return {
        power: 'letter_reveal',
        charges: -1,
        revealed: existing.revealed,
      };
    }

    const { data, error } = await this.supabase.client
      .from('question_pool')
      .select('question')
      .eq('id', questionId)
      .maybeSingle();
    if (error || !data) throw new NotFoundException('question_not_found');
    const answer = ((data.question as { correct_answer?: string })
      ?.correct_answer ?? '') as string;
    if (answer.length < 2) throw new BadRequestException('power_not_applicable');

    const charges = await this.consume(userId, 'letter_reveal');
    // Reveal the first letter plus one random non-space inner letter.
    const revealed: Array<{ index: number; char: string }> = [
      { index: 0, char: answer[0] },
    ];
    const innerIdxs = [...answer.matchAll(/\S/g)]
      .map((m) => m.index ?? 0)
      .filter((i) => i > 0);
    if (innerIdxs.length > 0) {
      const pick = innerIdxs[Math.floor(Math.random() * innerIdxs.length)];
      revealed.push({ index: pick, char: answer[pick] });
    }
    await this.redis.set(
      markKey,
      { powers: [...(existing?.powers ?? []), 'letter_reveal'], revealed },
      POWER_MARK_TTL_SEC,
    );
    return { power: 'letter_reveal', charges, revealed };
  }

  /**
   * Pop the per-question power marker for the per-answer audit trail — called
   * by the mode services at answer commit (elo_history.power_used). Read+del
   * so a marker is recorded on at most one answer.
   */
  async takeAnswerPowers(
    userId: string,
    questionId: string | null | undefined,
  ): Promise<string[] | null> {
    if (!questionId) return null;
    const key = this.markKey(userId, questionId);
    const mark = await this.redis.get<{ powers: string[] }>(key);
    if (!mark?.powers?.length) return null;
    await this.redis.del(key);
    return mark.powers;
  }

  /**
   * Session-completion Points drip (+QUIZ_DRIP_POINTS, capped/day, idempotent
   * per session) — doubled and the flag consumed when double_points is armed
   * for the mode. Fire-and-forget from the mode services' endSession.
   */
  async grantSessionDrip(
    userId: string,
    sessionRef: string,
    mode: 'solo' | 'logo_quiz',
  ): Promise<{ granted: boolean; amount?: number; doubled?: boolean }> {
    const key = this.doubleKey(userId, mode);
    const doubled = (await this.redis.get<boolean>(key)) === true;
    if (doubled) await this.redis.del(key);
    const amount = QUIZ_DRIP_POINTS * (doubled ? 2 : 1);

    const { data, error } = await this.supabase.client.rpc('grant_quiz_drip', {
      p_user_id: userId,
      p_session_ref: sessionRef,
      p_amount: amount,
      p_daily_cap: QUIZ_DRIP_DAILY_CAP,
    });
    if (error) {
      this.logger.warn(`grant_quiz_drip failed: ${error.message}`);
      return { granted: false };
    }
    const result = (data ?? {}) as { granted?: boolean; amount?: number };
    return {
      granted: result.granted === true,
      amount: result.amount,
      doubled,
    };
  }
}
