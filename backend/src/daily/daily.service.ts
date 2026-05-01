import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SupabaseService } from '../supabase/supabase.service';
import { TodayGenerator } from './today.generator';
import { RedisService } from '../redis/redis.service';
import type { DailyQuestionRef } from '../common/interfaces/daily.interface';

@Injectable()
export class DailyService implements OnModuleInit {
  private readonly logger = new Logger(DailyService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly todayGenerator: TodayGenerator,
    private readonly redisService: RedisService,
  ) {}

  onModuleInit() {
    this.logger.debug('[INIT] Daily: checking today\'s questions...');
    void this.pregenerateToday().catch((err) =>
      this.logger.error(`[INIT] Daily pre-generate failed: ${(err as Error).message}`),
    );
  }

  /**
   * Returns today's questions from DB. Same set for all users.
   * Fetches instantly when pre-generated; falls back to generate+save if missing.
   * Generates and caches if not yet created.
   */
  async getTodaysQuestions(): Promise<DailyQuestionRef[]> {
    const today = this.getTodayDateStr();
    const existing = await this.fetchForDate(today);
    if (existing.length > 0) {
      return existing;
    }

    this.logger.debug(`[getTodaysQuestions] No questions for ${today}, generating...`);
    const { headline, questions: generated } = await this.todayGenerator.generateForDate(
      new Date().getDate(),
      new Date().getMonth() + 1,
    );

    if (generated.length === 0) {
      return [];
    }

    await this.saveForDate(today, generated, headline);
    return this.buildQuestionRefs(generated);
  }

  @Cron(CronExpression.EVERY_DAY_AT_1AM)
  async pregenerateTodayCron() {
    const acquired = await this.redisService.acquireLock('lock:cron:daily-pregenerate', 600);
    if (!acquired) return;
    try {
      this.logger.debug('[CRON] Daily pre-generate (1AM): running...');
      return this.pregenerateToday();
    } finally {
      await this.redisService.releaseLock('lock:cron:daily-pregenerate');
    }
  }

  async pregenerateToday(): Promise<void> {
    const today = this.getTodayDateStr();
    const existing = await this.fetchForDate(today);
    if (existing.length > 0) {
      this.logger.debug(`[pregenerateToday] ${today} already has questions, skipping`);
      return;
    }

    this.logger.debug(`[pregenerateToday] generating for ${today}`);
    const { headline, questions: generated } = await this.todayGenerator.generateForDate(
      new Date().getDate(),
      new Date().getMonth() + 1,
    );

    if (generated.length > 0) {
      await this.saveForDate(today, generated, headline);
      this.logger.debug(`[pregenerateToday] saved ${generated.length} questions for ${today}`);
    }
  }

  /**
   * Returns metadata for today's daily challenge (count, next reset time, lobby headline).
   * Does not trigger generation — returns 0 / empty headline if not yet created.
   */
  async getMetadata(): Promise<{ count: number; resetsAt: string; publishedAt: string | null; headline: string | null }> {
    const today = this.getTodayDateStr();

    const { data } = await this.supabaseService.client
      .from('daily_questions')
      .select('questions, created_at, headline')
      .eq('question_date', today)
      .maybeSingle();

    const raw = (data?.questions ?? []) as Array<{ question_text: string; correct_answer: string; wrong_choices: string[]; explanation: string }>;
    const count = raw.length;
    const publishedAt = count > 0 ? ((data?.created_at as string) ?? null) : null;
    const headline = (data?.headline as string | null | undefined) ?? null;

    const now = new Date();
    const tomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    const resetsAt = tomorrow.toISOString();

    return { count, resetsAt, publishedAt, headline };
  }

  private getTodayDateStr(): string {
    const d = new Date();
    return d.toISOString().slice(0, 10);
  }

  private buildQuestionRefs(
    questions: Array<{ question_text: string; correct_answer: string; wrong_choices: string[]; explanation: string }>,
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

  private async fetchForDate(dateStr: string): Promise<DailyQuestionRef[]> {
    const { data, error } = await this.supabaseService.client
      .from('daily_questions')
      .select('questions')
      .eq('question_date', dateStr)
      .maybeSingle();

    if (error || !data?.questions) {
      return [];
    }

    const raw = data.questions as Array<{ question_text: string; correct_answer: string; wrong_choices: string[]; explanation: string }>;
    return this.buildQuestionRefs(raw);
  }

  private async saveForDate(
    dateStr: string,
    questions: Array<{ question_text: string; correct_answer: string; wrong_choices: string[]; explanation: string }>,
    headline?: string,
  ): Promise<void> {
    const { error } = await this.supabaseService.client
      .from('daily_questions')
      .upsert(
        { question_date: dateStr, questions, headline: headline?.trim() || null },
        { onConflict: 'question_date' },
      );

    if (error) {
      this.logger.error(`[saveForDate] Insert error: ${error.message}`);
    }
  }
}
