import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { POINTS_VALUES } from '../stepovr/stepovr.constants';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionPoolService } from '../questions/question-pool.service';
import { AnswerValidator } from '../questions/validators/answer.validator';
import { GeneratedQuestion } from '../questions/question.types';
import {
  CreateDuelDto,
  JoinDuelByCodeDto,
  JoinQueueDto,
  DuelAnswerDto,
  DuelPublicView,
  DuelPublicQuestion,
  DuelAnswerResult,
  DuelGameSummary,
  DuelGameRow,
  DuelQuestionResult,
  DuelGameType,
  DuelPowerResult,
} from './duel.types';
import { PowersService } from '../powers/powers.service';
import {
  POWER_CATALOG,
  POWER_MARK_TTL_SEC,
  PowerKey,
} from '../powers/powers.constants';
import { FeatureFlagsService } from '../config/feature-flags.service';
import { AnomalyFlagService } from '../common/anti-cheat/anomaly-flag.service';
import { LogoQuizService } from '../logo-quiz/logo-quiz.service';
import { AchievementsService } from '../achievements/achievements.service';
import { NotificationsService } from '../notifications/notifications.service';
import { XpService } from '../xp/xp.service';
import { XP_VALUES } from '../xp/xp.constants';
import { RedisService } from '../redis/redis.service';

/**
 * Per-duel, per-role power bookkeeping stored on duel_games.power_state
 * (Monetization v3 Phase 2). It lives on the row rather than in Redis for two
 * reasons: the opponent's "2x armed" badge rides the existing realtime
 * publication for free, and a duel arm can never collide with the solo 2x
 * Redis key (one charge must not be armable in two contexts).
 *
 * The counters count ATTEMPTS, not successes — a skip that loses the CAS race
 * refunds the charge but still burns the attempt, so the per-duel cap can't be
 * farmed by spamming requests until one lands at the perfect denial moment.
 */
export interface DuelRolePowerState {
  armed2x?: boolean;
  skips?: number;
  doubles?: number;
  reveals?: number;
}
export type DuelPowerState = Record<'host' | 'guest', DuelRolePowerState>;

export function normalizePowerState(raw: unknown): DuelPowerState {
  const obj = (raw ?? {}) as Partial<DuelPowerState>;
  return {
    host: obj.host ?? {},
    guest: obj.guest ?? {},
  };
}

/** Attempt-counter field backing each power's per-duel cap. */
const POWER_ATTEMPT_FIELD: Record<string, keyof DuelRolePowerState> = {
  skip: 'skips',
  double_points: 'doubles',
  letter_reveal: 'reveals',
};

/** First to WIN_TARGET correct answers wins the duel */
export const WIN_TARGET = 5;
/** Questions pre-drawn at creation to avoid mid-game latency */
const PREFETCH_COUNT = 30;
/** Game ends after this many questions regardless of score (AFK safety valve) */
export const MAX_QUESTIONS = 10;
/** Match-found tap-to-enter window. Plan decision 1B/OV2. */
export const RESERVATION_WINDOW_MS = 10_000;
/** ELO penalty for a reservation no-show (plan decision OV1=B). */
const FORFEIT_ELO_PENALTY = 5;
/** Per-question deadline window — server-authoritative timer. Frontend
 *  derives `deadline = questionStartedAt + QUESTION_TIME_MS` and ticks
 *  against `serverNow + serverClockOffsetMs`. */
export const QUESTION_TIME_MS = 30_000;

/**
 * Columns fetched for slim (`?omit_deck=1`) reads — everything toPublicView
 * needs EXCEPT the PREFETCH_COUNT-question `questions` deck and the
 * `pool_question_ids` draw bookkeeping. Both are immutable after creation and
 * dominate the row's bytes (W1 measured the full row at ~16 KB plain per poll
 * tick), so re-downloading them from Supabase on every duel poll is pure
 * waste. Slim rows therefore lack `row.questions`; toPublicView must never
 * read it when omitDeck is set.
 */
const SLIM_GAME_COLUMNS = [
  'id',
  'invite_code',
  'host_id',
  'guest_id',
  'status',
  'current_question_index',
  'current_question_answered_by',
  'host_ready',
  'guest_ready',
  'scores',
  'question_results',
  'question_started_at',
  'game_type',
  'power_state',
  'reserved_at',
  'host_accepted_at',
  'guest_accepted_at',
  'abandoned_by',
  'host_elo_before',
  'host_elo_after',
  'guest_elo_before',
  'guest_elo_after',
  'created_at',
  'updated_at',
].join(', ');

/**
 * TTL of the once-guard key that reserves a player's question-ELO evidence
 * slot. It is a backstop against key accumulation in Redis, NOT the
 * correctness boundary: nothing sweeps status='active' duels, so a key can
 * expire under a still-open question — but an answer submitted that long after
 * the question was served already fails the freshness gate below, so the
 * re-claimable slot can never be spent.
 */
const QELO_GUARD_TTL_SECONDS = 86_400;
/**
 * Max age of an answer — measured against the server-stamped
 * question_started_at — for it to count as question-difficulty evidence. An
 * answer produced long after the question was served was not produced under
 * the timed conditions the difficulty label describes, so it says nothing
 * about how hard the question is.
 *
 * Lower bound (never discard a legitimate answer): the duel question timer is
 * QUESTION_TIME_MS, and the server-side elapsed legitimately overshoots it via
 * mobile latency plus the awaited LLM answerValidator round trip. 3 minutes is
 * 6x the timer — headroom no honest submission reaches.
 *
 * Upper bound (load-bearing): STRICTLY less than POWER_MARK_TTL_SEC, with an
 * order-of-magnitude margin. The power markers takeAnswerPowers pops live for
 * POWER_MARK_TTL_SEC, so keeping the freshness window well inside that TTL
 * guarantees the marker is still alive whenever an answer is young enough to
 * be evidence. That is what makes a power-fed solve submitted after its marker
 * expired impossible rather than merely unlikely: by then the answer is too
 * old to count at all. Enforced below, not just asserted in prose.
 */
export const QELO_MAX_ANSWER_AGE_MS = 180_000;
if (QELO_MAX_ANSWER_AGE_MS >= POWER_MARK_TTL_SEC * 1000) {
  throw new Error(
    'QELO_MAX_ANSWER_AGE_MS must stay strictly under POWER_MARK_TTL_SEC — ' +
      'a freshness window outliving the power markers re-opens unassisted ' +
      'write-back of power-fed answers.',
  );
}

function generateInviteCode(): string {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

@Injectable()
export class DuelService {
  private readonly logger = new Logger(DuelService.name);

  /**
   * In-memory reservation timers — fast-path forfeit at exactly 10s.
   * Lives alongside the @Cron sweep (cleanupStaleReservations) which is the
   * durable belt-and-suspenders path that survives Railway redeploys.
   * Plan decision 1B=B.
   */
  private readonly reservationTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly questionPoolService: QuestionPoolService,
    private readonly answerValidator: AnswerValidator,
    private readonly logoQuizService: LogoQuizService,
    private readonly achievementsService: AchievementsService,
    private readonly notificationsService: NotificationsService,
    private readonly xpService: XpService,
    private readonly redisService: RedisService,
    private readonly powersService: PowersService,
    private readonly featureFlags: FeatureFlagsService,
    private readonly anomalyFlagService: AnomalyFlagService,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  // ── Create / Join ─────────────────────────────────────────────────────────

  async createGame(
    hostId: string,
    dto: CreateDuelDto,
  ): Promise<DuelPublicView> {
    const gameType: DuelGameType = dto.gameType ?? 'standard';

    // Singleton guard: if user already has a waiting invite-code duel of this type, return it
    const { data: existingList } = await this.supabaseService.client
      .from('duel_games')
      .select('*')
      .eq('host_id', hostId)
      .eq('status', 'waiting')
      .eq('game_type', gameType)
      .not('invite_code', 'is', null)
      .is('guest_id', null)
      .order('created_at', { ascending: false })
      .limit(1);

    if (existingList && existingList.length > 0) {
      const row = existingList[0] as DuelGameRow;
      const hostUsername = await this.getUsername(hostId);
      const freePoolCutoff =
        row.game_type === 'logo' ? await this.getLogoPoolCutoff() : null;
      return this.toPublicView(row, hostId, hostUsername, null, freePoolCutoff);
    }

    const questions = await this.drawQuestionsForType(gameType, hostId);
    // Same minimum-deck rule as joinQueue (PR #373 finding 4): a partial
    // draw is recycled, never persisted as a degenerate game.
    if (questions.length < MAX_QUESTIONS) {
      await this.recycleDeck(
        questions.map((q) => q.id),
        'createGame:short-draw',
      );
      throw new BadRequestException(
        'Question pool is empty. Please try again later.',
      );
    }

    const inviteCode = generateInviteCode();
    const poolQuestionIds = questions.map((q) => q.id);

    const { data, error } = await this.supabaseService.client
      .from('duel_games')
      .insert({
        host_id: hostId,
        invite_code: inviteCode,
        questions,
        pool_question_ids: poolQuestionIds,
        status: 'waiting',
        game_type: gameType,
      })
      .select('*')
      .single();

    if (error) {
      // The deck was never persisted — hand it back or it is lost.
      await this.recycleDeck(poolQuestionIds, 'createGame:insert-failed');
      throw new BadRequestException(`Failed to create duel: ${error.message}`);
    }

    // Record drawn questions in host's history (fire-and-forget)
    if (gameType === 'standard') {
      void this.questionPoolService
        .recordBoardHistory(poolQuestionIds, [hostId])
        .catch((err) =>
          this.logger.warn(
            `[createGame] recordBoardHistory failed: ${err?.message}`,
          ),
        );
    }

    const hostUsername = await this.getUsername(hostId);
    const freePoolCutoff =
      gameType === 'logo' ? await this.getLogoPoolCutoff() : null;
    return this.toPublicView(
      data as DuelGameRow,
      hostId,
      hostUsername,
      null,
      freePoolCutoff,
    );
  }

  async joinByCode(
    guestId: string,
    dto: JoinDuelByCodeDto,
  ): Promise<DuelPublicView> {
    const { data: game, error } = await this.supabaseService.client
      .from('duel_games')
      .select('*')
      .eq('invite_code', dto.inviteCode.toUpperCase())
      .single();

    if (error || !game) throw new NotFoundException('Duel not found.');
    const row = game as DuelGameRow;

    if (row.status !== 'waiting')
      throw new ConflictException('This duel is no longer open to join.');
    if (row.host_id === guestId)
      throw new BadRequestException('You cannot join your own duel.');
    if (row.guest_id && row.guest_id !== guestId)
      throw new ConflictException('This duel is already full.');

    // Enforce game_type isolation: the joiner must be in the same mode as the duel
    if (dto.gameType && dto.gameType !== row.game_type) {
      throw new BadRequestException(
        `This invite code is for a ${row.game_type} duel. You are trying to join from ${dto.gameType} mode.`,
      );
    }

    const { data: updated, error: updErr } = await this.supabaseService.client
      .from('duel_games')
      .update({ guest_id: guestId })
      .eq('id', row.id)
      .eq('status', 'waiting')
      .is('guest_id', null)
      .select('*')
      .single();

    if (updErr || !updated)
      throw new ConflictException(
        'Could not join — duel may have just been taken.',
      );

    // Record the questions in the guest's history so they don't see them again in future games
    if ((updated as DuelGameRow).game_type === 'standard') {
      const poolIds = (updated as DuelGameRow).pool_question_ids ?? [];
      void this.questionPoolService
        .recordBoardHistory(poolIds, [guestId])
        .catch((err) =>
          this.logger.warn(
            `[joinByCode] recordBoardHistory failed: ${err?.message}`,
          ),
        );
    }

    const [hostUsername, guestUsername] = await Promise.all([
      this.getUsername(row.host_id),
      this.getUsername(guestId),
    ]);

    const freePoolCutoff =
      (updated as DuelGameRow).game_type === 'logo'
        ? await this.getLogoPoolCutoff()
        : null;
    return this.toPublicView(
      updated as DuelGameRow,
      guestId,
      hostUsername,
      guestUsername,
      freePoolCutoff,
    );
  }

  /**
   * Global singleton guard (S0b=A): one queue per user across ALL game_types.
   * Invite-code waiting games are excluded — they're a separate flow that
   * allows coexistence. Returns the existing game's public view when the user
   * is already queued/playing, null when they're free to matchmake, and
   * throws on a cross-mode conflict.
   *
   * Called twice by joinQueue: once pre-draw (fast path), and again INSIDE
   * the queue lock (adversarial-sweep fix, PR #373 finding 2) — the pre-lock
   * check races concurrent retries from the same user, letting one request
   * reserve a waiting host's game as guest while the other creates a second
   * game as host (the DB's per-role unique indexes don't span roles).
   */
  private async resolveExistingParticipation(
    userId: string,
    gameType: DuelGameType,
  ): Promise<DuelPublicView | null> {
    const { data: existing } = await this.supabaseService.client
      .from('duel_games')
      .select('*')
      .or(`host_id.eq.${userId},guest_id.eq.${userId}`)
      .in('status', ['waiting', 'reserved', 'active'])
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    if (!existing) return null;
    const row = existing as DuelGameRow;
    // Skip invite-code waiting games — user should be able to queue separately.
    const isInviteWaiting =
      row.status === 'waiting' && row.invite_code && !row.guest_id;
    if (isInviteWaiting) return null;

    // Cross-mode rejection (e.g., user is in logo queue, requests standard)
    // surfaces a clear error so the standard-duel rejection toast (Day 4)
    // can show a helpful message instead of a generic 409.
    if (row.game_type !== gameType) {
      const currentMode = row.game_type === 'logo' ? 'Logo Duel' : 'Duel';
      throw new ConflictException(
        `You're already in a ${currentMode} queue. Leave that first to switch modes.`,
      );
    }
    const [hostUsername, guestUsername] = await Promise.all([
      this.getUsername(row.host_id),
      row.guest_id ? this.getUsername(row.guest_id) : Promise.resolve(null),
    ]);
    const freePoolCutoff =
      row.game_type === 'logo' ? await this.getLogoPoolCutoff() : null;
    return this.toPublicView(
      row,
      userId,
      hostUsername,
      guestUsername,
      freePoolCutoff,
    );
  }

  /**
   * Awaited return-to-pool with one retry. NOT fire-and-forget: draw_duel_board
   * commits used=true before matchmaking has any durable record of the deck,
   * so a dropped recycle permanently burns pool stock — enough of them and the
   * cursor reports false pool exhaustion (the launch-risk failure mode from
   * the DB load test). A deck that still fails after the retry is logged at
   * ERROR with its ids so it can be restored by hand.
   */
  private async recycleDeck(ids: string[], context: string): Promise<void> {
    const poolIds = ids.filter(Boolean);
    if (poolIds.length === 0) return;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await this.questionPoolService.returnUnansweredToPool(poolIds);
        return;
      } catch (err) {
        if (attempt === 2) {
          this.logger.error(
            `[recycleDeck:${context}] deck NOT returned after retry — ids permanently consumed unless restored: ${poolIds.join(',')} (${(err as Error)?.message})`,
          );
        }
      }
    }
  }

  async joinQueue(userId: string, dto?: JoinQueueDto): Promise<DuelPublicView> {
    const gameType: DuelGameType = dto?.gameType ?? 'standard';

    const existingView = await this.resolveExistingParticipation(
      userId,
      gameType,
    );
    if (existingView) return existingView;

    // Draw the question deck BEFORE taking the queue lock (W0.3). The draw is
    // the slow part of this method; holding the lock across it is what let the
    // 5s TTL expire mid-draw under load and reopen the double-match race. If
    // we end up claiming an existing waiting game instead of creating one, the
    // pre-drawn deck goes back to the pool below. An empty draw is NOT fatal
    // yet — a guest can still claim a waiting host's game (which already has
    // its deck); only the create-own path needs questions.
    const questions = await this.drawQuestionsForType(gameType, userId);

    // Serialise the search-then-create critical section per game-type. Without
    // this, two players hitting "Random Opponent" within ~50ms both saw an
    // empty queue, both inserted waiting rows, and both got stuck on the
    // searching-for-opponent screen because nothing pairs two waiting hosts.
    // The lock holds ONLY for the candidate scan + claim/insert (the draw
    // already happened above), and it is fenced: release is a compare-and-
    // delete on a per-acquire token, so a holder whose TTL expired can no
    // longer delete the next holder's lock.
    const lockKey = `duel:queue:${gameType}`;
    // 10s: the locked section is only the candidate scan + claim/insert (the
    // draw already happened above), so the TTL is pure headroom — a short TTL
    // under load was exactly what reopened the double-match race.
    const lockTtlSeconds = 10;
    const lockWaitMaxMs = 3000;
    const lockPollIntervalMs = 50;
    let lockToken: string | null = null;
    const lockDeadline = Date.now() + lockWaitMaxMs;
    while (Date.now() < lockDeadline) {
      try {
        lockToken = await this.acquireFencedLock(lockKey, lockTtlSeconds);
      } catch (e) {
        this.logger.warn(
          `[joinQueue] lock acquire failed: ${(e as Error).message}`,
        );
        break;
      }
      if (lockToken) break;
      await new Promise((r) => setTimeout(r, lockPollIntervalMs));
    }

    // FAIL CLOSED (adversarial-sweep fix, PR #373 finding 1): entering the
    // search/create section without the lock is how two callers both saw an
    // empty queue and both inserted waiting rows — the lock was a "safe
    // unlock", not a fence. No token → no matchmaking; the pre-drawn deck
    // goes back to the pool and the client retries a moment later.
    if (!lockToken) {
      await this.recycleDeck(
        questions.map((q) => q.id),
        'joinQueue:locked-out',
      );
      throw new ServiceUnavailableException({
        error: 'matchmaking_busy',
        message: 'Matchmaking is busy — try again in a moment.',
      });
    }

    try {
      // Singleton re-check UNDER the lock — see resolveExistingParticipation.
      // Two concurrent joinQueue calls from one user serialize here; whichever
      // ran second now sees the first one's game instead of double-entering
      // the queue in a second role.
      const reentry = await this.resolveExistingParticipation(userId, gameType);
      if (reentry) {
        await this.recycleDeck(
          questions.map((q) => q.id),
          'joinQueue:reentry',
        );
        return reentry;
      }

      // Look for an open waiting queue game (no invite code) OF THIS TYPE created by someone else
      const { data: candidates } = await this.supabaseService.client
        .from('duel_games')
        .select('*')
        .eq('status', 'waiting')
        .eq('game_type', gameType)
        .is('guest_id', null)
        .is('invite_code', null)
        .neq('host_id', userId)
        .order('created_at', { ascending: true })
        .limit(1);

      if (candidates && candidates.length > 0) {
        const candidate = candidates[0] as DuelGameRow;
        // CAS update: transition waiting → reserved AND set guest_id atomically.
        // Old behavior just set guest_id; new behavior also flips status and
        // stamps reserved_at so the 10s tap-to-enter window starts now.
        const reservedAt = new Date().toISOString();
        const { data: joined, error } = await this.supabaseService.client
          .from('duel_games')
          .update({
            guest_id: userId,
            status: 'reserved',
            reserved_at: reservedAt,
            host_accepted_at: null,
            guest_accepted_at: null,
          })
          .eq('id', candidate.id)
          .eq('status', 'waiting')
          .is('guest_id', null)
          .select('*')
          .single();

        if (!error && joined) {
          const joinedRow = joined as DuelGameRow;
          // We claimed the host's game, so the deck we pre-drew above is
          // unused — hand it back to the pool for future draws.
          await this.recycleDeck(
            questions.map((q) => q.id),
            'joinQueue:guest-claim',
          );
          // Record questions in guest's history (board was drawn by host)
          if (gameType === 'standard') {
            const joinedPoolIds = candidate.pool_question_ids ?? [];
            void this.questionPoolService
              .recordBoardHistory(joinedPoolIds, [userId])
              .catch((err) =>
                this.logger.warn(
                  `[joinQueue] recordBoardHistory failed: ${err?.message}`,
                ),
              );
          }
          // Schedule the in-memory forfeit timer. Cron sweep is the durable
          // backup if this process dies before firing.
          this.scheduleReservationTimeout(joinedRow.id);
          // Fire push notifications to BOTH players so backgrounded users see
          // the match-found prompt before the 10s window closes (plan OV3).
          void this.sendReservationPush(joinedRow).catch((err) =>
            this.logger.warn(
              `[joinQueue] reservation push failed: ${err?.message}`,
            ),
          );
          const [hostUsername, guestUsername] = await Promise.all([
            this.getUsername(joinedRow.host_id),
            this.getUsername(userId),
          ]);
          const freePoolCutoff =
            joinedRow.game_type === 'logo'
              ? await this.getLogoPoolCutoff()
              : null;
          return this.toPublicView(
            joinedRow,
            userId,
            hostUsername,
            guestUsername,
            freePoolCutoff,
          );
        }
        // Race condition — someone else grabbed it; fall through to create own
      }

      // No open games — create one without an invite code (queue marker),
      // using the deck pre-drawn before the lock. A partial SKIP LOCKED draw
      // must not persist as a playable game (adversarial-sweep fix, PR #373
      // finding 4): below MAX_QUESTIONS the duel degenerates, so hand the
      // partial deck back and report the pool empty instead.
      if (questions.length < MAX_QUESTIONS) {
        await this.recycleDeck(
          questions.map((q) => q.id),
          'joinQueue:short-draw',
        );
        throw new BadRequestException(
          'Question pool is empty. Please try again later.',
        );
      }
      const { data, error } = await this.supabaseService.client
        .from('duel_games')
        .insert({
          host_id: userId,
          invite_code: null,
          questions,
          pool_question_ids: questions.map((q) => q.id),
          status: 'waiting',
          game_type: gameType,
        })
        .select('*')
        .single();

      if (error || !data) {
        // The deck was never persisted — hand it back or it is lost.
        await this.recycleDeck(
          questions.map((q) => q.id),
          'joinQueue:insert-failed',
        );
        throw new BadRequestException('Failed to join queue.');
      }
      if (gameType === 'standard') {
        void this.questionPoolService
          .recordBoardHistory(
            questions.map((q) => q.id),
            [userId],
          )
          .catch((err) =>
            this.logger.warn(
              `[joinQueue] recordBoardHistory failed: ${err?.message}`,
            ),
          );
      }
      const hostUsername = await this.getUsername(userId);
      const freePoolCutoff =
        gameType === 'logo' ? await this.getLogoPoolCutoff() : null;
      return this.toPublicView(
        data as DuelGameRow,
        userId,
        hostUsername,
        null,
        freePoolCutoff,
      );
    } finally {
      if (lockToken) {
        try {
          await this.releaseFencedLock(lockKey, lockToken);
        } catch (e) {
          this.logger.warn(
            `[joinQueue] lock release failed: ${(e as Error).message}`,
          );
        }
      }
    }
  }

  // ── Fenced queue lock ──────────────────────────────────────────────────────
  //
  // Local to DuelService for now: a parallel branch is adding shared token
  // helpers to RedisService, and touching redis.service.ts here would
  // conflict. TODO(w0.3-followup): dedupe onto the shared helpers once merged.

  /**
   * Compare-and-delete release. A bare DEL let a holder whose TTL expired
   * mid-section delete the NEXT holder's lock — exactly the double-match race
   * the lock exists to prevent. Same single-round-trip Lua pattern as
   * RedisService.getDel.
   */
  private static readonly RELEASE_IF_TOKEN_MATCHES_LUA =
    "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";

  /** SET NX with a per-acquire token; the token is the proof of ownership. */
  private async acquireFencedLock(
    lockKey: string,
    ttlSeconds: number,
  ): Promise<string | null> {
    const token = randomUUID();
    const result = await this.redisService.client.set(
      lockKey,
      token,
      'EX',
      ttlSeconds,
      'NX',
    );
    return result === 'OK' ? token : null;
  }

  private async releaseFencedLock(
    lockKey: string,
    token: string,
  ): Promise<void> {
    await this.redisService.client.eval(
      DuelService.RELEASE_IF_TOKEN_MATCHES_LUA,
      1,
      lockKey,
      token,
    );
  }

  // ── Reservation acceptance (10s tap-to-enter window) ──────────────────────

  /**
   * Player explicitly accepts a match-found reservation.
   *
   * Flow:
   *   - 404 if game doesn't exist or user not a participant
   *   - 409 if game is not in 'reserved' status (already accepted/expired)
   *   - 200 idempotent if user already accepted (no-op)
   *   - On the FIRST acceptance: stamp host_accepted_at OR guest_accepted_at
   *   - On the SECOND acceptance: BOTH timestamps set → flip to 'active' AND
   *     mark both ready (acceptance IS the ready-up for queue-matched games),
   *     stamp question_started_at, cancel the in-memory forfeit timer
   *
   * Plan decisions: 1A (two timestamp columns), 1B (CAS guard), OV2 (symmetric).
   */
  async acceptGame(userId: string, gameId: string): Promise<DuelPublicView> {
    const row = await this.fetchGame(gameId, userId);

    if (row.status !== 'reserved') {
      throw new ConflictException('Match is no longer reserved.');
    }

    const role: 'host' | 'guest' = row.host_id === userId ? 'host' : 'guest';
    const myAcceptedAt =
      role === 'host' ? row.host_accepted_at : row.guest_accepted_at;
    const otherAcceptedAt =
      role === 'host' ? row.guest_accepted_at : row.host_accepted_at;

    // Idempotent: already accepted, return current view.
    if (myAcceptedAt) {
      const [hostUsername, guestUsername] = await Promise.all([
        this.getUsername(row.host_id),
        row.guest_id ? this.getUsername(row.guest_id) : Promise.resolve(null),
      ]);
      const freePoolCutoff =
        row.game_type === 'logo' ? await this.getLogoPoolCutoff() : null;
      return this.toPublicView(
        row,
        userId,
        hostUsername,
        guestUsername,
        freePoolCutoff,
      );
    }

    const now = new Date().toISOString();
    const bothAcceptingNow = !!otherAcceptedAt;
    const updates: Partial<DuelGameRow> =
      role === 'host' ? { host_accepted_at: now } : { guest_accepted_at: now };

    if (bothAcceptingNow) {
      // Second player accepting flips the game live. Acceptance acts as the
      // ready-up for queue-matched games — no separate markReady call needed.
      Object.assign(updates, {
        status: 'active' as const,
        host_ready: true,
        guest_ready: true,
        question_started_at: now,
      });
    }

    // CAS guard on status='reserved' — concurrent forfeit timer can't beat us
    // to the row because both targets check the same status precondition.
    const { data: updated, error } = await this.supabaseService.client
      .from('duel_games')
      .update({ ...updates, updated_at: now })
      .eq('id', gameId)
      .eq('status', 'reserved')
      .select('*')
      .single();

    if (error || !updated) {
      // Lost the race — likely the forfeit timer fired between fetch and update.
      throw new ConflictException('Match is no longer reserved.');
    }

    if (bothAcceptingNow) {
      this.cancelReservationTimeout(gameId);
      // Both players accepted — match flips to 'active' here. Consume the
      // daily duel trial for each free player. Fire-and-forget; the row state
      // is already authoritative. Pro users are no-ops in the RPC.
      void this.consumeTrialFor(row.host_id, 'acceptGame');
      if (row.guest_id) {
        void this.consumeTrialFor(row.guest_id, 'acceptGame');
      }
    }

    const updatedRow = updated as DuelGameRow;
    const [hostUsername, guestUsername] = await Promise.all([
      this.getUsername(updatedRow.host_id),
      updatedRow.guest_id
        ? this.getUsername(updatedRow.guest_id)
        : Promise.resolve(null),
    ]);
    const freePoolCutoff =
      updatedRow.game_type === 'logo' ? await this.getLogoPoolCutoff() : null;
    return this.toPublicView(
      updatedRow,
      userId,
      hostUsername,
      guestUsername,
      freePoolCutoff,
    );
  }

  // ── Reservation expiry / cleanup (in-memory timer + cron sweep) ───────────

  /** Schedule the in-memory forfeit timer. Idempotent — replaces any prior timer. */
  private scheduleReservationTimeout(gameId: string): void {
    this.cancelReservationTimeout(gameId);
    const timer = setTimeout(() => {
      this.reservationTimers.delete(gameId);
      void this.forfeitOnReservationTimeout(gameId).catch((err) =>
        this.logger.warn(
          `[reservation:timeout] ${gameId} forfeit failed: ${err?.message}`,
        ),
      );
    }, RESERVATION_WINDOW_MS);
    this.reservationTimers.set(gameId, timer);
  }

  /** Cancel the in-memory timer (called when both players accept). */
  private cancelReservationTimeout(gameId: string): void {
    const existing = this.reservationTimers.get(gameId);
    if (existing) {
      clearTimeout(existing);
      this.reservationTimers.delete(gameId);
    }
  }

  /**
   * Forfeit the no-show party (or both if neither accepted). CAS-idempotent on
   * status='reserved' so concurrent invocation (setTimeout + cron + accept
   * race) is safe — only the first to flip status wins.
   */
  async forfeitOnReservationTimeout(gameId: string): Promise<void> {
    const { data: rowData } = await this.supabaseService.client
      .from('duel_games')
      .select('*')
      .eq('id', gameId)
      .single();

    if (!rowData) return; // gone
    const row = rowData as DuelGameRow;
    if (row.status !== 'reserved') return; // already accepted, abandoned, or finished

    const now = new Date().toISOString();
    // Identify who failed to accept BEFORE we flip status, so we can also
    // populate abandoned_by atomically. When both sides failed, abandoned_by
    // stays NULL — no single abandoner to blame.
    const noShowIds: string[] = [];
    if (!row.host_accepted_at) noShowIds.push(row.host_id);
    if (row.guest_id && !row.guest_accepted_at) noShowIds.push(row.guest_id);
    const abandonedBy = noShowIds.length === 1 ? noShowIds[0] : null;

    const { data: updated, error } = await this.supabaseService.client
      .from('duel_games')
      .update({
        status: 'abandoned',
        abandoned_by: abandonedBy,
        updated_at: now,
      })
      .eq('id', gameId)
      .eq('status', 'reserved') // CAS — only succeed if still reserved
      .select('*')
      .single();

    if (error || !updated) return; // someone else got there first

    // Apply -5 ELO to whichever player(s) failed to accept.
    // Plan decision OV1=B: flat -5, no opponent gain, write to elo_history only
    // (no match_history, no achievements — forfeit is not a real game outcome).

    for (const userId of noShowIds) {
      void this.applyForfeitPenalty(userId).catch((err) =>
        this.logger.warn(
          `[reservation:forfeit] elo penalty failed for ${userId}: ${err?.message}`,
        ),
      );
      // Cooldown counter — also fire-and-forget. Trips a 24h queue block at
      // 3 consecutive no-shows. Independent of the ELO penalty.
      void this.recordNoShowFor(userId, 'reservation:timeout');
    }

    // Return drawn questions to the pool so they can be reused.
    const poolIds = (row.pool_question_ids ?? []).filter(Boolean);
    if (poolIds.length > 0) {
      void this.questionPoolService
        .returnUnansweredToPool(poolIds)
        .catch((err: Error) =>
          this.logger.warn(
            `[reservation:forfeit] returnUnansweredToPool failed: ${err.message}`,
          ),
        );
    }
  }

  /**
   * Belt-and-suspenders cron sweep — durable across Railway redeploys that
   * kill in-memory setTimeout. Runs every 30s; idempotent with the timer path.
   * Plan decision 1B=B.
   */
  @Cron(CronExpression.EVERY_30_SECONDS)
  async cleanupStaleReservations(): Promise<void> {
    // @Cron fires inside EVERY cluster worker and, once we scale out, inside
    // every replica — so without this lock the sweep ran MAX_WORKERS times per
    // tick already. Duplicate sweeps race to forfeit the same reservations.
    // TTL is below the 30s interval so a crashed holder cannot wedge the sweep
    // for longer than one tick.
    const lockKey = 'lock:cron:duel-reservation-cleanup';
    const token = await this.redisService.acquireLockToken(lockKey, 25);
    if (!token) return;
    try {
      await this.sweepStaleReservations();
    } finally {
      await this.redisService.releaseLockToken(lockKey, token);
    }
  }

  private async sweepStaleReservations(): Promise<void> {
    const cutoff = new Date(Date.now() - RESERVATION_WINDOW_MS).toISOString();
    const { data, error } = await this.supabaseService.client
      .from('duel_games')
      .select('id')
      .eq('status', 'reserved')
      .lt('reserved_at', cutoff)
      .limit(50); // hard cap per sweep so a flood doesn't tie up a worker

    if (error) {
      this.logger.warn(`[reservation:cleanup] query failed: ${error.message}`);
      return;
    }
    if (!data || data.length === 0) return;

    this.logger.log(
      `[reservation:cleanup] sweeping ${data.length} stale reservations`,
    );
    for (const row of data) {
      await this.forfeitOnReservationTimeout(row.id);
    }
  }

  /**
   * Fire-and-forget wrapper around SupabaseService.consumeDuelTrial. Called
   * when a duel transitions to 'active' (acceptGame for queue games,
   * markReady for invite-code games). Resets the user's consecutive no-show
   * streak as a side effect.
   */
  private consumeTrialFor(
    userId: string,
    source: 'acceptGame' | 'markReady',
  ): Promise<void> {
    return this.supabaseService
      .consumeDuelTrial(userId)
      .then((remaining) => {
        if (remaining < 0) {
          // Quota was already exhausted at consume time. Match still proceeds —
          // the trial was reserved when the user passed the guard. Logged for
          // ops visibility.
          this.logger.warn(
            `[duel:consume:${source}] user ${userId} over daily limit; match continues`,
          );
        }
      })
      .catch((err: Error) =>
        this.logger.warn(
          `[duel:consume:${source}] failed for ${userId}: ${err?.message}`,
        ),
      );
  }

  /**
   * Fire-and-forget wrapper around SupabaseService.recordDuelNoShow. Called
   * when a user fails to accept a reservation (timer expiry) or explicitly
   * abandons a reserved match without accepting. 3 consecutive no-shows
   * trigger a 24h queue cooldown.
   */
  private recordNoShowFor(
    userId: string,
    source: 'reservation:timeout' | 'abandon:reserved',
  ): Promise<void> {
    return this.supabaseService
      .recordDuelNoShow(userId)
      .then((blockedUntil) => {
        if (blockedUntil) {
          this.logger.log(
            `[duel:no-show:${source}] user ${userId} blocked from queue until ${blockedUntil}`,
          );
        }
      })
      .catch((err: Error) =>
        this.logger.warn(
          `[duel:no-show:${source}] failed for ${userId}: ${err?.message}`,
        ),
      );
  }

  /**
   * Write a -5 ELO history row + decrement profile.elo for the no-show party.
   * Mirrors the existing solo "timeout extra -5" pattern conceptually but uses
   * the reservation_forfeit difficulty value so analytics can distinguish them.
   *
   * Concurrency note: this is read-modify-write without a transaction. Safe
   * because S0b global queue exclusivity (enforced by both the app-level
   * singleton guard and the DB-level partial UNIQUE indexes) means a single
   * user can only have one active queue/reservation at a time. Therefore at
   * most one forfeit can fire for a given user concurrently. If S0b is ever
   * relaxed, wrap this in `BEGIN; SELECT FOR UPDATE; UPDATE; COMMIT;`.
   */
  private async applyForfeitPenalty(userId: string): Promise<void> {
    const profile = await this.supabaseService.getProfile(userId);
    const eloBefore = profile?.elo ?? 1000;
    const eloAfter = Math.max(500, eloBefore - FORFEIT_ELO_PENALTY); // ELO floor 500
    const eloChange = eloAfter - eloBefore;

    await this.supabaseService.updateElo(userId, eloAfter);
    await this.supabaseService.insertEloHistory({
      user_id: userId,
      elo_before: eloBefore,
      elo_after: eloAfter,
      elo_change: eloChange,
      question_difficulty: 'reservation_forfeit',
      correct: false,
      timed_out: true,
      mode: 'duel_forfeit',
    });
  }

  /**
   * Snapshot both players' current ELO into duel_games at finalize time so the
   * endscreen meta strip can render before→after numbers without re-querying
   * profiles. Honest about the limitation: the duel itself doesn't move ELO
   * (no per-duel formula yet), so for normal outcomes before == after. The
   * forfeit/no-show paths mutate profile.elo BEFORE this runs, so what we
   * read here is the post-penalty value; for the abandoner we reconstruct the
   * pre-penalty "before" by adding FORFEIT_ELO_PENALTY back (floored at 500).
   */
  private async writeEndscreenEloSnapshot(
    gameId: string,
    hostId: string,
    guestId: string,
    abandonedBy: string | null,
  ): Promise<void> {
    const [hostProfile, guestProfile] = await Promise.all([
      this.supabaseService.getProfile(hostId),
      this.supabaseService.getProfile(guestId),
    ]);
    const hostAfter = hostProfile?.elo ?? 1000;
    const guestAfter = guestProfile?.elo ?? 1000;

    const reconstructBefore = (after: number, isAbandoner: boolean): number =>
      isAbandoner ? Math.max(500, after + FORFEIT_ELO_PENALTY) : after;

    const hostBefore = reconstructBefore(hostAfter, abandonedBy === hostId);
    const guestBefore = reconstructBefore(guestAfter, abandonedBy === guestId);

    await this.supabaseService.client
      .from('duel_games')
      .update({
        host_elo_before: hostBefore,
        host_elo_after: hostAfter,
        guest_elo_before: guestBefore,
        guest_elo_after: guestAfter,
        updated_at: new Date().toISOString(),
      })
      .eq('id', gameId);
  }

  /** Push notifications to both players when their match is reserved. Plan OV3=A. */
  private async sendReservationPush(row: DuelGameRow): Promise<void> {
    if (!row.guest_id) return;
    const [hostName, guestName] = await Promise.all([
      this.getUsername(row.host_id),
      this.getUsername(row.guest_id),
    ]);
    const route = `/duel/${row.id}`;
    const body = (opponentName: string) =>
      `You're matched against ${opponentName}. Tap to play (10s).`;

    await Promise.allSettled([
      this.notificationsService.create({
        userId: row.host_id,
        type: 'duel_reservation',
        title: 'Match Found',
        body: body(guestName),
        icon: '⚡',
        route,
        metadata: { gameId: row.id, gameType: row.game_type },
      }),
      this.notificationsService.create({
        userId: row.guest_id,
        type: 'duel_reservation',
        title: 'Match Found',
        body: body(hostName),
        icon: '⚡',
        route,
        metadata: { gameId: row.id, gameType: row.game_type },
      }),
    ]);
  }

  // ── Read ──────────────────────────────────────────────────────────────────

  /**
   * `omitDeck` (W2-B slim polling, `?omit_deck=1`) skips the deck jsonb on
   * the Supabase read and drops `currentQuestion` + the deck-derived
   * `is_pro_logo` enrichment from the response — opted-in clients cache both
   * from their initial full fetch and refetch full on any index change.
   * Without the flag this is byte-for-byte the legacy payload, which native
   * clients in the wild depend on.
   */
  async getGame(
    userId: string,
    gameId: string,
    omitDeck = false,
  ): Promise<DuelPublicView> {
    const row = await this.fetchGame(gameId, userId, omitDeck);
    const [hostUsername, guestUsername] = await Promise.all([
      this.getUsername(row.host_id),
      row.guest_id ? this.getUsername(row.guest_id) : Promise.resolve(null),
    ]);
    // The logo pool cutoff exists only to enrich question_results with
    // is_pro_logo, which needs the deck's per-question elo — slim reads have
    // neither the deck nor the need, so skip the extra round trip.
    const freePoolCutoff =
      !omitDeck && row.game_type === 'logo'
        ? await this.getLogoPoolCutoff()
        : null;
    return this.toPublicView(
      row,
      userId,
      hostUsername,
      guestUsername,
      freePoolCutoff,
      omitDeck,
    );
  }

  /**
   * Spend Points for +1 duel today (Monetization v2 Phase 3). All semantics —
   * once/day idempotency, refuse-if-bonus-active, capped +1, atomic spend —
   * live in the purchase_duel_bonus RPC; this maps its verdict onto HTTP.
   */
  async purchaseDuelBonus(userId: string): Promise<{
    success: true;
    remaining_points: number;
  }> {
    const { data, error } = await this.supabaseService.client.rpc(
      'purchase_duel_bonus',
      {
        p_user_id: userId,
        p_points_cost: POINTS_VALUES.DUEL_BONUS_COST,
      },
    );
    if (error) {
      throw new ServiceUnavailableException('Could not purchase duel bonus');
    }
    const result = (data ?? {}) as {
      success?: boolean;
      error?: string;
      available?: number;
      required?: number;
      remaining_points?: number;
    };
    if (!result.success) {
      // insufficient_points / bonus_already_active are normal buy-flow states.
      throw new ConflictException({
        error: result.error ?? 'purchase_failed',
        available: result.available ?? 0,
        required: result.required ?? POINTS_VALUES.DUEL_BONUS_COST,
      });
    }
    return {
      success: true,
      remaining_points: result.remaining_points ?? 0,
    };
  }

  async listMyGames(
    userId: string,
    gameType?: DuelGameType,
  ): Promise<DuelGameSummary[]> {
    let query = this.supabaseService.client
      .from('duel_games')
      .select(
        'id, invite_code, status, scores, host_id, guest_id, game_type, updated_at',
      )
      .or(`host_id.eq.${userId},guest_id.eq.${userId}`)
      .in('status', ['waiting', 'reserved', 'active'])
      .order('updated_at', { ascending: false })
      .limit(20);

    if (gameType) {
      query = query.eq('game_type', gameType);
    }

    const { data, error } = await query;

    if (error) throw new BadRequestException(error.message);

    return await Promise.all(
      (data as DuelGameRow[]).map(async (row) => {
        const opponentId = row.host_id === userId ? row.guest_id : row.host_id;
        const opponentUsername = opponentId
          ? await this.getUsername(opponentId)
          : null;
        return {
          id: row.id,
          status: row.status,
          inviteCode: row.invite_code,
          scores: row.scores,
          opponentUsername,
          updatedAt: row.updated_at,
          gameType: row.game_type,
        } as DuelGameSummary;
      }),
    );
  }

  // ── Ready up ──────────────────────────────────────────────────────────────

  async markReady(userId: string, gameId: string): Promise<DuelPublicView> {
    const row = await this.fetchGame(gameId, userId);
    if (row.status !== 'waiting' && row.status !== 'active') {
      throw new BadRequestException(
        'Game is not in a state where ready-up is allowed.',
      );
    }
    if (!row.guest_id)
      throw new BadRequestException('Waiting for opponent to join first.');

    const role = row.host_id === userId ? 'host' : 'guest';
    const patch =
      role === 'host' ? { host_ready: true } : { guest_ready: true };

    const hostReady = role === 'host' ? true : row.host_ready;
    const guestReady = role === 'guest' ? true : row.guest_ready;

    const shouldActivate = hostReady && guestReady && row.status === 'waiting';

    // When activating, gate the UPDATE with a CAS on status='waiting' so two
    // concurrent markReady calls (host + guest both flipping ready in parallel)
    // can't both win the activation and double-consume the daily trial. The
    // loser of the CAS race retries with a non-activating ready-only patch so
    // their ready flag is still recorded.
    let updated: DuelGameRow | null = null;
    let activatedByThisCall = false;

    if (shouldActivate) {
      const activateUpdate = await this.supabaseService.client
        .from('duel_games')
        .update({
          ...patch,
          status: 'active',
          question_started_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', gameId)
        .eq('status', 'waiting') // CAS — only one caller flips waiting→active
        .select('*')
        .maybeSingle();

      if (activateUpdate.data) {
        updated = activateUpdate.data as DuelGameRow;
        activatedByThisCall = true;
      } else if (activateUpdate.error) {
        throw new BadRequestException('Failed to mark ready.');
      }
    }

    if (!updated) {
      // Non-activating path (either shouldActivate was false from the start,
      // or the activation CAS lost the race to a concurrent caller).
      const readyUpdate = await this.supabaseService.client
        .from('duel_games')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', gameId)
        .select('*')
        .single();

      if (readyUpdate.error || !readyUpdate.data) {
        throw new BadRequestException('Failed to mark ready.');
      }
      updated = readyUpdate.data as DuelGameRow;
    }

    const updatedRow = updated;
    if (activatedByThisCall && updatedRow.guest_id) {
      // CAS-confirmed activation — consume the daily trial for each free
      // player exactly once across both concurrent markReady calls.
      void this.consumeTrialFor(updatedRow.host_id, 'markReady');
      void this.consumeTrialFor(updatedRow.guest_id, 'markReady');
    }

    const [hostUsername, guestUsername] = await Promise.all([
      this.getUsername(row.host_id),
      row.guest_id ? this.getUsername(row.guest_id) : Promise.resolve(null),
    ]);
    const freePoolCutoff =
      updatedRow.game_type === 'logo' ? await this.getLogoPoolCutoff() : null;
    return this.toPublicView(
      updatedRow,
      userId,
      hostUsername,
      guestUsername,
      freePoolCutoff,
    );
  }

  // ── Powers (Monetization v3 Phase 2) ──────────────────────────────────────

  /**
   * Use a power inside a live duel. Symmetric access: both players may spend
   * their own charges in every duel, which is only defensible because DUELS
   * NEVER WRITE ELO (the reservation no-show forfeit is the sole exemption).
   * Any future competitive duel ladder must be a separate, explicitly
   * power-tolerant rating.
   *
   * Two structural rules make the rest safe:
   *  • Every power_state mutation goes through claim_duel_power_attempt, which
   *    does the cap check and the increment in ONE statement. power_state holds
   *    both roles in a single JSONB blob, so a read-modify-write in TS is a
   *    lost update: two concurrent writers each persist a stale snapshot and
   *    the later silently undoes the earlier (resurrecting a spent 2x arm, or
   *    wiping the opponent's counters).
   *  • A skip ADVANCES current_question_index exactly like every other advance
   *    path, so its CAS actually serializes against claims and timeouts. It
   *    stays free of cost by extending the question budget (see
   *    effectiveMaxQuestions) rather than by leaving the index alone.
   */
  async usePower(
    userId: string,
    gameId: string,
    power: PowerKey,
    questionIndex: number,
  ): Promise<DuelPowerResult> {
    if (!(await this.featureFlags.powersEnabled('duel'))) {
      throw new ForbiddenException('duel_powers_disabled');
    }

    const row = await this.fetchGame(gameId, userId);
    if (row.status !== 'active') {
      throw new BadRequestException('Game is not active.');
    }
    const role: 'host' | 'guest' = row.host_id === userId ? 'host' : 'guest';
    const mode: 'duel' | 'duel_logo' =
      row.game_type === 'logo' ? 'duel_logo' : 'duel';

    const def = POWER_CATALOG[power];
    const cap = def?.duelCap ?? 0;
    if (!def?.available || !def.modes.includes(mode) || cap <= 0) {
      throw new BadRequestException('power_not_allowed_in_mode');
    }
    if (questionIndex !== row.current_question_index) {
      throw new BadRequestException(
        'Stale power use — question index mismatch.',
      );
    }

    // Claim the per-duel attempt FIRST and atomically. Doing this before the
    // charge spend means a cap rejection never costs a charge, and the SQL cap
    // check can't be raced by a second in-flight request.
    const claimed = await this.claimPowerAttempt(
      gameId,
      role,
      POWER_ATTEMPT_FIELD[power],
      cap,
      power === 'double_points',
    );
    if (!claimed.claimed) {
      throw new ConflictException({
        error: claimed.error ?? 'power_cap_reached',
        cap,
      });
    }

    // Charge spend. If this throws (no charges), the attempt is already burnt —
    // deliberately: it bounds how often a client can drive this endpoint, and
    // the client knows its own charge count before tapping.
    const chargesLeft = await this.powersService.consumeForDuel(
      userId,
      power,
      mode,
    );

    if (power === 'double_points') {
      // Already armed by the atomic claim above.
      return {
        power: 'double_points',
        applied: true,
        charges: chargesLeft,
        armed: true,
      };
    }
    if (power === 'skip') {
      return this.skipDuelQuestion(row, role, userId, chargesLeft);
    }
    return this.revealDuelLetters(
      row,
      role,
      userId,
      questionIndex,
      chargesLeft,
    );
  }

  /** Atomic cap-check + increment (+ optional 2x arm) on duel_games.power_state. */
  private async claimPowerAttempt(
    gameId: string,
    role: 'host' | 'guest',
    field: keyof DuelRolePowerState,
    cap: number,
    arm: boolean,
  ): Promise<{ claimed: boolean; error?: string }> {
    const { data, error } = await this.supabaseService.client.rpc(
      'claim_duel_power_attempt',
      {
        p_game_id: gameId,
        p_role: role,
        p_field: field,
        p_cap: cap,
        p_arm: arm,
      },
    );
    if (error) {
      this.logger.error(`claim_duel_power_attempt failed: ${error.message}`);
      throw new ServiceUnavailableException('Could not use the power.');
    }
    return (data ?? { claimed: false }) as { claimed: boolean; error?: string };
  }

  /**
   * Skip: end the current question for BOTH players without scoring it.
   *
   * It advances current_question_index like every other advance path — that is
   * what makes the CAS meaningful (an earlier attempt to "advance" by splicing
   * the deck left the guard column unchanged, so two skips and a concurrent
   * timeout all won the same race, and the skipped question came back as the
   * very next question). Staying free of cost is handled by
   * effectiveMaxQuestions, which extends the budget by the number of skips.
   */
  private async skipDuelQuestion(
    row: DuelGameRow,
    role: 'host' | 'guest',
    userId: string,
    charges: number,
  ): Promise<DuelPowerResult> {
    const index = row.current_question_index;
    const question = row.questions[index];
    const skippedResult: DuelQuestionResult = {
      index,
      winner: null,
      question_text: question?.question_text ?? '',
      correct_answer: question?.correct_answer ?? '',
      host_answer: null,
      guest_answer: null,
      host_answer_ms: null,
      guest_answer_ms: null,
      tags: question?.analytics_tags,
      skipped_by: role,
    };

    const nextIndex = index + 1;
    // A skip must never shorten the duel: the budget grows with it. The claim
    // above already incremented this role's skip counter, so the row we read
    // is one behind — count it explicitly. The deck length stays a HARD
    // ceiling (adversarial-sweep fix, PR #373 finding 4): when the deck
    // itself is the binding cap, the old +1 pushed the index past the last
    // question and stranded the duel active on an index with no question.
    const maxQuestions = Math.min(
      this.effectiveMaxQuestions(row) + 1,
      row.questions.length,
    );
    const gameFinished = nextIndex >= maxQuestions;

    const { data: advanced, error } = await this.supabaseService.client
      .from('duel_games')
      .update({
        current_question_index: nextIndex,
        current_question_answered_by: null,
        question_results: [...row.question_results, skippedResult],
        question_started_at: gameFinished ? null : new Date().toISOString(),
        ...(gameFinished ? { status: 'finished' } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id)
      .eq('status', 'active')
      // The claim guard: if the opponent's correct answer (or a timeout) won
      // this race it already advanced the index, so this matches nothing.
      .eq('current_question_index', index)
      .select('id')
      .single();

    if (error || !advanced) {
      // Lost the race — their point stands. Refund the charge, but the
      // per-duel ATTEMPT stays spent so skip requests can't be spammed until
      // one lands at the perfect denial moment.
      await this.powersService.refundCharge(
        userId,
        'skip',
        `duel:${row.id}:${index}:skip:${userId}`,
      );
      return { power: 'skip', applied: false, charges, lostRace: true };
    }

    // The skip landed: give the opponent back every question-scoped charge
    // they burned on the question we just took away from them.
    void this.refundOpponentQuestionCharges(row, role, index).catch((err) =>
      this.logger.warn(
        `[usePower] opponent refund failed for game ${row.id}: ${err?.message}`,
      ),
    );

    if (gameFinished && row.guest_id) {
      const winnerId =
        row.scores.host > row.scores.guest
          ? row.host_id
          : row.scores.guest > row.scores.host
            ? row.guest_id
            : null;
      this.finalizeDuelGame(row, row.scores, winnerId, 'timeout');
    }

    return { power: 'skip', applied: true, charges, skippedIndex: index };
  }

  /**
   * Questions a duel may play. MAX_QUESTIONS is the AFK safety valve; each
   * skip extends it by one so skipping costs the skipper a charge, not the
   * duel a question. The deck is drawn at PREFETCH_COUNT (30) against a
   * MAX_QUESTIONS of 10, so there is ample stock for the (capped) skips.
   */
  private effectiveMaxQuestions(row: DuelGameRow): number {
    const state = normalizePowerState(row.power_state);
    const skips = (state.host.skips ?? 0) + (state.guest.skips ?? 0);
    return Math.min(MAX_QUESTIONS + skips, row.questions.length);
  }

  /** letter_reveal (logo duels only): reveals letters of the canonical name. */
  private async revealDuelLetters(
    row: DuelGameRow,
    role: 'host' | 'guest',
    userId: string,
    questionIndex: number,
    charges: number,
  ): Promise<DuelPowerResult> {
    const question = row.questions[questionIndex];
    const answer = question?.correct_answer ?? '';
    if (answer.length < 2) {
      // Nothing to reveal — hand the charge straight back rather than eat it.
      await this.powersService.refundCharge(
        userId,
        'letter_reveal',
        `duel:${row.id}:${questionIndex}:letter_reveal:${userId}`,
      );
      throw new BadRequestException('power_not_applicable');
    }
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

    // Mark the answer as ASSISTED. submitAnswer pops this marker into the
    // audit row's power_used, which is what keeps an assisted correct answer
    // out of the anomaly flagger's unassisted-accuracy window. Without it a
    // player could reveal every hard answer and still look clean.
    if (question?.id) {
      await this.powersService.markAnswerPower(
        userId,
        question.id,
        'letter_reveal',
      );
    }
    // Recorded so a landed skip on this index can refund it.
    await this.recordPowerEvent({
      duelId: row.id,
      userId,
      questionIndex,
      mode: row.game_type === 'logo' ? 'duel_logo' : 'duel',
      difficulty: question?.difficulty,
      powerUsed: ['letter_reveal'],
    });
    void role;
    return { power: 'letter_reveal', applied: true, charges, revealed };
  }

  /**
   * A landed skip deletes the question the opponent may have just spent
   * question-scoped charges on (letter_reveal). Give them back — otherwise
   * "wait for their reveal, then skip" is a rational play that destroys their
   * Points and their tempo. Refunds ONE CHARGE PER RECORDED USE (the cap is 2),
   * with a per-event ref so a retry can't mint charges.
   */
  private async refundOpponentQuestionCharges(
    row: DuelGameRow,
    skipperRole: 'host' | 'guest',
    questionIndex: number,
  ): Promise<void> {
    const opponentId = skipperRole === 'host' ? row.guest_id : row.host_id;
    if (!opponentId) return;
    const { data } = await this.supabaseService.client
      .from('duel_power_events')
      .select('id, power_used')
      .eq('duel_id', row.id)
      .eq('question_index', questionIndex)
      .eq('user_id', opponentId);

    for (const ev of (data ?? []) as Array<{
      id: string;
      power_used?: string[] | null;
    }>) {
      for (const p of ev.power_used ?? []) {
        // Only question-scoped powers are destroyed by a skip. A 2x arm
        // survives the skip by design (it carries to the next question).
        if (p !== 'letter_reveal') continue;
        await this.powersService.refundCharge(
          opponentId,
          p as PowerKey,
          `duel:skiprefund:${ev.id}:${p}`,
        );
      }
    }
  }

  /**
   * Release any 2x that the duel ended without ever firing, refunding the
   * charge. Founder ruling: a player must never lose a 2x that never doubled
   * anything. release_duel_double only reports true when an arm was actually
   * cleared, so a refund can't be conjured from an already-fired power.
   */
  private async releaseUnfiredDoubles(row: DuelGameRow): Promise<void> {
    const roles: Array<['host' | 'guest', string | null]> = [
      ['host', row.host_id],
      ['guest', row.guest_id],
    ];
    for (const [role, playerId] of roles) {
      if (!playerId) continue;
      const { data, error } = await this.supabaseService.client.rpc(
        'release_duel_double',
        { p_game_id: row.id, p_role: role },
      );
      if (error) {
        this.logger.warn(
          `[duel] release_duel_double failed for ${row.id}/${role}: ${error.message}`,
        );
        continue;
      }
      if (data === true) {
        await this.powersService.refundCharge(
          playerId,
          'double_points',
          `duel:${row.id}:unfired2x:${playerId}`,
        );
      }
    }
  }

  /**
   * Per-answer duel audit. Records EVERY answer, not just assisted ones: the
   * anomaly flagger's window is "unassisted answers", so a power-uses-only
   * table could never flag anyone. Difficulty is upper-cased because the
   * flagger filters on ['HARD','EXPERT'].
   */
  private async recordPowerEvent(params: {
    duelId: string;
    userId: string;
    questionIndex: number;
    mode: 'duel' | 'duel_logo';
    difficulty?: string | null;
    correct?: boolean;
    timedOut?: boolean;
    powerUsed?: string[] | null;
  }): Promise<void> {
    const { error } = await this.supabaseService.client
      .from('duel_power_events')
      .insert({
        duel_id: params.duelId,
        user_id: params.userId,
        question_index: params.questionIndex,
        mode: params.mode,
        question_difficulty: params.difficulty
          ? String(params.difficulty).toUpperCase()
          : null,
        correct: params.correct === true,
        timed_out: params.timedOut === true,
        power_used: params.powerUsed?.length ? params.powerUsed : null,
      });
    if (error) {
      this.logger.warn(
        `[duel] power event insert failed for ${params.duelId}: ${error.message}`,
      );
    }
  }
  // ── Answer submission ─────────────────────────────────────────────────────

  async submitAnswer(
    userId: string,
    gameId: string,
    dto: DuelAnswerDto,
  ): Promise<DuelAnswerResult> {
    const row = await this.fetchGame(gameId, userId);

    if (row.status !== 'active')
      throw new BadRequestException('Game is not active.');
    if (row.current_question_answered_by !== null) {
      // Question already claimed by someone — they should get the next question via Realtime
      throw new ConflictException('This question has already been answered.');
    }
    if (dto.questionIndex !== row.current_question_index) {
      throw new BadRequestException(
        'Stale submission — question index mismatch.',
      );
    }

    const question = row.questions[
      row.current_question_index
    ] as GeneratedQuestion;
    if (!question) throw new BadRequestException('No question at this index.');

    const role: 'host' | 'guest' = row.host_id === userId ? 'host' : 'guest';

    // Validate answer: logo duels use fuzzyMatch, standard duels use LLM-backed validator
    const correct =
      row.game_type === 'logo'
        ? this.logoQuizService.fuzzyMatch(dto.answer, question.correct_answer)
        : await this.answerValidator.validateAsync(question, dto.answer);

    // Fire-and-forget per-question outcome counter bump. Duel is a race with
    // no per-answer timer, so timed_out=false and response_ms=null.
    void this.supabaseService
      .recordAnswerOutcome(question.id, correct, false, null)
      .catch(() => {});

    // Per-answer duel audit (Monetization v3 Phase 2). EVERY answer is
    // recorded, assisted or not — the anomaly flagger's window is "unassisted
    // answers", so a power-uses-only trail could never flag anyone. Powers
    // already recorded on this question (letter_reveal) are folded in.
    const duelMode: 'duel' | 'duel_logo' =
      row.game_type === 'logo' ? 'duel_logo' : 'duel';
    // takeAnswerPowers CONSUMES the per-question markers, so it runs exactly
    // once per answer — the audit row and the ELO gating below share this const.
    const answerPowers = await this.powersService.takeAnswerPowers(
      userId,
      question.id,
    );
    void this.recordPowerEvent({
      duelId: row.id,
      userId,
      questionIndex: row.current_question_index,
      mode: duelMode,
      difficulty: question.difficulty,
      correct,
      powerUsed: answerPowers,
    }).catch(() => {});

    // Duels are a race, so a cheat here steals questions from a real opponent.
    // Only HARD/EXPERT answers matter to the flagger; it short-circuits below.
    if (question.difficulty === 'HARD' || question.difficulty === 'EXPERT') {
      void this.anomalyFlagService
        .checkSustainedAccuracy(userId, duelMode)
        .catch(() => {});
    }

    // Elapsed since the question was served, from the server-stamped
    // question_started_at — never from client clocks. Feeds the ELO freshness
    // gate below AND the endscreen pace graph further down (one derivation, so
    // the two can't disagree). null when the stamp is absent (it is nulled once
    // a game finishes), which both consumers read as "age unknown".
    const startedAtMs = row.question_started_at
      ? new Date(row.question_started_at).getTime()
      : null;
    const answerMs =
      startedAtMs != null ? Math.max(0, Date.now() - startedAtMs) : null;

    // The question-side ELO loop is two-sided: a wrong answer pushes the
    // question UP, a correct one pushes it DOWN. The full evidence rule:
    //  • FIRST attempt only, per player, per canonical game id, per question
    //    index — a wrong duel answer does not claim the question and the client
    //    keeps the input live, so wrong-then-right is the normal flow and would
    //    otherwise book two contradictory rated games per encounter;
    //  • an assisted attempt BURNS the slot without writing, so a power-fed
    //    solve cannot be laundered by submitting junk first;
    //  • an answer older than QELO_MAX_ANSWER_AGE_MS is not evidence at all,
    //    and does not even claim the slot — an unknown age (missing stamp)
    //    counts as too old;
    //  • timeouts never reach this method.
    // Flag-gated, default off.
    const eloLoopEnabled =
      (this.configService?.get<string>('ENABLE_QUESTION_ELO_LOOP') ??
        process.env.ENABLE_QUESTION_ELO_LOOP) === 'true';
    // Keyed on row.id, never on the request param: the route takes the id as a
    // bare string and uuid_in resolves every spelling (case, hyphenless,
    // braced) to this same row, so a param-keyed guard would mint one fresh
    // slot per spelling and re-open the double-count.
    const qeloGuardKey = `duel:qelo:${row.id}:${row.current_question_index}:${userId}`;
    // Gates the claim itself, not just the write-back: a stale submission must
    // not burn the evidence slot a fresh attempt at the same question would
    // spend. Unknown age fails closed (see QELO_MAX_ANSWER_AGE_MS).
    const qeloAnswerFresh =
      answerMs != null && answerMs <= QELO_MAX_ANSWER_AGE_MS;
    // Claimed here, in request order, rather than inside the fire-and-forget
    // below: the route allows two submissions in flight, and an unordered
    // claim lets the real answer win the guard while the junk submission won
    // the (atomic) power-marker pop, writing the power-fed solve as unassisted.
    // Fails closed — losing a sample beats double-counting, and a Redis outage
    // must never break the answer path.
    let qeloFirstAttempt = false;
    if (eloLoopEnabled && qeloAnswerFresh) {
      try {
        qeloFirstAttempt = await this.redisService.setNX(
          qeloGuardKey,
          1,
          QELO_GUARD_TTL_SECONDS,
        );
      } catch {
        qeloFirstAttempt = false;
      }
    }
    // Fire-and-forget: a profile failure must never block gameplay.
    const recordQuestionElo = (questionSideCorrect: boolean) => {
      if (!qeloFirstAttempt || answerPowers?.length) return;
      void (async () => {
        try {
          const profile = await this.supabaseService.getProfile(userId);
          if (profile?.elo != null) {
            await this.supabaseService.updateQuestionElo(
              question.id,
              profile.elo,
              questionSideCorrect,
              false,
            );
          }
        } catch {
          // swallowed by design
        }
      })();
    };

    if (!correct) {
      // Increment profile-level questions_answered (wrong answer still counts as answered)
      void this.supabaseService
        .incrementQuestionStats(userId, 0)
        .catch((err) =>
          this.logger.warn(
            `[submitAnswer] incrementQuestionStats failed: ${err?.message}`,
          ),
        );

      // UP side — the question beat the player on their first look at it.
      recordQuestionElo(false);

      const wrongXp = await this.xpService.awardForAnswer(
        userId,
        false,
        'duel',
      );
      return {
        correct: false,
        xp: {
          xp_gained: wrongXp.xp_gained,
          total_xp: wrongXp.total_xp,
          level: wrongXp.level,
          leveled_up: wrongXp.leveled_up,
        },
      };
    }

    // A 2x armed earlier in this duel fires on THIS claim (the first question
    // the player takes after arming — it carries past wrong answers, opponent
    // claims and skips, per the founder's semantics). Worth 2 instead of 1;
    // the win check below is >= so a 4→6 jump still ends the duel.
    const powerState = normalizePowerState(row.power_state);
    const doubleFired = powerState[role].armed2x === true;
    const claimValue = doubleFired ? 2 : 1;
    const newScores = {
      host: row.scores.host + (role === 'host' ? claimValue : 0),
      guest: row.scores.guest + (role === 'guest' ? claimValue : 0),
    };
    const nextPowerState = doubleFired
      ? {
          ...powerState,
          [role]: { ...powerState[role], armed2x: false },
        }
      : powerState;

    const nextIndex = row.current_question_index + 1;
    const gameFinished =
      newScores[role] >= WIN_TARGET ||
      nextIndex >= this.effectiveMaxQuestions(row);

    // Per-round answer timing for the endscreen pace graph — `answerMs`,
    // derived above from question_started_at. null for the player who didn't
    // answer this round (they lost the race or timed out).
    const questionResult: DuelQuestionResult = {
      index: row.current_question_index,
      winner: role,
      question_text: question.question_text,
      correct_answer: question.correct_answer,
      host_answer: role === 'host' ? dto.answer : null,
      guest_answer: role === 'guest' ? dto.answer : null,
      host_answer_ms: role === 'host' ? answerMs : null,
      guest_answer_ms: role === 'guest' ? answerMs : null,
      tags: question.analytics_tags,
    };

    const { data: claimed, error: claimError } =
      await this.supabaseService.client
        .from('duel_games')
        .update({
          // Reset answered_by to null in the same atomic write so the next question
          // is immediately claimable — eliminates the fire-and-forget TOCTOU window.
          current_question_answered_by: null,
          current_question_index: nextIndex,
          scores: newScores,
          // Consume the 2x arm in the SAME atomic write as the claim it
          // doubled — a separate write could double two questions on a retry.
          ...(doubleFired ? { power_state: nextPowerState } : {}),
          question_results: [...row.question_results, questionResult],
          question_started_at: gameFinished ? null : new Date().toISOString(),
          ...(gameFinished ? { status: 'finished' } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq('id', row.id)
        .eq('status', 'active') // CAS — abort if a concurrent abandon flipped to 'abandoned'
        .eq('current_question_index', row.current_question_index)
        .is('current_question_answered_by', null)
        .select('id')
        .single();

    if (claimError || !claimed) {
      // Another player claimed it first (race condition — both were correct simultaneously).
      // Still award answer XP — the user did answer correctly.
      // The solve is real difficulty evidence even though the claim was lost;
      // dropping it while every wrong answer counts would bias the learned ELO
      // upward. Keys are per player, so the two racers never contend.
      recordQuestionElo(true);
      const raceXp = await this.xpService.awardForAnswer(userId, true, 'duel');
      return {
        correct: true,
        lostRace: true,
        xp: {
          xp_gained: raceXp.xp_gained,
          total_xp: raceXp.total_xp,
          level: raceXp.level,
          leveled_up: raceXp.leveled_up,
        },
      };
    }

    // Increment profile-level questions_answered / correct_answers
    void this.supabaseService
      .incrementQuestionStats(userId, 1)
      .catch((err) =>
        this.logger.warn(
          `[submitAnswer] incrementQuestionStats failed: ${err?.message}`,
        ),
      );

    // DOWN side (correct is always true here). The CAS makes the claim itself
    // exactly-once, but the same player may have already spent this question's
    // evidence slot on a wrong attempt — the guard, not the CAS, decides.
    recordQuestionElo(correct);

    // Award XP for correct answer
    const correctXp = await this.xpService.awardForAnswer(userId, true, 'duel');

    const gameWinner: 'host' | 'guest' | 'draw' | undefined = gameFinished
      ? role
      : undefined;

    if (gameFinished) {
      const winnerId =
        newScores.host > newScores.guest
          ? row.host_id
          : newScores.guest > newScores.host
            ? row.guest_id
            : null;
      this.finalizeDuelGame(row, newScores, winnerId, 'submit');
    }

    return {
      correct: true,
      correct_answer: question.correct_answer,
      explanation: question.explanation,
      winner: role,
      scores: newScores,
      gameFinished,
      gameWinner,
      xp: {
        xp_gained: correctXp.xp_gained,
        total_xp: correctXp.total_xp,
        level: correctXp.level,
        leveled_up: correctXp.leveled_up,
      },
    };
  }

  // ── Abandon ───────────────────────────────────────────────────────────────

  async abandonGame(userId: string, gameId: string): Promise<{ ok: boolean }> {
    const row = await this.fetchGame(gameId, userId);
    if (row.status === 'finished' || row.status === 'abandoned') {
      throw new BadRequestException('Game is already over.');
    }

    // Return ALL pool questions so they can be drawn in future games.
    const poolIds = (row.pool_question_ids ?? []).filter(Boolean);
    if (poolIds.length > 0) {
      void this.questionPoolService
        .returnUnansweredToPool(poolIds)
        .catch((err: Error) =>
          this.logger.warn(
            `[abandonGame] Failed to return questions to pool: ${err.message}`,
          ),
        );
    }

    // Reserved-state abandonment IS a forfeit — the abandoning player gets the
    // -5 ELO penalty (plan decision OV1=B). Cancel the in-memory timer too,
    // since we're handling the abandon explicitly.
    //
    // CAS-guarded: only apply ELO penalty + record no-show if WE successfully
    // flipped status from 'reserved' to 'abandoned'. The cron sweep
    // (forfeitOnReservationTimeout) and the in-memory setTimeout race against
    // us; without this guard, a concurrent cron run would also call
    // applyForfeitPenalty for the same user → -10 ELO instead of -5, plus
    // a duplicate no-show counter increment.
    if (row.status === 'reserved') {
      this.cancelReservationTimeout(gameId);
      const { data: flipped } = await this.supabaseService.client
        .from('duel_games')
        .update({
          status: 'abandoned',
          abandoned_by: userId,
          updated_at: new Date().toISOString(),
        })
        .eq('id', gameId)
        .eq('status', 'reserved') // CAS — null result = lost the race to cron/timer
        .select('id')
        .single();

      if (flipped) {
        void this.applyForfeitPenalty(userId).catch((err) =>
          this.logger.warn(
            `[abandonGame:reserved] elo penalty failed: ${err?.message}`,
          ),
        );
        // Cooldown counter — only when the user hadn't already accepted. An
        // accepted-then-left case is already penalized by ELO; counting it as
        // a no-show would be double punishment.
        const role: 'host' | 'guest' =
          row.host_id === userId ? 'host' : 'guest';
        const userAcceptedReservation =
          role === 'host' ? !!row.host_accepted_at : !!row.guest_accepted_at;
        if (!userAcceptedReservation) {
          void this.recordNoShowFor(userId, 'abandon:reserved');
        }
      }
      // Whether we flipped or lost the race, the row is now 'abandoned' (by us
      // or the concurrent forfeiter). Skip the trailing non-active update.
      return { ok: true };
    }

    // Active-state abandonment IS a forfeit — opponent wins. CAS-guarded:
    // only fire the finalize pipeline if WE successfully flipped status from
    // 'active' to 'abandoned'. A concurrent submit/timeout may have already
    // moved the row to 'finished' and run finalize itself; double-firing
    // would create duplicate match_history rows, double-count wins, etc.
    if (row.status === 'active' && row.guest_id) {
      const { data: updated } = await this.supabaseService.client
        .from('duel_games')
        .update({
          status: 'abandoned',
          abandoned_by: userId,
          updated_at: new Date().toISOString(),
        })
        .eq('id', gameId)
        .eq('status', 'active') // CAS — null result = lost the race
        .select('id')
        .single();

      if (updated) {
        const winnerId = row.host_id === userId ? row.guest_id : row.host_id;
        // Mark the abandoner on the row used downstream by finalize (ELO snapshots).
        const finalizedRow: DuelGameRow = { ...row, abandoned_by: userId };
        this.finalizeDuelGame(finalizedRow, row.scores, winnerId, 'abandon');
      }
      return { ok: true };
    }

    // Non-active states (waiting / reserved / pre-active invite-code): no
    // scores counted, no winner declared, just clean up the row.
    await this.supabaseService.client
      .from('duel_games')
      .update({
        status: 'abandoned',
        abandoned_by: userId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', gameId);

    return { ok: true };
  }

  // ── Question timeout ──────────────────────────────────────────────────────

  /** Called by controller when the 30s client timer expires. Idempotent — safe to call from both players. */
  async timeoutQuestion(
    userId: string,
    gameId: string,
    questionIndex: number,
  ): Promise<{ ok: boolean }> {
    const row = await this.fetchGame(gameId, userId);
    if (row.status !== 'active') return { ok: false };
    if (row.current_question_index !== questionIndex) return { ok: true }; // already advanced
    await this.advanceTimedOutQuestion(row);
    return { ok: true };
  }

  /** Atomically advance a question that has timed out. CAS-safe — called by both the timeout endpoint and the cron. */
  async advanceTimedOutQuestion(row: DuelGameRow): Promise<void> {
    const nextIndex = row.current_question_index + 1;
    // Skips extend the budget so a skip never shortens the duel.
    const gameFinished = nextIndex >= this.effectiveMaxQuestions(row);
    const question = row.questions[row.current_question_index];

    const timedOutResult: DuelQuestionResult = {
      index: row.current_question_index,
      winner: null,
      question_text: question?.question_text ?? '',
      correct_answer: question?.correct_answer ?? '',
      host_answer: null,
      guest_answer: null,
      host_answer_ms: null,
      guest_answer_ms: null,
      tags: question?.analytics_tags,
    };

    // .select().single() is REQUIRED, not decoration: without it supabase-js
    // returns {data:null, error:null} for a 0-row match, so a LOST CAS is
    // indistinguishable from a won one. Both clients fire /timeout when the
    // question expires, so both would fall through to finalizeDuelGame below
    // and duplicate match_history, duel_wins, DUEL_WIN XP and notifications.
    // (submitAnswer's CAS already uses this shape — this one didn't.)
    const { data: advanced, error } = await this.supabaseService.client
      .from('duel_games')
      .update({
        current_question_index: nextIndex,
        current_question_answered_by: null,
        question_results: [...row.question_results, timedOutResult],
        question_started_at: gameFinished ? null : new Date().toISOString(),
        ...(gameFinished ? { status: 'finished' } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id)
      .eq('status', 'active') // CAS: abort if a concurrent abandon flipped to 'abandoned'
      .eq('current_question_index', row.current_question_index) // CAS: no-op if already advanced
      .select('id')
      .single();

    if (error || !advanced) {
      // A concurrent timeout (or a skip) already advanced this question — the
      // winner of that race owns the finalize. Silent on the CAS-loss path;
      // only a real error is worth a warning.
      if (error && error.code !== 'PGRST116') {
        this.logger.warn(
          `Failed to advance timed-out question for game ${row.id}: ${error.message}`,
        );
      }
      return;
    }

    // Fire-and-forget: duel timeouts were never recorded — bump times_timed_out
    // for the question that just timed out. recordAnswerOutcome no-ops on a
    // null/undefined id, so the optional-chained id is safe for empty slots.
    void this.supabaseService
      .recordAnswerOutcome(question?.id, false, true, null)
      .catch(() => {});

    if (gameFinished && row.guest_id) {
      const winnerId =
        row.scores.host > row.scores.guest
          ? row.host_id
          : row.scores.guest > row.scores.host
            ? row.guest_id
            : null;
      this.finalizeDuelGame(row, row.scores, winnerId, 'timeout');
    }
  }

  /**
   * Shared finalize pipeline for duels that end via submit OR timeout. Runs
   * fire-and-forget:
   *   1. Save match_history with game reference + correct match_mode
   *   2. Send result notifications
   *   3. Per-player: increment wins (if winner), award DUEL_WIN XP (if winner),
   *      update daily streak, add mode played, check+award achievements,
   *      send achievement notifications
   *
   * Before this refactor the timeout path skipped steps 2-3 entirely, so
   * timeout-finalized duels did not increment duel_wins/logo_duel_wins nor
   * trigger duel_5/50/100_wins achievements — visible inconsistency once the
   * profile Ratings card started surfacing duel_wins.
   */
  private finalizeDuelGame(
    row: DuelGameRow,
    scores: { host: number; guest: number },
    winnerId: string | null,
    source: 'submit' | 'timeout' | 'abandon',
  ): void {
    // Release any 2x that never fired, refunding the charge — a player must
    // never lose a power that didn't double anything (founder ruling). Runs
    // before the guest guard: a host can hold an armed 2x in a duel that ends
    // without a guest.
    void this.releaseUnfiredDoubles(row).catch((err) =>
      this.logger.warn(
        `[finalize] releaseUnfiredDoubles failed for ${row.id}: ${err?.message}`,
      ),
    );

    if (!row.guest_id) return;
    const guestId = row.guest_id;

    // Fire-and-forget: snapshot both players' ELO into duel_games so the
    // endscreen can render the meta strip. The duel itself doesn't currently
    // move ELO (no per-duel formula yet), so before == after for normal
    // outcomes; the forfeit/no-show path mutates profile.elo BEFORE this runs,
    // which is captured here as the "after" value. We can't reconstruct the
    // "before" for forfeit retroactively, so for the forfeit path elo_before
    // is set to elo_after + FORFEIT_ELO_PENALTY for the abandoner (floored at
    // 500 to mirror the penalty floor). Non-abandoner stays flat.
    void this.writeEndscreenEloSnapshot(
      row.id,
      row.host_id,
      guestId,
      row.abandoned_by ?? null,
    ).catch((err) =>
      this.logger.warn(
        `[duel:${source}] elo snapshot write failed: ${err?.message}`,
      ),
    );

    // Fire-and-forget: save match_history with correct match_mode
    void (async () => {
      const [hostName, guestName] = await Promise.all([
        this.getUsername(row.host_id),
        this.getUsername(guestId),
      ]);
      await this.supabaseService.saveMatchResult({
        player1_id: row.host_id,
        player2_id: guestId,
        player1_username: hostName,
        player2_username: guestName,
        winner_id: winnerId,
        player1_score: scores.host,
        player2_score: scores.guest,
        match_mode: row.game_type === 'logo' ? 'logo_duel' : 'duel',
        game_ref_id: row.id,
        game_ref_type: 'duel',
      });
    })().catch((e) =>
      this.logger.warn(
        `[duel:${source}] match history save failed: ${e?.message}`,
      ),
    );

    // Fire-and-forget: send duel result notifications
    void this.sendDuelResultNotifications(row, scores, winnerId).catch((err) =>
      this.logger.warn(
        `[duel:${source}] duel result notification failed: ${err?.message}`,
      ),
    );

    // Per-player: increment wins, award XP, check achievements
    for (const playerId of [row.host_id, guestId].filter(Boolean) as string[]) {
      void (async () => {
        try {
          const isWinner = playerId === winnerId;
          if (isWinner) {
            await this.supabaseService.incrementDuelWins(
              playerId,
              row.game_type as 'standard' | 'logo',
            );
            await this.xpService.award(
              playerId,
              'duel_win',
              XP_VALUES.DUEL_WIN,
              { mode: 'duel' },
            );
          }
          const duelWins = isWinner
            ? await this.supabaseService.getDuelWinCount(playerId, 'standard')
            : undefined;
          const duelGames = await this.supabaseService.getDuelGameCount(
            playerId,
            'standard',
          );
          const { current_daily_streak: dailyStreak } =
            await this.supabaseService.updateDailyStreak(playerId);
          const modesPlayed = await this.supabaseService.addModePlayed(
            playerId,
            'duel',
          );

          const awardedIds = await this.achievementsService.checkAndAward(
            playerId,
            {
              duelWins,
              duelGamesPlayed: duelGames,
              dailyStreak,
              modesPlayed,
            },
          );
          if (awardedIds.length > 0) {
            const awarded = await this.achievementsService.getByIds(awardedIds);
            for (const ach of awarded) {
              await this.notificationsService.create({
                userId: playerId,
                type: 'achievement_unlocked',
                title: 'Achievement unlocked!',
                body: `${ach.name} — ${ach.description}`,
                icon: ach.icon || '🏅',
                route: '/profile',
                metadata: { achievementId: ach.id, achievementName: ach.name },
                skipPush: true,
              });
            }
          }
        } catch (e) {
          this.logger.warn(
            `[duel:${source}] Achievement check failed for ${playerId}: ${(e as Error)?.message}`,
          );
        }
      })();
    }
  }

  // ── Notification helpers ──────────────────────────────────────────────────

  private async sendDuelResultNotifications(
    row: { host_id: string; guest_id: string | null; game_type: string },
    scores: { host: number; guest: number },
    winnerId: string | null,
  ): Promise<void> {
    if (!row.guest_id) return;

    const [hostProfile, guestProfile] = await Promise.all([
      this.supabaseService.getProfile(row.host_id),
      this.supabaseService.getProfile(row.guest_id),
    ]);

    const hostName = hostProfile?.username ?? 'Player 1';
    const guestName = guestProfile?.username ?? 'Player 2';
    const modeLabel = row.game_type === 'logo' ? 'Logo Duel' : 'Duel';
    const route = row.game_type === 'logo' ? '/duel?mode=logo' : '/duel';

    for (const playerId of [row.host_id, row.guest_id]) {
      const isHost = playerId === row.host_id;
      const opponentName = isHost ? guestName : hostName;
      const myScore = isHost ? scores.host : scores.guest;
      const theirScore = isHost ? scores.guest : scores.host;
      const won = playerId === winnerId;
      const draw = winnerId === null;

      const title = draw
        ? `Draw ${myScore}-${theirScore} vs ${opponentName}`
        : won
          ? `You beat ${opponentName} ${myScore}-${theirScore}!`
          : `You lost ${myScore}-${theirScore} to ${opponentName}`;

      const icon = draw ? '🤝' : won ? '🎯' : '😔';

      await this.notificationsService.create({
        userId: playerId,
        type: 'duel_result',
        title,
        body: modeLabel,
        icon,
        route,
        metadata: { opponentName, myScore, theirScore, won, draw },
        skipPush: true,
      });
    }
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async fetchGame(
    gameId: string,
    userId: string,
    omitDeck = false,
  ): Promise<DuelGameRow> {
    const { data, error } = await this.supabaseService.client
      .from('duel_games')
      // Slim reads exclude the immutable deck columns — by far the row's
      // heaviest bytes — so poll ticks stop re-downloading them (W2-B).
      .select(omitDeck ? SLIM_GAME_COLUMNS : '*')
      .eq('id', gameId)
      .single();

    if (error || !data) throw new NotFoundException('Duel not found.');
    // Slim rows genuinely lack `questions`/`pool_question_ids`; the omitDeck
    // flag threaded into toPublicView guarantees they're never read. The
    // double cast is forced by supabase-js: a runtime-selected column string
    // defeats its literal-type select parser.
    const row = data as unknown as DuelGameRow;
    if (row.host_id !== userId && row.guest_id !== userId) {
      throw new ForbiddenException('You are not a participant in this duel.');
    }
    return row;
  }

  private async drawQuestionsForType(
    gameType: DuelGameType,
    hostId: string,
  ): Promise<GeneratedQuestion[]> {
    if (gameType === 'logo') {
      const logos =
        await this.logoQuizService.drawLogosForTeamMode(PREFETCH_COUNT);
      return logos.map(
        (l) =>
          ({
            id: l.id,
            question_text: 'Identify this football club',
            correct_answer: l.correct_answer,
            explanation: '',
            category: 'LOGO_QUIZ',
            difficulty: l.difficulty,
            image_url: l.image_url,
            original_image_url: l.original_image_url,
            question_elo: l.question_elo,
          }) as GeneratedQuestion & {
            image_url: string;
            original_image_url: string;
            question_elo?: number;
          },
      );
    }
    const seenIds = await this.supabaseService
      .getSeenQuestionIds(hostId)
      .catch(() => [] as string[]);
    return this.questionPoolService.drawForDuel(PREFETCH_COUNT, seenIds);
  }

  private async getUsername(userId: string): Promise<string> {
    const profile = await this.supabaseService.getProfile(userId);
    return profile?.username ?? 'Unknown';
  }

  private async getLogoPoolCutoff(): Promise<number | null> {
    return this.logoQuizService.getFreePoolCutoff();
  }

  private toPublicView(
    row: DuelGameRow,
    myUserId: string,
    hostUsername: string,
    guestUsername: string | null,
    freePoolCutoff?: number | null,
    omitDeck = false,
  ): DuelPublicView {
    const myRole: 'host' | 'guest' =
      row.host_id === myUserId ? 'host' : 'guest';

    const isLogo = row.game_type === 'logo';
    // Slim (omit_deck) rows are fetched without the deck, so the current
    // question cannot (and must not) be built — the client re-uses the copy
    // it cached from its initial full fetch.
    const currentQuestion = omitDeck
      ? undefined
      : this.toPublicQuestion(row.questions, row.current_question_index);

    // Enrich question results with is_pro_logo for logo duels
    const questionResults =
      isLogo && freePoolCutoff != null
        ? row.question_results.map((r) => {
            const q = row.questions[r.index] as any;
            const qElo = q?.question_elo as number | undefined;
            return {
              ...r,
              is_pro_logo: qElo != null ? qElo > freePoolCutoff : false,
            };
          })
        : row.question_results;

    // Build the optional reservation block for the floating queue widget.
    // Only present when the game is currently in the 10s tap-to-enter window.
    const reservation =
      row.status === 'reserved' && row.reserved_at
        ? (() => {
            const reservedAtMs = new Date(row.reserved_at).getTime();
            const elapsed = Date.now() - reservedAtMs;
            const remaining = Math.max(0, RESERVATION_WINDOW_MS - elapsed);
            return {
              reservedAt: row.reserved_at,
              secondsRemaining: Math.ceil(remaining / 1000),
              hostAccepted: !!row.host_accepted_at,
              guestAccepted: !!row.guest_accepted_at,
            };
          })()
        : undefined;

    // Endscreen fields — only meaningful once the duel has resolved. Always
    // emit the keys (with null) so the frontend has a stable shape to read.
    const myProfileId = myRole === 'host' ? row.host_id : row.guest_id;
    const oppEloAfter =
      myRole === 'host' ? row.guest_elo_after : row.host_elo_after;
    const myEloBefore =
      myRole === 'host' ? row.host_elo_before : row.guest_elo_before;
    const myEloAfter =
      myRole === 'host' ? row.host_elo_after : row.guest_elo_after;
    const abandonedBy: 'me' | 'opponent' | null =
      row.abandoned_by == null
        ? null
        : row.abandoned_by === myProfileId
          ? 'me'
          : 'opponent';

    return {
      id: row.id,
      status: row.status,
      inviteCode: row.invite_code,
      myRole,
      myUserId,
      hostUsername,
      guestUsername,
      scores: row.scores,
      // OMIT the key (not null) in slim mode — the client must distinguish
      // "not shipped, keep your cached question" from "there is no question".
      ...(omitDeck ? {} : { currentQuestion }),
      currentQuestionIndex: row.current_question_index,
      questionResults,
      hostReady: row.host_ready,
      guestReady: row.guest_ready,
      gameType: row.game_type,
      questionStartedAt: row.question_started_at,
      questionTimeMs: QUESTION_TIME_MS,
      serverNow: new Date().toISOString(),
      abandonedBy,
      myEloBefore: myEloBefore ?? null,
      myEloAfter: myEloAfter ?? null,
      opponentEloAfter: oppEloAfter ?? null,
      // Powers (v3 Phase 2), from THIS viewer's perspective. The opponent's
      // armed 2x is deliberately visible: hidden-information losses read as
      // cheating, and visible arming invites counter-arming.
      powers: (() => {
        const st = normalizePowerState(row.power_state);
        const mine = myRole === 'host' ? st.host : st.guest;
        const theirs = myRole === 'host' ? st.guest : st.host;
        return {
          myArmed2x: mine.armed2x === true,
          opponentArmed2x: theirs.armed2x === true,
          myUsed: {
            skip: mine.skips ?? 0,
            double_points: mine.doubles ?? 0,
            letter_reveal: mine.reveals ?? 0,
          },
        };
      })(),
      ...(reservation ? { reservation } : {}),
    };
  }

  private toPublicQuestion(
    questions: GeneratedQuestion[],
    index: number,
  ): DuelPublicQuestion | null {
    const q = questions[index];
    if (!q) return null;
    // Forward image_url whenever present — not gated on game type. LOGO_QUIZ
    // questions appear in *standard* duels too (DUEL_CATEGORIES), and their
    // crest is the question; gating on the logo-duel flag dropped it.
    const imageUrl = (q as GeneratedQuestion & { image_url?: string })
      .image_url;
    // Per-category meta, whitelisted field-by-field (see DuelPublicQuestion).
    //  • GUESS_SCORE: ship only the non-answer fields so the client renders
    //    real teams + crests. NEVER ship home_score/away_score — both racers
    //    see this live question, so the score is the answer.
    //  • PLAYER_ID: the career rail is the question body itself; omitting it
    //    left <so-body-player-id> on its bare-question_text fallback.
    const rawMeta = (
      q as GeneratedQuestion & { meta?: Record<string, unknown> }
    ).meta;
    type CareerRail = NonNullable<DuelPublicQuestion['meta']>['career'];
    const career = Array.isArray(rawMeta?.['career'])
      ? (rawMeta['career'] as CareerRail)
      : undefined;
    const safeMeta: DuelPublicQuestion['meta'] | undefined =
      rawMeta && (rawMeta['home_team'] || career)
        ? {
            ...(rawMeta['home_team']
              ? {
                  home_team: rawMeta['home_team'] as string,
                  away_team: rawMeta['away_team'] as string,
                  competition: rawMeta['competition'] as string,
                  date: rawMeta['date'] as string,
                }
              : {}),
            ...(career ? { career } : {}),
          }
        : undefined;
    return {
      index,
      id: q.id,
      question_text: q.question_text,
      explanation: '', // revealed only after question is won
      category: q.category,
      difficulty: q.difficulty,
      ...(imageUrl ? { image_url: imageUrl } : {}),
      ...(safeMeta ? { meta: safeMeta } : {}),
    };
  }
}
