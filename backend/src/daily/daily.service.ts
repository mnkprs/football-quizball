import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SupabaseService } from '../supabase/supabase.service';
import { TodayGenerator } from './today.generator';
import { RedisService } from '../redis/redis.service';
import { XpService } from '../xp/xp.service';
import { QuestionIntegrityService } from '../questions/validators/question-integrity.service';
import type { DailyQuestionRef } from '../common/interfaces/daily.interface';

type StoredDailyQuestion = {
  question_text: string;
  correct_answer: string;
  wrong_choices: string[];
  explanation: string;
};

export interface DailyAnswerResult {
  correct: boolean;
  correct_answer: string;
  explanation: string;
  xp?: {
    xp_gained: number;
    total_xp: number;
    level: number;
    leveled_up: boolean;
    streak_bonus?: number;
  };
}

@Injectable()
export class DailyService implements OnModuleInit {
  private readonly logger = new Logger(DailyService.name);

  /**
   * ONE lock guards every generation path — boot pre-generate, the cron,
   * and the lazy request-time fallback. Each of them fires in every cluster
   * worker (and every replica once we scale out), and generation is real LLM
   * spend, so without a shared lock a deploy on an empty day runs the
   * generator `workers × replicas` times.
   */
  private static readonly PREGEN_LOCK_KEY = 'lock:cron:daily-pregenerate';
  private static readonly PREGEN_LOCK_TTL_SEC = 600;

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly todayGenerator: TodayGenerator,
    private readonly redisService: RedisService,
    private readonly xpService: XpService,
    private readonly questionIntegrity: QuestionIntegrityService,
  ) {}

  onModuleInit() {
    this.logger.debug("[INIT] Daily: checking today's questions...");
    if (this.questionIntegrity.isEnabled) {
      this.logger.debug(
        '[INIT] Daily: ENABLE_INTEGRITY_VERIFICATION=true — today-in-football generation is gated by the integrity verifier.',
      );
    } else {
      this.logger.warn(
        '[INIT] Daily: ENABLE_INTEGRITY_VERIFICATION is NOT set — today-in-football questions will ship UNVERIFIED. Set it in Railway to gate them.',
      );
    }
    void this.pregenerateTodayLocked('[INIT]').catch((err) =>
      this.logger.error(
        `[INIT] Daily pre-generate failed: ${(err as Error).message}`,
      ),
    );
  }

  /**
   * Returns today's questions from DB. Same set for all users.
   * Fetches instantly when pre-generated; falls back to generate+save if missing.
   * Generates and caches if not yet created.
   */
  async getTodaysQuestions(): Promise<DailyQuestionRef[]> {
    const today = this.getTodayDateStr();
    // A failed read (null) is never "missing": only a read that saw no row may generate.
    const existing = await this.fetchForDate(today);
    if (existing === null || existing.length > 0) {
      return existing ?? [];
    }

    const token = await this.redisService.acquireLockToken(
      DailyService.PREGEN_LOCK_KEY,
      DailyService.PREGEN_LOCK_TTL_SEC,
    );
    if (!token) {
      // Another worker is generating right now — don't stack a second LLM
      // run. One immediate re-read catches an almost-finished save; otherwise
      // the client's next request finds the stored set.
      return (await this.fetchForDate(today)) ?? [];
    }
    try {
      // Re-check inside the lock: the previous holder may have saved between
      // our first read and the acquire.
      const raced = await this.fetchForDate(today);
      if (raced === null || raced.length > 0) {
        return raced ?? [];
      }

      this.logger.debug(
        `[getTodaysQuestions] No questions for ${today}, generating...`,
      );
      const { day, month } = this.getTodayUtcParts();
      const { headline, questions: generated } =
        await this.todayGenerator.generateForDate(day, month);

      if (generated.length === 0) {
        return [];
      }

      const stored = await this.saveForDate(today, generated, headline);
      if (stored && stored.length > 0) {
        return this.buildQuestionRefs(stored);
      }
      // Another writer published first, or the write failed (its reply may
      // have been lost after the row was stored): serve whatever is stored.
      return (await this.fetchForDate(today)) ?? [];
    } finally {
      await this.redisService.releaseLockToken(
        DailyService.PREGEN_LOCK_KEY,
        token,
      );
    }
  }

  // 01:00 UTC, then every 2h until 23:00: a missing set heals itself within 2h;
  // a day that already has its set costs one DB read per tick, so at most 12 generation attempts a day.
  @Cron('0 1-23/2 * * *', { timeZone: 'UTC' })
  async pregenerateTodayCron() {
    return this.pregenerateTodayLocked('[CRON]');
  }

  /** Runs pregenerateToday under the shared generation lock; skips silently
   *  when another worker/replica already holds it (it's doing the same work). */
  private async pregenerateTodayLocked(label: string): Promise<void> {
    const token = await this.redisService.acquireLockToken(
      DailyService.PREGEN_LOCK_KEY,
      DailyService.PREGEN_LOCK_TTL_SEC,
    );
    if (!token) {
      this.logger.debug(
        `${label} Daily pre-generate: generation lock held elsewhere, skipping`,
      );
      return;
    }
    try {
      this.logger.debug(`${label} Daily pre-generate: running...`);
      await this.pregenerateToday();
    } finally {
      await this.redisService.releaseLockToken(
        DailyService.PREGEN_LOCK_KEY,
        token,
      );
    }
  }

  async pregenerateToday(): Promise<void> {
    const today = this.getTodayDateStr();
    const { data, error } = await this.supabaseService.client
      .from('daily_questions')
      .select('questions')
      .eq('question_date', today)
      .maybeSingle();
    // A failed read is not "missing": don't spend LLM calls on a day that may already have its set.
    if (error) {
      this.logger.error(
        `[pregenerateToday] ${today}: could not check for an existing set, skipping this attempt: ${error.message}`,
      );
      return;
    }
    if (Array.isArray(data?.questions) && data.questions.length > 0) {
      this.logger.debug(
        `[pregenerateToday] ${today} already has questions, skipping`,
      );
      return;
    }

    this.logger.debug(`[pregenerateToday] generating for ${today}`);
    const { day, month } = this.getTodayUtcParts();
    const { headline, questions: generated } =
      await this.todayGenerator.generateForDate(day, month);

    if (generated.length === 0) {
      this.logger.error(
        `[pregenerateToday] ${today}: generation saved NO questions (reason in the TodayGenerator log just before); the Daily stays empty until the next 2-hourly attempt or a player opens it`,
      );
      return;
    }
    if (!(await this.saveForDate(today, generated, headline))) {
      return;
    }
    this.logger.debug(
      `[pregenerateToday] ${today}: set stored (${generated.length} generated; a set published first is kept)`,
    );
  }

  /**
   * Returns metadata for today's daily challenge (count, next reset time, lobby headline).
   * Does not trigger generation — returns 0 / empty headline if not yet created.
   */
  async getMetadata(): Promise<{
    count: number;
    resetsAt: string;
    publishedAt: string | null;
    headline: string | null;
  }> {
    const today = this.getTodayDateStr();

    const { data } = await this.supabaseService.client
      .from('daily_questions')
      .select('questions, created_at, headline')
      .eq('question_date', today)
      .maybeSingle();

    const raw = (data?.questions ?? []) as Array<{
      question_text: string;
      correct_answer: string;
      wrong_choices: string[];
      explanation: string;
    }>;
    const count = raw.length;
    const publishedAt =
      count > 0 ? ((data?.created_at as string) ?? null) : null;
    const headline = (data?.headline as string | null | undefined) ?? null;

    const now = new Date();
    const tomorrow = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
    );
    const resetsAt = tomorrow.toISOString();

    return { count, resetsAt, publishedAt, headline };
  }

  /**
   * Validates one answer against today's saved row and awards XP exactly once
   * per (user, question) via the user_daily_progress unique key. Subsequent
   * submissions for the same question return the verdict but skip XP, so a
   * page reload or replay attack cannot double-claim.
   */
  async checkAnswer(
    userId: string,
    questionIndex: number,
    answer: string,
  ): Promise<DailyAnswerResult | null> {
    const today = this.getTodayDateStr();

    const { data: row, error: rowError } = await this.supabaseService.client
      .from('daily_questions')
      .select('questions')
      .eq('question_date', today)
      .maybeSingle();

    if (rowError || !row?.questions) {
      this.logger.warn(
        `[checkAnswer] No daily row for ${today}: ${rowError?.message ?? 'missing'}`,
      );
      return null;
    }

    const questions = row.questions as StoredDailyQuestion[];
    const q = questions[questionIndex];
    if (!q) return null;

    const correct =
      answer.trim().toLowerCase() === q.correct_answer.trim().toLowerCase();

    const { data: inserted, error: insertError } =
      await this.supabaseService.client
        .from('user_daily_progress')
        .upsert(
          {
            user_id: userId,
            question_date: today,
            question_index: questionIndex,
            correct,
            answered_at: new Date().toISOString(),
          },
          {
            onConflict: 'user_id,question_date,question_index',
            ignoreDuplicates: true,
          },
        )
        .select('correct');

    // Duplicate (already answered) or insert error → still tell the client the
    // verdict but skip XP. The first claim already paid out.
    if (insertError || !inserted || inserted.length === 0) {
      return {
        correct,
        correct_answer: q.correct_answer,
        explanation: q.explanation,
      };
    }

    // Playing the daily counts toward the daily-play streak: advance it and set
    // last_active_date = today. This is also what makes the streak Stepover Points
    // reward claimable (claim requires having played today). Idempotent per day;
    // non-critical, so a failure is logged and never blocks the answer.
    void this.supabaseService
      .updateDailyStreak(userId)
      .catch((err) =>
        this.logger.warn(
          `[checkAnswer] updateDailyStreak failed: ${(err as Error)?.message}`,
        ),
      );

    const xpResult = await this.xpService.awardForAnswer(
      userId,
      correct,
      'daily',
    );
    let streakBonusAmount: number | undefined;
    if (correct) {
      const streak = await this.getDailyAnswerStreak(userId, today);
      const streakResult = await this.xpService.awardStreakBonus(
        userId,
        streak,
        'daily',
      );
      if (streakResult) {
        streakBonusAmount = streakResult.xp_gained;
        xpResult.total_xp = streakResult.total_xp;
        xpResult.level = streakResult.level;
        xpResult.leveled_up = xpResult.leveled_up || streakResult.leveled_up;
      }
    }

    return {
      correct,
      correct_answer: q.correct_answer,
      explanation: q.explanation,
      xp: {
        xp_gained: xpResult.xp_gained + (streakBonusAmount ?? 0),
        total_xp: xpResult.total_xp,
        level: xpResult.level,
        leveled_up: xpResult.leveled_up,
        ...(streakBonusAmount ? { streak_bonus: streakBonusAmount } : {}),
      },
    };
  }

  /**
   * Counts consecutive correct answers for today, working backwards from the
   * most recent insert. Solo uses an in-memory session counter; daily has no
   * session, so we read it from user_daily_progress chronologically.
   */
  private async getDailyAnswerStreak(
    userId: string,
    dateStr: string,
  ): Promise<number> {
    const { data } = await this.supabaseService.client
      .from('user_daily_progress')
      .select('correct')
      .eq('user_id', userId)
      .eq('question_date', dateStr)
      .order('answered_at', { ascending: false });

    if (!data || data.length === 0) return 0;
    let streak = 0;
    for (const r of data as Array<{ correct: boolean }>) {
      if (!r.correct) break;
      streak++;
    }
    return streak;
  }

  /**
   * Returns today's date as a YYYY-MM-DD string in UTC. This is the canonical
   * key used for daily_questions rows.
   *
   * UTC-everywhere: the generator's day/month args (see getTodayUtcParts) must
   * be derived from the SAME UTC date so that the DB lookup key and the
   * generator's "events on this date in history" prompt always agree. Mixing
   * UTC (toISOString) with local time (getDate/getMonth) caused the timezone
   * bug tracked in docs/testing/post-245-followup-plan.md (P1 #2):
   * east-of-UTC users got yesterday's content after local midnight, and
   * west-of-UTC users got tomorrow's before UTC midnight.
   *
   * Note: a fully user-timezone-aware version would key on the user's local
   * date, which requires a user-supplied timezone (profile or request header)
   * and is out of scope here.
   */
  private getTodayDateStr(): string {
    const d = new Date();
    return d.toISOString().slice(0, 10);
  }

  /**
   * Returns the UTC calendar day (1-31) and month (1-12) for today, derived
   * from the SAME source as getTodayDateStr() to keep DB key and generator
   * args consistent across timezones.
   */
  private getTodayUtcParts(): { day: number; month: number } {
    const d = new Date();
    return { day: d.getUTCDate(), month: d.getUTCMonth() + 1 };
  }

  private buildQuestionRefs(
    questions: Array<{
      question_text: string;
      correct_answer: string;
      wrong_choices: string[];
      explanation: string;
    }>,
  ): DailyQuestionRef[] {
    return questions.map((q) => {
      const choices = [q.correct_answer, ...q.wrong_choices.slice(0, 2)];
      for (let k = choices.length - 1; k > 0; k--) {
        const j = Math.floor(Math.random() * (k + 1));
        [choices[k], choices[j]] = [choices[j], choices[k]];
      }
      return {
        question_text: q.question_text,
        correct_answer: q.correct_answer,
        choices,
        explanation: q.explanation,
      };
    });
  }

  /** null = the read failed (not the same as "no set yet"). */
  private async fetchForDate(
    dateStr: string,
  ): Promise<DailyQuestionRef[] | null> {
    const { data, error } = await this.supabaseService.client
      .from('daily_questions')
      .select('questions')
      .eq('question_date', dateStr)
      .maybeSingle();

    if (error) {
      this.logger.warn(
        `[fetchForDate] DB error for date=${dateStr}: ${error.message}`,
        error.code ?? error,
      );
      return null;
    }

    if (!data?.questions) {
      return [];
    }

    const raw = data.questions as Array<{
      question_text: string;
      correct_answer: string;
      wrong_choices: string[];
      explanation: string;
    }>;
    return this.buildQuestionRefs(raw);
  }

  private async saveForDate(
    dateStr: string,
    questions: Array<{
      question_text: string;
      correct_answer: string;
      wrong_choices: string[];
      explanation: string;
    }>,
    headline?: string,
  ): Promise<typeof questions | null> {
    // First write wins (ON CONFLICT DO NOTHING): answers are graded by index, so a published set is never replaced.
    // Returns the stored set when this insert created the row, [] when another writer was first, null on error.
    const { data, error } = await this.supabaseService.client
      .from('daily_questions')
      .upsert(
        {
          question_date: dateStr,
          questions,
          headline: headline?.trim() || null,
        },
        { onConflict: 'question_date', ignoreDuplicates: true },
      )
      .select('questions');

    if (error) {
      this.logger.error(`[saveForDate] Insert error: ${error.message}`);
      return null;
    }
    return (data?.[0]?.questions as typeof questions | undefined) ?? [];
  }
}
