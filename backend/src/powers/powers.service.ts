import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { SupabaseService } from '../supabase/supabase.service';
import { RedisService } from '../redis/redis.service';
import {
  DOUBLE_ARM_SOLO_TTL_SEC,
  POWER_CATALOG,
  POWER_MARK_TTL_SEC,
  PowerKey,
  QUIZ_DRIP_DAILY_CAP,
  QUIZ_DRIP_POINTS,
} from './powers.constants';

/** A claimed-but-not-yet-paid effect slot (claim → pay → publish). */
interface PendingClaim {
  pending: true;
  claimedAt: number;
}

/** What an effect field holds mid-flight: the pending sentinel or the effect. */
type PendingOrEffect<E> = PendingClaim | E;

/** A pending claim older than this belongs to a crashed winner — reclaimable. */
const PENDING_CLAIM_STALE_MS = 15_000;

/** 'solo' means solo NORMAL (the ±Score mode). Both hardcore modes exist only
 *  to be rejected — hardcore is the powers-free tier, server-enforced.
 *  'duel'/'duel_logo' are driven by DuelService, which owns the per-duel caps
 *  and the CAS arbitration; they never reach usePower's generic dispatch. */
export type PowerMode =
  | 'solo'
  | 'solo_hardcore'
  | 'logo_quiz'
  | 'logo_quiz_hardcore'
  | 'duel'
  | 'duel_logo';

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

  /**
   * Per-question power marker — a Redis HASH (v2; the v1 JSON-blob format
   * forced read-modify-write, letting concurrent 50/50 + letter_reveal clobber
   * each other's audit entry). Fields:
   *   • `p:<power>`  — power used on this answer (audit trail; popped by
   *     takeAnswerPowers into elo_history.power_used)
   *   • `fx:fifty_fifty` / `fx:letter_reveal` — the stored effect payload;
   *     written with HSETNX so it doubles as the first-writer-wins claim that
   *     makes a double-tap consume exactly one charge.
   * The `:v2:` segment keeps the hash commands off any still-live v1 string
   * keys during the deploy window (WRONGTYPE); v1 marks expire within
   * POWER_MARK_TTL_SEC and are simply not migrated.
   */
  private markKey(userId: string, questionId: string): string {
    return `power:mark:v2:${userId}:${questionId}`;
  }
  private doubleKey(userId: string, mode: string): string {
    return `power:2x:${userId}:${mode}`;
  }
  private soloHardcoreServedKey(userId: string, questionId: string): string {
    return `solo:served:hardcore:${userId}:${questionId}`;
  }

  /**
   * Serve-time sidecar for solo-hardcore questions — the solo analog of the
   * logo `logo:served:hardcore:*` laundering guard. The usePower mode param is
   * client-said, so a question served into a hardcore run must be blocked in
   * the per-question powers themselves, even via a forged mode='solo' call.
   * Called by SoloService when a hardcore session serves a question.
   */
  async markServedHardcoreSolo(
    userId: string,
    questionId: string,
  ): Promise<void> {
    await this.redis.set(
      this.soloHardcoreServedKey(userId, questionId),
      true,
      POWER_MARK_TTL_SEC,
    );
  }

  /**
   * Solo normal's 2x fire: if an arm is pending, atomically claim it and
   * report fired. The charge was already reserved at arm time (consume-on-arm
   * is the reservation — founder ruling: the player never loses an unfired 2x,
   * which the long arm TTL delivers by carrying the arm to the next session).
   *
   * MUST be a single atomic op: startSession mints session ids freely, so a
   * user can hold N concurrent normal sessions and fire an answer in each in
   * parallel. A get-then-del would let all N read the same arm and each double
   * its own answer AND its own session drip (distinct drip idempotency keys) —
   * one reserved charge paying out N times.
   */
  async fireDoubleIfArmed(userId: string): Promise<boolean> {
    return (
      (await this.redis.getDel<boolean>(this.doubleKey(userId, 'solo'))) === true
    );
  }

  /** Read-only peek at the solo 2x arm — never consumes it. Used to hydrate
   *  the client's armed banner at session start (an unfired arm carries over
   *  from a previous session). */
  async isDoubleArmed(userId: string): Promise<boolean> {
    return (await this.redis.get<boolean>(this.doubleKey(userId, 'solo'))) === true;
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
    if (mode === 'logo_quiz_hardcore' || mode === 'solo_hardcore') {
      throw new ForbiddenException('powers_disabled_in_hardcore');
    }
    // Duel powers are driven by DuelService (per-duel caps, CAS arbitration
    // and refunds all live there) — they must not come through this generic
    // per-question path, which has no notion of a duel row.
    if (mode === 'duel' || mode === 'duel_logo') {
      throw new BadRequestException('use_duel_power_endpoint');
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

  /**
   * Consume one charge for a duel power. Public because DuelService owns the
   * duel rules (per-duel caps, CAS arbitration, refunds) and can't go through
   * usePower's generic per-question dispatch. Validates the catalog + mode
   * allowlist exactly as usePower does, so "no 50/50 in duels" and
   * "letter_reveal in logo duels only" stay expressed as catalog data.
   */
  async consumeForDuel(
    userId: string,
    power: PowerKey,
    mode: 'duel' | 'duel_logo',
  ): Promise<number> {
    const def = POWER_CATALOG[power];
    if (!def) throw new BadRequestException('unknown_power');
    if (!def.available) throw new BadRequestException('power_not_available');
    if (!def.modes.includes(mode)) {
      throw new BadRequestException('power_not_allowed_in_mode');
    }
    return this.consume(userId, power);
  }

  /**
   * Return one charge. Idempotent on `ref` — a retried response or a
   * double-fired auto-release must never mint charges. Refunds are always
   * +1 CHARGE, never +N Points: a Points refund would turn a duel action into
   * a currency faucet (a 60-pt mint per failed skip).
   */
  async refundCharge(
    userId: string,
    power: PowerKey,
    ref: string,
  ): Promise<number | null> {
    const { data, error } = await this.supabase.client.rpc(
      'refund_power_charge',
      { p_user_id: userId, p_power: power, p_ref: ref },
    );
    if (error) {
      // Never fail the caller's gameplay path on a refund hiccup — log loud so
      // charge drift is visible.
      this.logger.error(
        `refund_power_charge failed (user=${userId} power=${power} ref=${ref}): ${error.message}`,
      );
      return null;
    }
    const result = (data ?? {}) as { success?: boolean; charges?: number };
    return result.success ? (result.charges ?? 0) : null;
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
    // Solo (normal): the consume below is a RESERVATION — the arm persists
    // (long TTL) until it fires on the next correct answer, whichever session
    // that lands in, so an unfired 2x is never lost to a session ending
    // (founder ruling, advisory §1). Logo keeps the one-game flag semantics.
    const ttl =
      mode === 'solo' ? DOUBLE_ARM_SOLO_TTL_SEC : POWER_MARK_TTL_SEC;
    // Fast path: already armed → no second charge. Advisory only — the
    // SET NX below is the arbiter.
    if ((await this.redis.get<boolean>(key)) === true) {
      return { power: 'double_points', charges: -1, doubleActive: true };
    }
    // PAY BEFORE PUBLISH (adversarial-sweep fix, PR #374 finding 5): the old
    // arm-then-pay order made the arm visible while the charge consume was
    // still in flight — a zero-charge user racing a correct answer could fire
    // an arm whose payment then failed, and the unfenced rollback DEL could
    // delete a successor's PAID arm. Consuming first closes both: an arm only
    // ever exists already-paid-for, and a losing racer refunds its charge
    // instead of deleting anything. (Crash between consume and SET NX burns
    // one charge without arming — rare, bounded, favors the house.)
    const charges = await this.consume(userId, 'double_points');
    const won = await this.redis.setNX(key, true, ttl);
    if (!won) {
      // Another tap armed between the fast-path read and here — return the
      // charge (refund failures log loud and never break gameplay).
      await this.refundCharge(
        userId,
        'double_points',
        `arm-lost:${randomUUID()}`,
      );
      return { power: 'double_points', charges: -1, doubleActive: true };
    }
    return { power: 'double_points', charges, doubleActive: true };
  }

  private async useFiftyFifty(
    userId: string,
    questionId?: string,
  ): Promise<UsePowerResult> {
    if (!questionId) throw new BadRequestException('question_id_required');

    // Hardcore laundering guard (solo flavor): 50/50 on a free-text hardcore
    // question would collapse it to pick-one-of-two — the exact vector the
    // logo sidecar closes. The mode param is client-said; the serve-time
    // marker is not.
    const servedHardcoreSolo = await this.redis.get<boolean>(
      this.soloHardcoreServedKey(userId, questionId),
    );
    if (servedHardcoreSolo) {
      throw new ForbiddenException('powers_disabled_in_hardcore');
    }

    const markKey = this.markKey(userId, questionId);
    const stored = await this.redis.hGet<{
      removed: string[];
      choices: string[];
    }>(markKey, 'fx:fifty_fifty');
    if (stored?.removed) {
      // Idempotent re-fetch for the same question — no extra charge.
      return {
        power: 'fifty_fifty',
        charges: -1,
        removed: stored.removed,
        choices: stored.choices,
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

    // Remove 2 of the 3 wrong options at random; the survivor keeps the
    // question honest (correct + one wrong remain). MC hosts hide `removed`;
    // typed-answer hosts (solo has NO on-screen options) render `choices` —
    // the two standing candidates, shuffled — as a pick-one UI instead.
    const shuffled = [...wrong].sort(() => Math.random() - 0.5);
    const removed = shuffled.slice(0, 2);
    const choices = [correct, shuffled[2]].sort(() => Math.random() - 0.5);

    // Claim → PAY → publish (adversarial-sweep fix, PR #374 finding 4): the
    // old code stored the finished effect at claim time, so a concurrent
    // loser could read and use it while the winner's charge consume was still
    // in flight — a zero-charge user racing two taps got an unpaid, unaudited
    // assist. The claim is now a pending sentinel; the effect is published
    // only after payment succeeds, and losers get a clean retry.
    const won = await this.redis.hSetNX(
      markKey,
      'fx:fifty_fifty',
      this.pendingClaim(),
      POWER_MARK_TTL_SEC,
    );
    if (!won) {
      const winner = await this.redis.hGet<PendingOrEffect<{
        removed: string[];
        choices: string[];
      }>>(markKey, 'fx:fifty_fifty');
      if (winner && 'removed' in winner && winner.removed) {
        return {
          power: 'fifty_fifty',
          charges: -1,
          removed: winner.removed,
          choices: winner.choices,
        };
      }
      // Winner is mid-payment (pending) or rolled back (vanished). Clear a
      // stale pending from a crashed winner so the power is not dead for the
      // whole 30-min mark TTL, then let the client retry.
      await this.clearStalePending(markKey, 'fx:fifty_fifty', winner);
      throw new ConflictException({ error: 'power_conflict_retry' });
    }

    let charges: number;
    try {
      charges = await this.consume(userId, 'fifty_fifty');
    } catch (err) {
      // Free our own pending claim (nobody else can publish while it exists,
      // so this can never delete a paid effect). Best-effort — an unfreed
      // claim is recovered by clearStalePending or expires with the TTL.
      try {
        await this.redis.hDel(markKey, 'fx:fifty_fifty');
      } catch {
        /* TTL cleans up */
      }
      throw err;
    }
    // Publish AFTER payment: overwrite our pending sentinel with the effect.
    await this.redis.hSet(
      markKey,
      'fx:fifty_fifty',
      { removed, choices },
      POWER_MARK_TTL_SEC,
    );
    // Audit flag for takeAnswerPowers — field-granular, so a concurrent
    // letter_reveal on the same question can't clobber it.
    await this.redis.hSetNX(markKey, 'p:fifty_fifty', true, POWER_MARK_TTL_SEC);
    return { power: 'fifty_fifty', charges, removed, choices };
  }

  private async useLetterReveal(
    userId: string,
    questionId?: string,
  ): Promise<UsePowerResult> {
    if (!questionId) throw new BadRequestException('question_id_required');

    // Hardcore laundering guard: the mode param is client-said, so also check
    // the serve-time sidecars — a question served into a hardcore run (logo OR
    // solo) can never be letter-revealed, even via a forged mode='logo_quiz'
    // call (spec §2, server-side enforcement).
    const [servedHardcoreLogo, servedHardcoreSolo] = await Promise.all([
      this.redis.get<boolean>(`logo:served:hardcore:${userId}:${questionId}`),
      this.redis.get<boolean>(this.soloHardcoreServedKey(userId, questionId)),
    ]);
    if (servedHardcoreLogo || servedHardcoreSolo) {
      throw new ForbiddenException('powers_disabled_in_hardcore');
    }

    const markKey = this.markKey(userId, questionId);
    const stored = await this.redis.hGet<{
      revealed: Array<{ index: number; char: string }>;
    }>(markKey, 'fx:letter_reveal');
    if (stored?.revealed) {
      return {
        power: 'letter_reveal',
        charges: -1,
        revealed: stored.revealed,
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

    // Same claim → PAY → publish dance as fifty_fifty (see there for the why).
    const won = await this.redis.hSetNX(
      markKey,
      'fx:letter_reveal',
      this.pendingClaim(),
      POWER_MARK_TTL_SEC,
    );
    if (!won) {
      const winner = await this.redis.hGet<PendingOrEffect<{
        revealed: Array<{ index: number; char: string }>;
      }>>(markKey, 'fx:letter_reveal');
      if (winner && 'revealed' in winner && winner.revealed) {
        return {
          power: 'letter_reveal',
          charges: -1,
          revealed: winner.revealed,
        };
      }
      await this.clearStalePending(markKey, 'fx:letter_reveal', winner);
      throw new ConflictException({ error: 'power_conflict_retry' });
    }

    let charges: number;
    try {
      charges = await this.consume(userId, 'letter_reveal');
    } catch (err) {
      try {
        await this.redis.hDel(markKey, 'fx:letter_reveal');
      } catch {
        /* TTL cleans up */
      }
      throw err;
    }
    // Publish AFTER payment: overwrite our pending sentinel with the effect.
    await this.redis.hSet(
      markKey,
      'fx:letter_reveal',
      { revealed },
      POWER_MARK_TTL_SEC,
    );
    await this.redis.hSetNX(
      markKey,
      'p:letter_reveal',
      true,
      POWER_MARK_TTL_SEC,
    );
    return { power: 'letter_reveal', charges, revealed };
  }

  // ── Pending-claim helpers (claim → pay → publish) ─────────────────────────

  private pendingClaim(): PendingClaim {
    return { pending: true, claimedAt: Date.now() };
  }

  /**
   * A pending claim older than PENDING_CLAIM_STALE_MS belongs to a winner
   * that crashed between claim and publish — delete it so the next retry can
   * claim fresh instead of the power being dead for the whole mark TTL.
   * hSetNX re-arbitrates if two readers clear the same stale claim.
   */
  private async clearStalePending(
    markKey: string,
    field: string,
    value: unknown,
  ): Promise<void> {
    const pending = value as PendingClaim | undefined;
    if (
      pending?.pending === true &&
      Date.now() - (pending.claimedAt ?? 0) > PENDING_CLAIM_STALE_MS
    ) {
      try {
        await this.redis.hDel(markKey, field);
      } catch {
        /* TTL cleans up */
      }
    }
  }

  /**
   * Mark an answer as ASSISTED from outside the generic dispatch (the duel
   * path applies its own effects but must still land in the audit trail).
   * Writes the same marker takeAnswerPowers pops, so an assisted correct
   * answer is excluded from the anomaly flagger's unassisted-accuracy window
   * exactly as it is in solo/logo.
   */
  async markAnswerPower(
    userId: string,
    questionId: string,
    power: PowerKey,
  ): Promise<void> {
    // One field per power: HSETNX both dedups (the old includes() check) and
    // stays atomic under concurrent markers for the same question — the old
    // whole-blob read-modify-write let two racers each write a one-power blob,
    // silently dropping the other's entry from the audit trail.
    await this.redis.hSetNX(
      this.markKey(userId, questionId),
      `p:${power}`,
      true,
      POWER_MARK_TTL_SEC,
    );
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
    // Atomic claim — a get-then-del would let two concurrent commits for the
    // same question both record the marker (audited twice, on two answers).
    const mark = await this.redis.hGetAllDel(this.markKey(userId, questionId));
    if (!mark) return null;
    const powers = Object.keys(mark)
      .filter((field) => field.startsWith('p:'))
      .map((field) => field.slice(2));
    return powers.length > 0 ? powers : null;
  }

  /**
   * Session-completion Points drip (capped/day in SQL — the cap pool is shared
   * across all modes — idempotent per session). Fire-and-forget from the mode
   * services' endSession.
   *
   * Doubling semantics differ by mode:
   *   • logo_quiz — legacy one-game flag: armed → doubled + flag consumed here.
   *   • solo (normal) — the caller passes `doubled` explicitly (true only when
   *     the 2x actually FIRED on a correct answer this session); the arm key is
   *     never consumed here since an unfired arm carries to the next session.
   *   • solo_hardcore — richer base amount, never doubled (no powers exist).
   */
  async grantSessionDrip(
    userId: string,
    sessionRef: string,
    mode: 'solo' | 'logo_quiz' | 'solo_hardcore',
    opts?: { amount?: number; doubled?: boolean },
  ): Promise<{ granted: boolean; amount?: number; doubled?: boolean }> {
    let doubled: boolean;
    if (opts?.doubled !== undefined || mode === 'solo_hardcore') {
      doubled = opts?.doubled === true && mode !== 'solo_hardcore';
    } else {
      // Legacy logo_quiz path: atomic claim so two concurrent sessions can't
      // both consume the same one-game arm and both double their drip.
      doubled =
        (await this.redis.getDel<boolean>(this.doubleKey(userId, mode))) === true;
    }
    const amount = (opts?.amount ?? QUIZ_DRIP_POINTS) * (doubled ? 2 : 1);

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
