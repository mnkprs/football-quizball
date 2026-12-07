import {
  BadRequestException,
  ConflictException,
  Injectable,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { AchievementsService } from '../achievements/achievements.service';
import { CacheService } from '../cache/cache.service';
import { RedisService } from '../redis/redis.service';
import { XpService } from '../xp/xp.service';
import { PowersService } from '../powers/powers.service';
import type { Difficulty } from '../common/interfaces/question.interface';
import type {
  LogoQuestion,
  LogoQuestionPublic,
  LogoQuizAnswerResult,
} from './logo-quiz.types';

/** Flat Points price to keep a broken streak (normal mode, once per run). */
export const STREAK_SAVE_COST = 30;
/** Below this many players with a recorded streak, no percentile is shown. */
export const STREAK_PERCENTILE_MIN_PLAYERS = 100;
/** A break must lose at least this streak to be offered a save. */
const STREAK_SAVE_MIN = 5;

/**
 * Logo Quiz questions are seeded into question_pool with category='LOGO_QUIZ'.
 *
 * Two difficulty tiers:
 *   EASY → text-removed logo (image_url = easy erasure)
 *   HARD → flipped + grayscale logo (image_url = hard erasure)
 *
 * The correct image_url is baked into the question JSONB at seed time.
 */
@Injectable()
export class LogoQuizService {
  private readonly logger = new Logger(LogoQuizService.name);
  /**
   * The N easiest LOGO_QUIZ rows by question_elo (the full pool is ~3,150).
   * Bounds Logo Duel draws and the signed-out anon pool only: solo logo quiz
   * serves every crest to every player (ADR 0001).
   */
  private static readonly FREE_LOGO_POOL_SIZE = 300;
  private static readonly CUTOFF_CACHE_KEY = 'logo:free_pool_cutoff';
  private static readonly CUTOFF_CACHE_TTL = 3600; // 1 hour

  /**
   * Minimum think time (ms) before a logo-quiz answer can be accepted.
   * Below this threshold the server rejects the submission as too-fast.
   *   • EASY: 400ms — image recognition + tap on the searchable list
   *   • HARD: 600ms — flipped/desaturated image takes longer to identify
   * The goal isn't to block perfect-speed cheats (a patient bot can wait out
   * the threshold) but to force cheaters into the speed band where the
   * anomaly flagger can detect sustained unnatural accuracy.
   */
  private static readonly MIN_THINK_MS: Record<'EASY' | 'HARD', number> = {
    EASY: 400,
    HARD: 600,
  };
  /**
   * NOTE: there is intentionally NO server-side per-question max-time
   * enforcement here (unlike solo.service). An earlier "C3" guard forced a
   * timeout when `Date.now() - servedAt > 33s`, but that is unsound for
   * logo-quiz because the client PREFETCHES the next question while the user
   * is still reading the previous reveal — so `servedAt` is stamped at prefetch
   * time, not when the question is actually presented (see SERVED_KEY_TTL_SEC
   * below and prefetchNextQuestion in logo-quiz.ts). `Date.now() - servedAt`
   * therefore overstates think time by however long the user lingered on prior
   * reveals, and the guard mis-scored legitimate in-time answers as timeouts
   * (a correct answer marked wrong + ELO penalty). The client's own 30s timer
   * starts at presentation and is the only accurate deadline signal, so the
   * timeout verdict trusts the client `timed_out` flag (see
   * isEffectivelyTimedOut) — and even then, a typed answer auto-submitted by
   * that timer is still graded on merit (a correct buzzer-beater counts).
   * Anti-cheat backstops remain: the served-at binding (forgery/replay), the
   * MIN_THINK too-fast check (which covers timed-out submits too), and the
   * anomaly flagger.
   */
  /**
   * Telemetry-only threshold (NOT used in the scoring verdict). Marks the
   * server-measured elapsed beyond which an in-time active submit would have
   * been wrongly forced to time out under the removed C3 guard — logged so the
   * frequency of prefetch staleness is observable. Mirrors the old 33s window.
   */
  private static readonly STALE_SERVE_LOG_MS = 33_000;
  /**
   * Redis key TTL for question-served tracking.
   *
   * Must cover the worst-case gap between markServed() and submitAnswer().
   * That window is NOT just the 30s question timer — `prefetchNextQuestion()`
   * on the frontend (logo-quiz.ts) fires markServed for Q_next *while the user
   * is still on the reveal of Q_current*. So the clock has to survive:
   *   prefetch → reveal idle → app backgrounded → user taps Next → 30s timer.
   *
   * 120s used to be "2× longest timer" which assumed markServed ran when the
   * question was shown. The prefetch flow broke that assumption and produced
   * `logo_answer_unbound_question` 400s whenever a user paused on the reveal
   * (phone locked, scrolled away, etc.) for >120s. 30 min is comfortably above
   * any plausible pause while still bounding the replay window.
   */
  private static readonly SERVED_KEY_TTL_SEC = 1800;

  /**
   * Crest levels by the fixed seed-time question_pool.question_elo (labels in
   * scripts/seed-logo-composite-difficulty.ts), with the pick weight in %.
   */
  private static readonly LEVEL_BANDS: ReadonlyArray<{
    level: Difficulty;
    weight: number;
    min: number;
    max: number;
  }> = [
    { level: 'EASY', weight: 50, min: 400, max: 799 },
    { level: 'MEDIUM', weight: 30, min: 800, max: 1299 },
    { level: 'HARD', weight: 20, min: 1300, max: 2000 },
  ];
  /** Seen-crest set, streak and session-max keys; refreshed on every write. */
  private static readonly SESSION_TTL_SEC = 4 * 3600;
  /** How long a broken streak stays buyable. */
  private static readonly PARKED_TTL_SEC = 600;
  /** How long a graded reply is kept for a retried submission. */
  private static readonly ANSWER_REPLAY_TTL_SEC = 600;
  private static readonly STREAK_DIST_CACHE_KEY = 'logo:streak_distribution';
  private static readonly STREAK_DIST_CACHE_TTL = 3600;

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly achievementsService: AchievementsService,
    private readonly cacheService: CacheService,
    private readonly redisService: RedisService,
    private readonly xpService: XpService,
    private readonly powersService: PowersService,
  ) {}

  /** question_elo of the FREE_LOGO_POOL_SIZE-th easiest crest. Used by Logo
   *  Duel and the signed-out anon pool; the solo draw no longer caps by it. */
  async getFreePoolCutoff(): Promise<number | null> {
    const poolSize = LogoQuizService.FREE_LOGO_POOL_SIZE;
    const cacheKey = `${LogoQuizService.CUTOFF_CACHE_KEY}:${poolSize}`;
    const cached = await this.cacheService.get<number>(cacheKey);
    if (cached !== undefined) return cached;

    const { data, error } = await this.supabaseService.client.rpc(
      'get_free_logo_cutoff',
      {
        p_pool_size: poolSize,
      },
    );

    if (error || data === null || data === undefined) return null;
    const cutoff = data as number;
    await this.cacheService.set(
      cacheKey,
      cutoff,
      LogoQuizService.CUTOFF_CACHE_TTL,
    );
    return cutoff;
  }

  /** Session-end Points drip passthrough (see PowersService.grantSessionDrip). */
  grantSessionDrip(userId: string, sessionId: string) {
    return this.powersService.grantSessionDrip(userId, sessionId, 'logo_quiz');
  }

  /**
   * Draw a crest by a weighted level roll (50% easy / 30% medium / 20% hard,
   * random inside the level). With a session_id, crests already served in
   * that session are excluded until the reachable pool is exhausted.
   */
  async getQuestion(
    userId: string,
    difficulty?: Difficulty,
    hardcore = false,
    sessionId?: string,
  ): Promise<LogoQuestionPublic> {
    const profile = await this.supabaseService.getProfile(userId);
    if (!profile) throw new NotFoundException('Profile not found');
    // Every crest is open to every player (ADR 0001): no free-pool cap here.

    const seenKey = sessionId ? this.seenKey(userId, sessionId) : null;
    const seen = seenKey
      ? await this.redisService.client.smembers(seenKey)
      : [];
    let drawn = await this.drawCrest(seen, difficulty);
    if (drawn === 'error') {
      // A failed draw is not an exhausted pool: keep the session's seen set.
      throw new ServiceUnavailableException(
        'Logo quiz temporarily unavailable. Please retry.',
      );
    }
    if (!drawn && seen.length) {
      // Every reachable crest was served this session: start the rotation over.
      await this.redisService.del(seenKey!);
      drawn = await this.drawCrest([], difficulty);
    }
    if (!drawn || drawn === 'error') {
      throw new NotFoundException('No logo questions available');
    }

    const pub = this.toPublicQuestion(
      this.mapQuestion(drawn.row, drawn.difficulty, hardcore),
      drawn.questionElo,
    );
    await this.markServed(userId, pub.id, hardcore);
    if (seenKey) {
      await this.redisService.client.sadd(seenKey, pub.id);
      await this.redisService.client.expire(
        seenKey,
        LogoQuizService.SESSION_TTL_SEC,
      );
    }
    return pub;
  }

  /** One draw attempt: rolled level, then each easier level, then each harder
   *  level, then the categorical draw_questions fallback. Null when everything is empty;
   *  'error' when nothing was drawn and any RPC failed. */
  private async drawCrest(
    excludeIds: string[],
    difficulty?: Difficulty,
  ): Promise<
    { row: any; difficulty: Difficulty; questionElo?: number } | null | 'error'
  > {
    const client = this.supabaseService.client;
    const exclude = excludeIds.length ? excludeIds : null;
    const bands = LogoQuizService.LEVEL_BANDS;
    let failed = false;
    let roll = Math.random() * 100;
    let rolled = bands.findIndex((b) => (roll -= b.weight) < 0);
    if (rolled < 0) rolled = bands.length - 1; // float edge at roll ~= 100

    // Rolled band, then each easier one, then the harder ones: an empty band
    // must never send the caller to reset the run while unseen crests remain.
    const order = [
      ...bands.slice(0, rolled + 1).reverse(),
      ...bands.slice(rolled + 1),
    ];
    for (const band of order) {
      // An even-width band makes target+range reach max+1; p_max_elo trims
      // it so neighbouring bands never share a crest.
      const target = Math.ceil((band.min + band.max) / 2);
      const { data, error } = await client.rpc('draw_logo_questions_by_elo', {
        p_target_elo: target,
        p_range: target - band.min,
        p_count: 1,
        p_exclude_ids: exclude,
        p_max_elo: band.max,
      });
      if (error) failed = true;
      else if (data?.length) {
        return {
          row: data[0],
          difficulty: data[0].difficulty as Difficulty,
          questionElo: data[0].question_elo,
        };
      }
    }

    // Last resort: categorical difficulty draw
    for (const fallback of [
      difficulty ?? bands[rolled].level,
      'EASY',
      'HARD',
    ] as Difficulty[]) {
      const { data: fb, error } = await client.rpc('draw_questions', {
        p_category: 'LOGO_QUIZ',
        p_difficulty: fallback,
        p_count: 1,
        p_exclude_ids: exclude,
        p_max_elo: null,
      });
      if (error) failed = true;
      else if (fb?.length) return { row: fb[0], difficulty: fallback };
    }
    return failed ? 'error' : null;
  }

  /** Record server time when a logo question was handed to a user. A hardcore
   *  serve ALSO writes a sidecar marker (same TTL) that PowersService checks
   *  so letter_reveal can't be laundered through mode='logo_quiz' on a
   *  question actually served into a hardcore run (spec §2: hardcore is
   *  powers-free, enforced server-side). */
  private async markServed(userId: string, questionId: string, hardcore = false): Promise<void> {
    if (hardcore) {
      await this.redisService.set(
        `logo:served:hardcore:${userId}:${questionId}`,
        true,
        LogoQuizService.SERVED_KEY_TTL_SEC,
      );
    }
    await this.redisService.set(
      this.servedKey(userId, questionId),
      Date.now(),
      LogoQuizService.SERVED_KEY_TTL_SEC,
    );
  }

  /**
   * Strip answer-revealing fields before serving a question to the client.
   * team_name / slug / league / country / original_image_url all reveal the
   * answer and must only appear in the POST /answer response.
   */
  private toPublicQuestion(
    full: LogoQuestion,
    questionElo?: number,
  ): LogoQuestionPublic {
    return {
      id: full.id,
      difficulty: full.difficulty,
      image_url: full.image_url,
      ...(questionElo !== undefined ? { question_elo: questionElo } : {}),
    };
  }

  /** Redis key for tracking when a logo question was served to a user. */
  private servedKey(userId: string, questionId: string): string {
    return `logo:served:${userId}:${questionId}`;
  }

  /** Session-scoped Redis keys (session ids are client-generated, so every
   *  key is also scoped to the user). */
  private seenKey(userId: string, sessionId: string): string {
    return `logo:seen:${userId}:${sessionId}`;
  }
  private streakKey(userId: string, sessionId: string, hardcore: boolean): string {
    return `logo:streak:${userId}:${hardcore ? 'hardcore' : 'normal'}:${sessionId}`;
  }
  private streakMaxKey(userId: string, sessionId: string): string {
    return `logo:streak_max:${userId}:${sessionId}`;
  }
  private closedKey(userId: string, sessionId: string): string {
    return `logo:closed:${userId}:${sessionId}`;
  }
  private parkedKey(userId: string, sessionId: string): string {
    return `logo:streak_parked:${userId}:${sessionId}`;
  }
  /** The graded reply for a crest, replayed to a retry whose reply was lost. */
  private answeredKey(userId: string, questionId: string): string {
    return `logo:answered:${userId}:${questionId}`;
  }

  /**
   * Validate an answer and record it. Solo logo quiz is unrated: the ELO
   * columns are frozen (elo_change is always 0). With a session_id the server
   * keeps the run's streak.
   */
  async submitAnswer(
    userId: string,
    questionId: string,
    answer: string,
    timedOut = false,
    hardcore = false,
    sessionId?: string,
  ): Promise<LogoQuizAnswerResult> {
    const profile = await this.supabaseService.getProfile(userId);
    if (!profile) throw new ForbiddenException('Profile not found');

    const logoElo = hardcore
      ? profile.logo_quiz_hardcore_elo
      : profile.logo_quiz_elo;
    const profileBest =
      (hardcore
        ? profile.logo_quiz_hardcore_best_streak
        : profile.logo_quiz_best_streak) ?? 0;

    // Phase 2C unified LOGO_QUIZ ids (qp.id == what jsonb.id used to be for
    // LOGO rows). Phase 2D stripped the jsonb `id` key entirely. The client
    // sends back the unified id it got from getQuestion; we look up directly
    // by pool row id.
    const client = this.supabaseService.client;
    const { data } = await client
      .from('question_pool')
      .select('id, question, difficulty, question_elo, image_url')
      .eq('category', 'LOGO_QUIZ')
      .eq('id', questionId)
      .maybeSingle();

    if (!data) throw new NotFoundException('Question not found');

    const correctAnswer = data.question.correct_answer as string;
    const meta = (data.question.meta ?? {}) as {
      slug?: string;
      league?: string;
      country?: string;
      original_image_url?: string;
    };
    const topLevelImageUrl = (data as unknown as { image_url?: string })
      .image_url;
    const originalImageUrl = meta.original_image_url ?? topLevelImageUrl ?? '';
    const difficulty = data.difficulty as Difficulty;

    // Anti-cheat binding check: verify THIS user was served THIS question.
    // Without this, any authenticated user could submit any question_id they
    // obtain and read correct_answer + original_image_url + team_metadata off
    // the POST /answer reveal path — the leak-strip fix would be defeated.
    //
    // Implementation: getQuestion writes a Redis key (120s TTL) per
    // (user, question_id). Submission must find that key.
    //   • Key present → record servedAt for the speed check below.
    //   • Key absent (Redis responsive) → user never legitimately played
    //     this question. REJECT with 400.
    //   • Redis unreachable (throws) → C2 fix (was fail-open):
    //     fail-CLOSED with 503 so the client retries once Redis recovers.
    //     The previous fail-open posture let any attacker forge question_ids
    //     during Redis instability (or DoS Redis themselves) and read the
    //     correct_answer + original_image_url off the reveal path. Logo-quiz
    //     downtime during a Redis outage is acceptable; answer-reveal forgery
    //     is not.
    let servedAt: number | null = null;
    try {
      const raw = await this.redisService.get<number>(
        this.servedKey(userId, questionId),
      );
      servedAt = raw ?? null;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        JSON.stringify({
          event: 'logo_binding_check_unavailable',
          userId,
          questionId,
          reason: msg,
        }),
      );
      // Body must not leak the correct answer or image URL on this path.
      throw new ServiceUnavailableException(
        'Logo quiz temporarily unavailable. Please retry.',
      );
    }

    if (servedAt === null) {
      // A retry after a lost reply gets the first verdict, never a regrade.
      const replay = await this.redisService
        .get<LogoQuizAnswerResult>(this.answeredKey(userId, questionId))
        .catch(() => undefined);
      if (replay) return replay;
      this.logger.warn(
        JSON.stringify({
          event: 'logo_answer_unbound_question',
          userId,
          questionId,
        }),
      );
      // No body leaks the answer on this path.
      throw new BadRequestException(
        'Question not served to this user or session expired',
      );
    }

    // Timeout verdict — trust the CLIENT's `timed_out` flag (+ the explicit
    // 'TIMEOUT' no-answer sentinel), NOT the server clock. The client's 30s
    // timer starts when the question is presented and is the only accurate
    // deadline signal; `Date.now() - servedAt` is unreliable because servedAt
    // is stamped at prefetch time (see the MAX_THINK note + SERVED_KEY_TTL_SEC
    // above). elapsedMs is still computed for the too-fast guard and telemetry.
    const elapsedMs = Date.now() - Number(servedAt);
    const timedOutVerdict = LogoQuizService.isEffectivelyTimedOut(
      answer,
      timedOut,
    );

    // Falsifiable telemetry: an in-time active submit (client timed_out=false)
    // whose server-measured elapsed exceeds the old 33s C3 window is exactly
    // the case the removed guard used to mis-score as a timeout. Logging it
    // (a) confirms the fix is exercised and (b) quantifies how often prefetch
    // staleness occurs — without spamming a line on every submit.
    if (
      !timedOut &&
      answer !== 'TIMEOUT' &&
      elapsedMs > LogoQuizService.STALE_SERVE_LOG_MS
    ) {
      this.logger.log(
        JSON.stringify({
          event: 'logo_answer_prefetch_stale_serve',
          userId,
          questionId,
          difficulty,
          elapsedMs,
          clientTimedOut: timedOut,
        }),
      );
    }

    // Speed check: too-fast submissions are rejected with correct_answer
    // withheld so the bot gains no information. Applies to every submission
    // that will be merit-graded — including timed-out ones, now that a typed
    // buzzer-beater can score (without this, timed_out=true would be a free
    // bypass of the min-think gate). Only the bare no-answer sentinel skips
    // it (never graded, so there is nothing to farm). NOTE: elapsedMs is
    // measured from (prefetch) serve time, so for a prefetched question it is
    // large and this never fires — by design it only catches an instant
    // answer on the first, non-prefetched question of a session; a legitimate
    // timeout auto-submit arrives ≥30s after serve and can never trip it.
    if (answer !== 'TIMEOUT') {
      const threshold =
        LogoQuizService.MIN_THINK_MS[difficulty === 'HARD' ? 'HARD' : 'EASY'];
      if (elapsedMs < threshold) {
        this.logger.warn(
          JSON.stringify({
            event: 'logo_answer_too_fast',
            userId,
            difficulty,
            elapsedMs,
            threshold,
          }),
        );
        // A rejected answer neither advances nor breaks the streak.
        const streak = sessionId
          ? Number(
              await this.redisService.get<number>(
                this.streakKey(userId, sessionId, hardcore),
              ),
            ) || 0
          : 0;
        return {
          correct: false,
          timed_out: false,
          // Withhold the answer — don't hand the bot what it's fishing for.
          correct_answer: '',
          elo_before: logoElo,
          elo_after: logoElo,
          elo_change: 0,
          streak,
          best_streak: profileBest,
          streak_bonus_xp: 0,
          rejected_too_fast: true,
        };
      }
    }

    // Grade on merit even when the clock ran out: the client auto-submits
    // whatever the player had typed when the 30s timer fires, and a fully
    // typed correct club name deserves the point ("Feyenoord" typed but the
    // suggestion never tapped). A correct buzzer-beater therefore counts as
    // a plain correct answer — no timeout ELO penalty — mirroring solo's
    // 3s-grace behavior and the anon path (applyAnonAnswer). Only a wrong or
    // empty answer keeps the timeout verdict + penalty.
    const correct = answer !== 'TIMEOUT' && this.fuzzyMatch(answer, correctAnswer);
    const effectiveTimedOut = timedOutVerdict && !correct;

    // Claim the serve: DEL returns 1 to exactly one caller, so concurrent
    // copies of one submission can't each be graded (and each advance the
    // streak). A replay of the same question_id then fails the binding check.
    let claimed = 0;
    try {
      claimed = await this.redisService.client.del(
        this.servedKey(userId, questionId),
      );
    } catch {
      throw new ServiceUnavailableException(
        'Logo quiz temporarily unavailable. Please retry.',
      );
    }
    if (claimed !== 1) {
      throw new BadRequestException(
        'Question not served to this user or session expired',
      );
    }

    // Fire-and-forget per-question outcome counter bump. Logo Quiz doesn't
    // time individual answers at this layer, so response_ms=null.
    void this.supabaseService
      .recordAnswerOutcome(data.id, correct, effectiveTimedOut, null)
      .catch(() => {});

    // Unrated: commit with elo_after = elo_before so the RPC still writes the
    // games-played counter and the per-answer elo_history audit row
    // (correct, difficulty, power_used) without moving the frozen ELO column.
    const rpcName = hardcore
      ? 'commit_logo_quiz_hardcore_answer'
      : 'commit_logo_quiz_answer';
    const rpcMode = hardcore ? 'logo_quiz_hardcore' : 'logo_quiz';
    // Per-answer power audit (Phase 4). Hardcore never has markers — power use
    // is rejected server-side in PowersService for hardcore sessions.
    const powerUsed = hardcore
      ? null
      : await this.powersService.takeAnswerPowers(userId, data.id);
    const { error: rpcError } = await client.rpc(rpcName, {
      p_user_id: userId,
      p_elo_before: logoElo,
      p_elo_after: logoElo,
      p_elo_change: 0,
      p_difficulty: difficulty,
      p_correct: correct,
      p_timed_out: effectiveTimedOut,
      p_question_id: data.id,
      p_mode: rpcMode,
      p_power_used: powerUsed,
    });

    if (rpcError) {
      console.error(`${rpcName} RPC failed:`, rpcError);
      // Fallback: direct update if RPC fails
      const gamesCol = hardcore
        ? 'logo_quiz_hardcore_games_played'
        : 'logo_quiz_games_played';
      const gamesPlayed = hardcore
        ? profile.logo_quiz_hardcore_games_played
        : profile.logo_quiz_games_played;
      await client
        .from('profiles')
        .update({ [gamesCol]: gamesPlayed + 1 })
        .eq('id', userId);
    }

    // Increment profile-level questions_answered / correct_answers
    await this.supabaseService.incrementQuestionStats(userId, correct ? 1 : 0);

    // Fire-and-forget: award XP for the answer
    void this.xpService
      .awardForAnswer(userId, correct, 'logo_quiz')
      .catch(() => {});

    const { streak, streakSave } = sessionId
      ? await this.advanceStreak(userId, sessionId, hardcore, correct)
      : { streak: 0, streakSave: undefined };

    let bestStreak = profileBest;
    let streakBonusXp = 0;
    if (correct) {
      if (streak > 0) {
        const bonus = await this.xpService
          .awardStreakBonus(userId, streak, 'logo_quiz')
          .catch(() => null);
        streakBonusXp = bonus?.xp_gained ?? 0;
      }
      bestStreak = await this.recordCorrect(userId, hardcore, streak, profileBest);
      // Legacy combined counter — still drives the logo_50 / logo_250 achievements.
      void this.supabaseService
        .incrementLogoQuizCorrect(userId)
        .catch(() => {});
    }

    const result: LogoQuizAnswerResult = {
      correct,
      timed_out: effectiveTimedOut,
      correct_answer: correctAnswer,
      // Revealed only after submission so cheaters can't intercept the
      // unobscured logo from the pre-answer GET /question payload.
      original_image_url: originalImageUrl,
      team_metadata: {
        slug: meta.slug ?? '',
        league: meta.league ?? '',
        country: meta.country ?? '',
      },
      elo_before: logoElo,
      elo_after: logoElo,
      elo_change: 0,
      streak,
      best_streak: bestStreak,
      streak_bonus_xp: streakBonusXp,
      ...(streakSave ? { streak_save: streakSave } : {}),
    };
    // Best effort: the answer is committed, so a Redis failure must not 5xx it.
    await this.redisService
      .set(
        this.answeredKey(userId, questionId),
        result,
        LogoQuizService.ANSWER_REPLAY_TTL_SEC,
      )
      .catch(() => undefined);
    return result;
  }

  /**
   * Move the session streak for a graded answer. Correct: +1 (and raise the
   * session max). Wrong/timeout: reset to 0; in normal mode a lost streak of
   * STREAK_SAVE_MIN+ is parked for PARKED_TTL_SEC so it can be bought back,
   * unless this session already used its save. Any answer voids an earlier
   * parked streak. Redis failure degrades to "no streak" — the answer itself
   * is already committed and must not 5xx.
   */
  private async advanceStreak(
    userId: string,
    sessionId: string,
    hardcore: boolean,
    correct: boolean,
  ): Promise<{
    streak: number;
    streakSave?: LogoQuizAnswerResult['streak_save'];
  }> {
    const redis = this.redisService;
    const key = this.streakKey(userId, sessionId, hardcore);
    const parkedKey = this.parkedKey(userId, sessionId);
    const ttl = LogoQuizService.SESSION_TTL_SEC;
    try {
      await redis.del(parkedKey);
      if (correct) {
        // INCR, not get+set: a concurrent wrong answer's reset must not be
        // overwritten by a stale read.
        const streak = await redis.client.incr(key);
        await redis.client.expire(key, ttl);
        const maxKey = this.streakMaxKey(userId, sessionId);
        if (streak > (Number(await redis.get<number>(maxKey)) || 0)) {
          await redis.set(maxKey, streak, ttl);
        }
        return { streak };
      }
      const lost = Number(await redis.getDel<number>(key)) || 0;
      if (
        hardcore ||
        lost < STREAK_SAVE_MIN ||
        (await this.sessionSaveUsed(userId, sessionId))
      ) {
        return { streak: 0 };
      }
      // Stamped before the SET so the app's deadline never outlives the key.
      const expiresAt = new Date(
        Date.now() + LogoQuizService.PARKED_TTL_SEC * 1000,
      ).toISOString();
      await redis.set(parkedKey, lost, LogoQuizService.PARKED_TTL_SEC);
      return {
        streak: 0,
        streakSave: {
          lost_streak: lost,
          cost: STREAK_SAVE_COST,
          beats_percent: await this.streakBeatsPercent(lost),
          expires_at: expiresAt,
        },
      };
    } catch (err: unknown) {
      this.logger.warn(
        JSON.stringify({
          event: 'logo_streak_unavailable',
          userId,
          reason: err instanceof Error ? err.message : String(err),
        }),
      );
      return { streak: 0 };
    }
  }

  /**
   * The ledger row of this session's save is the durable once-per-run guard:
   * spend_points replays an existing key for free, so a session that already
   * paid must never be parked (and offered) again. Unreadable → treat as used.
   */
  private async sessionSaveUsed(
    userId: string,
    sessionId: string,
  ): Promise<boolean> {
    const { data, error } = await this.saveLedgerRow(userId, sessionId);
    return !!error || !!data;
  }

  private saveLedgerRow(userId: string, sessionId: string) {
    return this.supabaseService.client
      .from('points_ledger')
      .select('id')
      .eq('idempotency_key', this.saveIdempotencyKey(userId, sessionId))
      .maybeSingle();
  }

  private saveIdempotencyKey(userId: string, sessionId: string): string {
    return `streak_save:${userId}:${sessionId}`;
  }

  /**
   * Per-mode correct counter +1 and best-streak raise in one atomic UPDATE
   * (GREATEST, so a concurrent request can never lower the best). Returns the
   * saved best for the mode.
   */
  private async recordCorrect(
    userId: string,
    hardcore: boolean,
    streak: number,
    profileBest: number,
  ): Promise<number> {
    const { data, error } = await this.supabaseService.client.rpc(
      'record_logo_quiz_correct',
      { p_user_id: userId, p_hardcore: hardcore, p_streak: streak },
    );
    if (error || typeof data !== 'number') {
      this.logger.warn(
        `record_logo_quiz_correct failed for ${userId}: ${error?.message ?? 'no data'}`,
      );
      return Math.max(profileBest, streak);
    }
    return data;
  }

  /**
   * Integer % of players (normal-mode best streak > 0) whose best is strictly
   * below `lostStreak`. Null below STREAK_PERCENTILE_MIN_PLAYERS or when the
   * distribution can't be read — this sits next to a purchase, so it is real
   * data or nothing. The distribution is one grouped query, cached 1h.
   */
  async streakBeatsPercent(lostStreak: number): Promise<number | null> {
    type Bucket = { best_streak: number; players: number };
    let dist = await this.cacheService.get<Bucket[]>(
      LogoQuizService.STREAK_DIST_CACHE_KEY,
    );
    if (dist === undefined) {
      const { data, error } = await this.supabaseService.client.rpc(
        'get_logo_streak_distribution',
      );
      if (error || !Array.isArray(data)) return null;
      dist = data as Bucket[];
      await this.cacheService.set(
        LogoQuizService.STREAK_DIST_CACHE_KEY,
        dist,
        LogoQuizService.STREAK_DIST_CACHE_TTL,
      );
    }
    let total = 0;
    let below = 0;
    for (const b of dist) {
      const n = Number(b.players) || 0;
      total += n;
      if (Number(b.best_streak) < lostStreak) below += n;
    }
    if (total < STREAK_PERCENTILE_MIN_PLAYERS) return null;
    return Math.floor((below * 100) / total);
  }

  /**
   * Buy back the streak parked by the last break (normal mode only — only
   * normal mode parks). The ledger key is per session, so a run is charged at
   * most once and any retry replays the spend for free. Step by step:
   *  - nothing parked: a session with a ledger row was already saved (the
   *    reply was lost), so the free replay below answers it again; else 409.
   *  - spend refused or failed: this call debited nothing; the parked streak
   *    stays for a retry (which replays an ambiguous-but-landed spend free).
   *  - spend debited: restore the value read above even if the parked key
   *    expired since, then drop it. Restore-before-drop means a crash in
   *    between leaves the parked key, and the retry restores it.
   *  - spend replayed: restore only a parked value this call claims, so a
   *    late duplicate can't put a streak back after it broke again.
   */
  async saveStreak(
    userId: string,
    sessionId: string,
  ): Promise<{ streak: number; points_balance: number }> {
    const parkedKey = this.parkedKey(userId, sessionId);
    const parked = Number(await this.redisService.get<number>(parkedKey)) || 0;
    if (parked <= 0) {
      const { data, error } = await this.saveLedgerRow(userId, sessionId);
      if (error) throw new ServiceUnavailableException('Could not save streak');
      if (!data) throw new ConflictException({ error: 'no_streak_to_save' });
    }

    const spend = await this.supabaseService.spendPoints(
      userId,
      STREAK_SAVE_COST,
      'streak_save',
      this.saveIdempotencyKey(userId, sessionId),
    );
    if (!spend.success) {
      if (spend.error === 'insufficient_points') {
        throw new ConflictException({ error: 'insufficient_points' });
      }
      throw new ServiceUnavailableException('Could not save streak');
    }

    const streakKey = this.streakKey(userId, sessionId, false);
    const ttl = LogoQuizService.SESSION_TTL_SEC;
    let restored = 0;
    if (!spend.idempotent && parked > 0) {
      restored = parked;
      await this.redisService.set(streakKey, restored, ttl);
      await this.redisService.del(parkedKey);
    } else {
      restored = Number(await this.redisService.getDel<number>(parkedKey)) || 0;
      if (restored > 0) await this.redisService.set(streakKey, restored, ttl);
    }
    return {
      streak:
        restored ||
        Number(await this.redisService.get<number>(streakKey)) ||
        0,
      points_balance: spend.remaining_points ?? 0,
    };
  }

  async checkAchievements(
    userId: string,
    sessionCorrect = 0,
    sessionAnswered = 0,
    sessionEloDelta = 0,
    sessionId?: string,
  ): Promise<{
    newly_unlocked: Array<{
      id: string;
      name: string;
      description: string;
      icon: string;
      category: string;
    }>;
  }> {
    // Fire-and-forget: append a logo_solo summary so the Daily Records
    // matview can pick this run up. max_streak is the server-counted session
    // max when the client sent a session_id; 0 for old clients.
    // A retried close (same session_id) must not add a second row; Redis down fails open.
    const firstClose =
      !sessionId ||
      (await this.redisService
        .setNX(this.closedKey(userId, sessionId), 1, 86_400)
        .catch(() => true));
    if (sessionAnswered > 0 && firstClose) {
      const maxStreak = sessionId
        ? await this.redisService
            .get<number>(this.streakMaxKey(userId, sessionId))
            .then((v) => Number(v) || 0)
            .catch(() => 0)
        : 0;
      void this.supabaseService
        .insertSoloSessionSummary({
          user_id: userId,
          mode: 'logo_solo',
          questions_answered: sessionAnswered,
          correct_count: sessionCorrect,
          max_streak: maxStreak,
          elo_delta: sessionEloDelta,
        })
        .catch(() => {});
    }

    try {
      const profile = await this.supabaseService.getProfile(userId);
      if (!profile) return { newly_unlocked: [] };
      const { current_daily_streak: dailyStreak } =
        await this.supabaseService.updateDailyStreak(userId);
      const modesPlayed = await this.supabaseService.addModePlayed(
        userId,
        'logo_quiz',
      );

      // No currentElo: logo play is unrated and must not unlock ELO achievements.
      const awardedIds = await this.achievementsService.checkAndAward(userId, {
        logoBestStreak: Math.max(
          profile.logo_quiz_best_streak ?? 0,
          profile.logo_quiz_hardcore_best_streak ?? 0,
        ),
        // Only evaluate logo-quiz-correct achievements when the session contributed correct answers
        logoQuizCorrect: sessionCorrect > 0 ? profile.logo_quiz_correct : 0,
        dailyStreak,
        modesPlayed,
      });
      const newlyUnlocked = await this.achievementsService.getByIds(awardedIds);
      return { newly_unlocked: newlyUnlocked };
    } catch {
      return { newly_unlocked: [] };
    }
  }

  // Keyed by pool size so a resize invalidates the cached pool at deploy time
  // instead of serving the old (smaller) set until the TTL runs out.
  private static readonly ANON_POOL_CACHE_KEY = `logo:anon_pool:${LogoQuizService.FREE_LOGO_POOL_SIZE}`;
  private static readonly ANON_POOL_CACHE_TTL = 3600; // 1 hour

  /**
   * Public free-tier pool for signed-out solo play. Returns the same set of
   * logos the free-tier ELO cutoff exposes to authenticated free users
   * (FREE_LOGO_POOL_SIZE). Includes correct_answer + image URLs so the client
   * can validate answers and reveal the original logo entirely offline — no
   * ELO is tracked for anon users, so leaking answers carries no game-integrity
   * risk (there's nothing to cheat against). Cached in Redis for 1 hour.
   */
  async getAnonPool(): Promise<
    Array<{
      id: string;
      difficulty: Difficulty;
      correct_answer: string;
      image_url: string;
      hard_image_url: string;
      original_image_url: string;
      league: string;
      country: string;
      slug: string;
    }>
  > {
    const cached = await this.cacheService.get<any[]>(
      LogoQuizService.ANON_POOL_CACHE_KEY,
    );
    if (cached) return cached as any;

    const cutoff = await this.getFreePoolCutoff();
    const client = this.supabaseService.client;

    let query = client
      .from('question_pool')
      .select(
        'id, question_elo, image_url, difficulty, correct_answer:question->correct_answer, meta:question->meta',
      )
      .eq('category', 'LOGO_QUIZ')
      .order('question_elo', { ascending: true })
      .limit(LogoQuizService.FREE_LOGO_POOL_SIZE);
    if (cutoff !== null) query = query.lte('question_elo', cutoff);

    const { data, error } = await query;
    if (error || !data) return [];

    const seenSlugs = new Set<string>();
    const pool = (data as any[])
      .map((row) => {
        const meta = (row.meta ?? {}) as Record<string, any>;
        const topImg = (row.image_url as string) ?? '';
        const easyImg = (meta.easy_image_url as string) ?? topImg;
        const hardImg = (meta.hard_image_url as string) ?? topImg;
        const originalImg = (meta.original_image_url as string) ?? topImg;
        return {
          id: row.id as string,
          difficulty: ((row.difficulty as string) ?? 'EASY') as Difficulty,
          correct_answer: (row.correct_answer as string) ?? '',
          image_url: easyImg,
          hard_image_url: hardImg,
          original_image_url: originalImg,
          league: (meta.league as string) ?? '',
          country: (meta.country as string) ?? '',
          slug: (meta.slug as string) ?? '',
        };
      })
      .filter((row) => {
        if (!row.correct_answer || !row.image_url) return false;
        if (row.slug && seenSlugs.has(row.slug)) return false;
        if (row.slug) seenSlugs.add(row.slug);
        return true;
      });

    await this.cacheService.set(
      LogoQuizService.ANON_POOL_CACHE_KEY,
      pool,
      LogoQuizService.ANON_POOL_CACHE_TTL,
    );
    return pool;
  }

  private static readonly TEAM_NAMES_CACHE_KEY = 'logo:team_names';
  private static readonly TEAM_NAMES_CACHE_TTL = 3600; // 1 hour

  /**
   * Get all team names for the searchable select.
   * Cached in Redis for 1 hour to avoid repeated full-table scans.
   */
  async getTeamNames(): Promise<string[]> {
    const cached = await this.cacheService.get<string[]>(
      LogoQuizService.TEAM_NAMES_CACHE_KEY,
    );
    if (cached) return cached;

    const client = this.supabaseService.client;
    // Select only the correct_answer field from the JSONB — not the entire question object.
    let allData: any[] = [];
    const pageSize = 1000;
    let from = 0;
    while (true) {
      const { data: page } = await client
        .from('question_pool')
        .select('correct_answer:question->correct_answer')
        .eq('category', 'LOGO_QUIZ')
        .range(from, from + pageSize - 1);
      if (!page || page.length === 0) break;
      allData = allData.concat(page);
      if (page.length < pageSize) break;
      from += pageSize;
    }

    if (!allData.length) return [];
    const names: string[] = allData.map(
      (row: any) => row.correct_answer as string,
    );
    const sorted = [...new Set(names)].sort();
    await this.cacheService.set(
      LogoQuizService.TEAM_NAMES_CACHE_KEY,
      sorted,
      LogoQuizService.TEAM_NAMES_CACHE_TTL,
    );
    return sorted;
  }

  /**
   * Purge the cached team-name list. Call after seeding new LOGO_QUIZ rows so
   * the next `getTeamNames()` call rebuilds the list from question_pool.
   * Without this, newly-seeded logos stay hidden from the select for up to 1h.
   */
  async invalidateTeamNamesCache(): Promise<void> {
    await this.cacheService.del(LogoQuizService.TEAM_NAMES_CACHE_KEY);
    await this.cacheService.del(LogoQuizService.ANON_POOL_CACHE_KEY);
    await this.cacheService.del(LogoQuizService.TEAM_LOGOS_CACHE_KEY);
  }

  private static readonly TEAM_LOGOS_CACHE_KEY = 'logo:team_logos';
  private static readonly TEAM_LOGOS_CACHE_TTL = 3600; // 1 hour

  /**
   * Return every LOGO_QUIZ team's display name paired with its un-obscured
   * crest URL. Consumed by surfaces that want to render a team crest from a
   * team name without re-implementing the LOGO_QUIZ pool lookup (e.g. the
   * GUESS_SCORE match-meta card in the 2-player board).
   *
   * Uses `meta.original_image_url` (the un-modified crest) rather than the
   * obscured `image_url`, so callers always get the real logo. Cached in
   * Redis for 1h alongside the other logo-quiz list caches.
   */
  async getTeamLogos(): Promise<Array<{ name: string; image_url: string }>> {
    const cached = await this.cacheService.get<
      Array<{ name: string; image_url: string }>
    >(LogoQuizService.TEAM_LOGOS_CACHE_KEY);
    if (cached) return cached;

    const client = this.supabaseService.client;
    let allData: any[] = [];
    const pageSize = 1000;
    let from = 0;
    while (true) {
      const { data: page } = await client
        .from('question_pool')
        .select(
          'image_url, correct_answer:question->correct_answer, meta:question->meta',
        )
        .eq('category', 'LOGO_QUIZ')
        .range(from, from + pageSize - 1);
      if (!page || page.length === 0) break;
      allData = allData.concat(page);
      if (page.length < pageSize) break;
      from += pageSize;
    }

    const seen = new Set<string>();
    const logos: Array<{ name: string; image_url: string }> = [];
    for (const row of allData) {
      const name = (row.correct_answer as string)?.trim();
      const meta = (row.meta ?? {}) as Record<string, any>;
      const topImg = (row.image_url as string) ?? '';
      const url = ((meta.original_image_url as string) ?? topImg)?.trim();
      if (!name || !url || seen.has(name)) continue;
      seen.add(name);
      logos.push({ name, image_url: url });
    }
    logos.sort((a, b) => a.name.localeCompare(b.name));

    await this.cacheService.set(
      LogoQuizService.TEAM_LOGOS_CACHE_KEY,
      logos,
      LogoQuizService.TEAM_LOGOS_CACHE_TTL,
    );
    return logos;
  }

  /**
   * Draw `count` unique random logo questions for team/battle-royale modes.
   * Returns the question's image_url for gameplay and the original for reveal.
   */
  async drawLogosForTeamMode(count: number): Promise<
    Array<{
      id: string;
      correct_answer: string;
      image_url: string;
      original_image_url: string;
      difficulty: string;
      question_elo?: number;
      meta: { slug: string; league: string; country: string };
    }>
  > {
    const client = this.supabaseService.client;

    // Over-fetch so the random shuffle has enough candidates.
    // Phase 2B: image_url and difficulty now live as top-level columns
    // (promoted in migration 20260615000001). correct_answer stays in jsonb
    // (behavior-specific, not a duplicate); meta also stays (container for
    // slug/league/country/original_image_url/hard_image_url/easy_image_url).
    const { data, error } = await client
      .from('question_pool')
      .select(
        'id, question_elo, image_url, difficulty, correct_answer:question->correct_answer, meta:question->meta',
      )
      .eq('category', 'LOGO_QUIZ')
      .limit(count * 4);

    if (error || !data || data.length === 0) {
      throw new NotFoundException('No logo questions available');
    }

    // Fisher-Yates shuffle for unbiased randomness, then dedup by team slug and take `count`.
    // With the flattened select, JSONB fields are at the top level (correct_answer, image_url, etc.)
    const shuffled = (data as any[]).slice();
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const seenSlugs = new Set<string>();
    const picked: any[] = [];
    for (const row of shuffled) {
      const meta = row.meta as Record<string, unknown> | undefined;
      const slug = (meta?.slug as string) ?? '';
      if (slug && seenSlugs.has(slug)) continue;
      if (slug) seenSlugs.add(slug);
      picked.push(row);
      if (picked.length >= count) break;
    }

    return picked.map((row) => {
      const meta = row.meta as Record<string, unknown> | undefined;
      return {
        id: (row.id as string) ?? '',
        correct_answer: (row.correct_answer as string) ?? '',
        image_url: (row.image_url as string) ?? '',
        original_image_url:
          ((meta?.original_image_url ?? row.image_url) as string) ?? '',
        difficulty: (row.difficulty as string) ?? 'EASY',
        question_elo: row.question_elo ?? undefined,
        meta: {
          slug: (meta?.slug as string) ?? '',
          league: (meta?.league as string) ?? '',
          country: (meta?.country as string) ?? '',
        },
      };
    });
  }

  /**
   * Phase 2D-aware mapper. Accepts a row returned by draw_logo_questions_by_elo
   * or draw_questions (both return `id`, `question` jsonb, and promoted
   * `image_url` at the top level). id + image_url come from the row; other
   * LOGO_QUIZ-specific fields live in row.question.meta + row.question.correct_answer.
   */
  private mapQuestion(
    row: any,
    difficulty: Difficulty,
    hardcore = false,
  ): LogoQuestion {
    const q = row.question ?? {};
    const topLevelImageUrl = row.image_url as string | null | undefined;
    const imageUrl = hardcore
      ? (q.meta?.hard_image_url ?? topLevelImageUrl)
      : (q.meta?.easy_image_url ?? topLevelImageUrl);
    return {
      id: row.id,
      team_name: q.correct_answer,
      slug: q.meta?.slug ?? '',
      league: q.meta?.league ?? '',
      country: q.meta?.country ?? '',
      difficulty,
      image_url: imageUrl ?? '',
      original_image_url:
        (q.meta?.original_image_url as string) ?? topLevelImageUrl ?? '',
    };
  }

  /**
   * RAW timeout verdict for a logo-quiz submission — "did the clock run out?"
   *
   * Pure function of the submitted answer and the CLIENT's `timed_out` flag.
   * The client's 30s timer starts when the question is presented, so its flag
   * is the only accurate deadline signal — the server clock can't be used
   * because servedAt is stamped at prefetch time (see the MAX_THINK note).
   * Extracted as a static so the verdict is unit-testable without standing up
   * submitAnswer's full DB/Redis/ELO dependency graph.
   *
   *   • `'TIMEOUT'` sentinel → true  (player let the clock run out, no answer)
   *   • client timed_out     → true  (the presentation-anchored 30s timer fired)
   *   • otherwise            → false (submitted in time)
   *
   * This verdict alone does NOT force the answer wrong: submitAnswer grades
   * every non-sentinel answer on merit, and a correct typed answer that the
   * timer auto-submitted overrides the timeout (no ELO timeout penalty). The
   * verdict downgrades to the effective one only when the graded answer is
   * wrong or absent.
   */
  private static isEffectivelyTimedOut(
    answer: string,
    clientTimedOut: boolean,
  ): boolean {
    return answer === 'TIMEOUT' || clientTimedOut;
  }

  /**
   * Logo-quiz answer match: normalize (lowercase, strip diacritics + non-
   * alphanumerics, trim) then require an EXACT match.
   *
   * Intentionally exact-only — NOT the AnswerValidator tier engine. Logo clubs
   * share a huge token space ("United", "City", "Real", "FC ...", "Athletic"),
   * so last-word / first-word / fuzzy matching would mark wrong clubs correct
   * (e.g. "United" → any of a dozen teams). Keep this strict; do not wire in
   * partial matching here.
   */
  public fuzzyMatch(submitted: string, correct: string): boolean {
    const normalize = (s: string) =>
      s
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, '')
        .trim();

    const a = normalize(submitted);
    const b = normalize(correct);

    if (!a) return false;

    // Exact match
    if (a === b) return true;

    return false;
  }
}
