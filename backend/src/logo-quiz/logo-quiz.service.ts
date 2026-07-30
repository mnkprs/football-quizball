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
import { POINTS_VALUES } from '../stepovr/stepovr.constants';
import { EloService } from '../solo/elo.service';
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
  LogoShowcaseEntry,
} from './logo-quiz.types';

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
  private static readonly FREE_LOGO_POOL_SIZE = 100;
  /** Free logos unlocked per Points purchase (see purchaseBonusLogos). */
  private static readonly BONUS_LOGOS_PER_AD = 10;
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
   * isEffectivelyTimedOut). Anti-cheat backstops remain: the served-at binding
   * (forgery/replay), the MIN_THINK too-fast check, and the anomaly flagger.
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

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly eloService: EloService,
    private readonly achievementsService: AchievementsService,
    private readonly cacheService: CacheService,
    private readonly redisService: RedisService,
    private readonly xpService: XpService,
    private readonly powersService: PowersService,
  ) {}

  async getFreePoolCutoff(
    poolSize: number = LogoQuizService.FREE_LOGO_POOL_SIZE,
  ): Promise<number | null> {
    // Cache per pool size. The cutoff is deterministic for a given size, so the
    // base 100 stays a single shared entry while rewarded-ad bonus users
    // (100 + logo_bonus_count) resolve and cache their own widened cutoff.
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

  /**
   * Spend Points to unlock +N free logos (Monetization v2 Phase 3 — this
   * replaced the client-trust rewarded-ad grant; Points themselves are earned
   * via the SSV-verified /api/ads/ssv/points faucet, so ad trust now lives
   * there). The purchase_bonus_logos RPC is atomic (spend + band grant in one
   * tx) and idempotent on the client-supplied requestId: a network retry of
   * the same tap never double-charges (the replay returns bonus state with an
   * empty showcase band).
   */
  async purchaseBonusLogos(
    userId: string,
    requestId: string,
  ): Promise<{
    bonus_logos: number;
    pool_size: number;
    remaining_points: number;
    unlocked_logos: LogoShowcaseEntry[];
  }> {
    const { data, error } = await this.supabaseService.client.rpc(
      'purchase_bonus_logos',
      {
        p_user_id: userId,
        p_request_id: requestId,
        p_points_cost: POINTS_VALUES.LOGO_UNLOCK_COST,
        p_amount: LogoQuizService.BONUS_LOGOS_PER_AD,
        p_base_pool_size: LogoQuizService.FREE_LOGO_POOL_SIZE,
      },
    );
    if (error) {
      this.logger.error(`purchaseBonusLogos RPC failed: ${error.message}`);
      throw new ServiceUnavailableException('Could not unlock bonus logos');
    }
    const result = (data ?? {}) as {
      success?: boolean;
      error?: string;
      available?: number;
      required?: number;
      bonus_logos?: number;
      remaining_points?: number;
      unlocked?: LogoShowcaseEntry[];
    };
    if (!result.success) {
      // insufficient_points is a normal buy-flow state, not a server error.
      throw new ConflictException({
        error: result.error ?? 'purchase_failed',
        available: result.available ?? 0,
        required: result.required ?? POINTS_VALUES.LOGO_UNLOCK_COST,
      });
    }
    // `unlocked` is the band of logos this purchase newly exposed (empty on an
    // idempotent replay, near the cap, or once everything is unlocked) — the
    // client plays them as a one-shot unranked showcase.
    const bonus = result.bonus_logos ?? 0;
    return {
      bonus_logos: bonus,
      pool_size: LogoQuizService.FREE_LOGO_POOL_SIZE + bonus,
      remaining_points: result.remaining_points ?? 0,
      unlocked_logos: Array.isArray(result.unlocked) ? result.unlocked : [],
    };
  }

  /** Session-end Points drip passthrough (see PowersService.grantSessionDrip). */
  grantSessionDrip(userId: string, sessionId: string) {
    return this.powersService.grantSessionDrip(userId, sessionId, 'logo_quiz');
  }

  /**
   * Get a random logo question matched to the player's ELO.
   * Uses composite question_elo (erasure + league + team popularity) for matching.
   * Falls back to categorical difficulty draw if no ELO-based questions are available.
   */
  async getQuestion(
    userId: string,
    difficulty?: Difficulty,
    hardcore = false,
  ): Promise<LogoQuestionPublic> {
    const profile = await this.supabaseService.getProfile(userId);
    if (!profile) throw new NotFoundException('Profile not found');

    // Determine if user is pro — if not, restrict to free pool
    const proStatus = await this.supabaseService.getProStatus(userId);
    const isPro = proStatus?.is_pro ?? false;
    // Free pool widened by any rewarded-ad logo bonus this user has earned.
    const bonus = Math.max(0, profile.logo_bonus_count ?? 0);
    let maxElo: number | null = null;
    if (!isPro) {
      maxElo = await this.getFreePoolCutoff(
        LogoQuizService.FREE_LOGO_POOL_SIZE + bonus,
      );
      // Guard against monetization leakage: when the widened pool size exceeds
      // the total logo count, get_free_logo_cutoff returns null (OFFSET past
      // the last row). A null cutoff means "no cap" = the full Pro pool, so a
      // large enough bonus would hand a free user every logo for free. Fall
      // back to the base free cutoff so the bonus can only ever *widen* the
      // free pool, never remove the cap entirely.
      if (maxElo === null && bonus > 0) {
        maxElo = await this.getFreePoolCutoff();
      }
    }

    const logoElo = hardcore
      ? profile.logo_quiz_hardcore_elo
      : profile.logo_quiz_elo;
    const client = this.supabaseService.client;

    // Try ELO-range-based draw with widening ranges
    for (const range of [200, 400, 800]) {
      const { data, error } = await client.rpc('draw_logo_questions_by_elo', {
        p_target_elo: logoElo,
        p_range: range,
        p_count: 1,
        p_max_elo: maxElo,
      });

      if (!error && data?.length) {
        const row = data[0];
        const pub = this.toPublicQuestion(
          this.mapQuestion(row, row.difficulty as Difficulty, hardcore),
          row.question_elo,
        );
        await this.markServed(userId, pub.id, hardcore);
        return pub;
      }
    }

    // Fallback: categorical difficulty draw
    const diff = difficulty ?? this.eloService.getDifficultyForElo(logoElo);
    for (const fallback of [diff, 'EASY', 'HARD'] as Difficulty[]) {
      const { data: fb } = await client.rpc('draw_questions', {
        p_category: 'LOGO_QUIZ',
        p_difficulty: fallback,
        p_count: 1,
        p_max_elo: maxElo,
      });
      if (fb?.length) {
        const pub = this.toPublicQuestion(
          this.mapQuestion(fb[0], fallback, hardcore),
        );
        await this.markServed(userId, pub.id, hardcore);
        return pub;
      }
    }
    throw new NotFoundException('No logo questions available');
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

  /**
   * Validate answer and update ELO.
   */
  async submitAnswer(
    userId: string,
    questionId: string,
    answer: string,
    timedOut = false,
    hardcore = false,
  ): Promise<LogoQuizAnswerResult> {
    const profile = await this.supabaseService.getProfile(userId);
    if (!profile) throw new ForbiddenException('Profile not found');

    const logoElo = hardcore
      ? profile.logo_quiz_hardcore_elo
      : profile.logo_quiz_elo;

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
    const effectiveTimedOut = LogoQuizService.isEffectivelyTimedOut(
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
    // withheld so the bot gains no information. Skipped on timeouts. NOTE:
    // elapsedMs is measured from (prefetch) serve time, so for a prefetched
    // question it is large and this never fires — by design it only catches an
    // instant answer on the first, non-prefetched question of a session.
    if (!effectiveTimedOut) {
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
        return {
          correct: false,
          timed_out: false,
          // Withhold the answer — don't hand the bot what it's fishing for.
          correct_answer: '',
          elo_before: logoElo,
          elo_after: logoElo,
          elo_change: 0,
          rejected_too_fast: true,
        };
      }
    }

    const correct =
      !effectiveTimedOut && this.fuzzyMatch(answer, correctAnswer);

    // Invalidate the served-at key now so a replay of the same question_id
    // fails the binding check above. Fire-and-forget; replay protection
    // degrades to "1 extra submission within 120s" on Redis error, which
    // is acceptable.
    void this.redisService
      .del(this.servedKey(userId, questionId))
      .catch(() => {});

    // Calculate ELO change — use composite question_elo when available.
    // C3: pass effectiveTimedOut (not the raw client-claimed timedOut) so the
    // server-enforced timeout penalty actually applies when the client tried
    // to lie about its wall-clock.
    const gamesPlayed = hardcore
      ? profile.logo_quiz_hardcore_games_played
      : profile.logo_quiz_games_played;
    const eloChange = data.question_elo
      ? this.eloService.calculateWithQuestionElo(
          logoElo,
          data.question_elo,
          correct,
          effectiveTimedOut,
          gamesPlayed,
        )
      : this.eloService.calculate(
          logoElo,
          difficulty,
          correct,
          effectiveTimedOut,
          gamesPlayed,
        );
    const newElo = this.eloService.applyChange(logoElo, eloChange);

    // Fire-and-forget per-question outcome counter bump. Logo Quiz doesn't
    // time individual answers at this layer, so response_ms=null.
    void this.supabaseService
      .recordAnswerOutcome(data.id, correct, effectiveTimedOut, null)
      .catch(() => {});

    // Atomic DB update — use the correct RPC for normal vs hardcore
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
      p_elo_after: newElo,
      p_elo_change: newElo - logoElo,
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
      const eloCol = hardcore ? 'logo_quiz_hardcore_elo' : 'logo_quiz_elo';
      const gamesCol = hardcore
        ? 'logo_quiz_hardcore_games_played'
        : 'logo_quiz_games_played';
      await client
        .from('profiles')
        .update({ [eloCol]: newElo, [gamesCol]: gamesPlayed + 1 })
        .eq('id', userId);
    }

    // Invalidate cached rank so next read is fresh — mirrors `SupabaseService.updateElo`
    // pattern. Only the non-hardcore mode has a rank cache key today (`getLogoQuizRank`);
    // when hardcore gets a getLogoQuizHardcoreRank, add `rank:logo_hardcore:` here too.
    if (!hardcore) {
      await this.redisService.del(`rank:logo:${userId}`);
    }

    // Increment profile-level questions_answered / correct_answers
    await this.supabaseService.incrementQuestionStats(userId, correct ? 1 : 0);

    // Fire-and-forget: award XP for the answer
    void this.xpService
      .awardForAnswer(userId, correct, 'logo_quiz')
      .catch(() => {});

    // Track logo quiz correct count for achievements
    if (correct) {
      void this.supabaseService
        .incrementLogoQuizCorrect(userId)
        .catch(() => {});
    }

    return {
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
      elo_after: newElo,
      elo_change: newElo - logoElo,
    };
  }

  async checkAchievements(
    userId: string,
    sessionCorrect = 0,
    sessionAnswered = 0,
    sessionEloDelta = 0,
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
    // matview can pick this run up. The matview only reads correct_count
    // and questions_answered for logo_solo, so max_streak is stored as 0
    // (logo quiz frontend doesn't track per-session streaks today).
    if (sessionAnswered > 0) {
      void this.supabaseService
        .insertSoloSessionSummary({
          user_id: userId,
          mode: 'logo_solo',
          questions_answered: sessionAnswered,
          correct_count: sessionCorrect,
          max_streak: 0,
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

      const awardedIds = await this.achievementsService.checkAndAward(userId, {
        currentElo: profile.logo_quiz_elo,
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

  private static readonly ANON_POOL_CACHE_KEY = 'logo:anon_pool';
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
   * Timeout verdict for a logo-quiz submission.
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
   *   • otherwise            → false (submitted in time; validate the answer)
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
