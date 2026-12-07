import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionIntegrityService } from './validators/question-integrity.service';
import { QuestionValidator } from './validators/question.validator';
import { GeneratedQuestion, QuestionCategory, Difficulty } from './config';

@Injectable()
export class PoolIntegrityVerifierService {
  private readonly logger = new Logger(PoolIntegrityVerifierService.name);

  constructor(
    private supabaseService: SupabaseService,
    private questionIntegrity: QuestionIntegrityService,
    private questionValidator: QuestionValidator,
  ) {}

  /**
   * Verifies the integrity of pool questions using LLM-based fact-checking.
   * Requires ENABLE_INTEGRITY_VERIFICATION=true.
   * - Fixes questions with wrong answers (correctedAnswer / correctedTop5).
   * - Deletes hallucinated questions (valid: false).
   */
  async verifyPoolIntegrity(options: {
    limit?: number;
    category?: QuestionCategory;
    version?: string;
    apply?: boolean;
    questionIds?: string[];
  }): Promise<{
    scanned: number;
    fixed: number;
    failed: number;
    deleted: number;
    corrections: Array<{
      id: string;
      from: string;
      to: string;
      fields?: string[];
    }>;
    failures: Array<{ id: string; reason: string; question: string }>;
  }> {
    if (!this.questionIntegrity.isEnabled) {
      throw new Error(
        'ENABLE_INTEGRITY_VERIFICATION must be true. Set it in .env to run integrity verification.',
      );
    }

    const THROTTLE_MS = 3000;
    const limit = options.limit ?? 10_000;
    const failures: Array<{ id: string; reason: string; question: string }> =
      [];
    const corrections: Array<{
      id: string;
      from: string;
      to: string;
      fields?: string[];
    }> = [];
    // Rows whose correction failed validation: left as they are, never deleted.
    const rejectedCorrectionIds = new Set<string>();
    let scanned = 0;

    let query = this.supabaseService.client
      .from('question_pool')
      .select('id, category, difficulty, question')
      .neq('category', 'NEWS');

    if (options.questionIds?.length) {
      // Verify only the specified questions (e.g. from a seed-pool run)
      query = query.in('id', options.questionIds);
    } else {
      query = query.order('id', { ascending: true }).limit(limit);
      if (options.category) {
        query = query.eq('category', options.category);
      }
      if (options.version?.trim()) {
        query = query.eq('generation_version', options.version.trim());
      }
    }

    const { data: rows, error } = await query;
    if (error) {
      throw new Error(`[verifyPoolIntegrity] Fetch error: ${error.message}`);
    }

    const poolRows = (rows ?? []) as Array<{
      id: string;
      category: string;
      difficulty: string;
      question: GeneratedQuestion;
    }>;

    for (let i = 0; i < poolRows.length; i++) {
      const row = poolRows[i];
      const q: GeneratedQuestion = {
        ...row.question,
        category: row.category as QuestionCategory,
        difficulty: row.difficulty as Difficulty,
      };

      const vr = await this.questionIntegrity.verify(q);
      scanned += 1;

      if (!vr.valid) {
        failures.push({
          id: row.id,
          reason: vr.reason ?? 'Unknown',
          question: q.question_text?.slice(0, 80) ?? '',
        });
        this.logger.warn(
          `[verifyPoolIntegrity] Failed: ${row.id} — ${vr.reason}`,
        );
      } else if (
        vr.correctedAnswer ||
        vr.correctedTop5 ||
        vr.correctedValidAnswers?.length ||
        vr.correctedQuestionText ||
        vr.correctedExplanation ||
        (vr.correctedMeta && Object.keys(vr.correctedMeta).length > 0) ||
        vr.sourceUrl
      ) {
        const from = q.correct_answer ?? '';
        const to =
          vr.correctedAnswer ??
          (vr.correctedTop5
            ? vr.correctedTop5.map((e) => e.name).join(', ')
            : from);
        const fields = [
          from !== to && 'answer',
          vr.correctedValidAnswers?.length && 'valid_answers',
          vr.correctedQuestionText && 'question_text',
          vr.correctedExplanation && 'explanation',
          vr.correctedMeta &&
            Object.keys(vr.correctedMeta).length > 0 &&
            'meta',
          vr.sourceUrl && 'source_url',
        ].filter(Boolean) as string[];
        const baseMeta = { ...(q.meta ?? {}) };
        const sanitizedCorrectedMeta =
          vr.correctedMeta && Object.keys(vr.correctedMeta).length > 0
            ? this.sanitizeCorrectedMeta(vr.correctedMeta, row.category)
            : vr.correctedMeta;
        const mergedMeta =
          sanitizedCorrectedMeta &&
          Object.keys(sanitizedCorrectedMeta).length > 0
            ? { ...baseMeta, ...sanitizedCorrectedMeta }
            : baseMeta;
        const finalMeta =
          vr.correctedTop5 && row.category === 'TOP_5'
            ? { ...mergedMeta, top5: vr.correctedTop5 }
            : mergedMeta;
        const hasMetaChange =
          (vr.correctedMeta && Object.keys(vr.correctedMeta).length > 0) ||
          (vr.correctedTop5 && row.category === 'TOP_5');

        // Phase 2D: source_url was promoted to a top-level column and
        // stripped from jsonb. Writing source_url into the jsonb payload
        // would be silently erased by enforce_question_jsonb_shape trigger
        // AND would leave the top-level column stale. Route the write to
        // the top-level column instead; keep the jsonb payload for the
        // behavior-specific fields only.
        const updatedQuestion: GeneratedQuestion = {
          ...row.question,
          ...(to && { correct_answer: to }),
          ...(vr.correctedValidAnswers?.length && {
            valid_answers: vr.correctedValidAnswers,
          }),
          ...(vr.correctedQuestionText && {
            question_text: vr.correctedQuestionText,
          }),
          ...(vr.correctedExplanation && {
            explanation: vr.correctedExplanation,
          }),
          ...(hasMetaChange && { meta: finalMeta }),
        };

        // Same gate as persistQuestionsToPool: a corrected answer can land on
        // one of the wrong_choices. id/category/difficulty live in columns, not jsonb.
        let check: { valid: boolean; reason?: string };
        try {
          check = this.questionValidator.validate({
            ...updatedQuestion,
            id: row.id,
            category: q.category,
            difficulty: q.difficulty,
          });
        } catch (err) {
          // A malformed LLM correction (e.g. a non-string TOP_5 name) throws: fail this row, keep the batch going.
          check = { valid: false, reason: `invalid correction (${(err as Error).message})` };
        }
        if (!check.valid) {
          failures.push({
            id: row.id,
            reason: `correction rejected: ${check.reason}`,
            question: q.question_text?.slice(0, 80) ?? '',
          });
          rejectedCorrectionIds.add(row.id);
          this.logger.warn(
            `[verifyPoolIntegrity] Correction rejected: ${row.id} — ${check.reason}`,
          );
        } else {
          corrections.push({ id: row.id, from, to, fields });
          this.logger.debug(
            `[verifyPoolIntegrity] Fix: ${row.id} — ${fields.join(', ')} (answer: "${from}" → "${to}")`,
          );

          if (options.apply) {
            const updatePayload: {
              question: GeneratedQuestion;
              source_url?: string;
            } = {
              question: updatedQuestion,
            };
            if (vr.sourceUrl) updatePayload.source_url = vr.sourceUrl;
            const { error: updErr } = await this.supabaseService.client
              .from('question_pool')
              .update(updatePayload)
              .eq('id', row.id);
            if (updErr) {
              this.logger.error(
                `[verifyPoolIntegrity] Update error ${row.id}: ${updErr.message}`,
              );
            }
          }
        }
      }

      if ((i + 1) % 5 === 0) {
        await new Promise((r) => setTimeout(r, THROTTLE_MS));
      }
    }

    let deleted = 0;
    if (options.apply && failures.length > 0) {
      const ids = failures
        .map((f) => f.id)
        .filter((id) => !rejectedCorrectionIds.has(id));
      const BATCH_SIZE = 50;
      const deleteErrors: string[] = [];
      for (let i = 0; i < ids.length; i += BATCH_SIZE) {
        const batch = ids.slice(i, i + BATCH_SIZE);
        const { error: delErr } = await this.supabaseService.client
          .from('question_pool')
          .delete()
          .in('id', batch);
        if (delErr) {
          this.logger.error(
            `[verifyPoolIntegrity] Delete error (batch ${i / BATCH_SIZE + 1}): ${delErr.message}`,
          );
          deleteErrors.push(delErr.message);
          continue;
        }
        deleted += batch.length;
      }
      if (deleted > 0) {
        this.logger.debug(
          `[verifyPoolIntegrity] Deleted ${deleted} hallucinated questions`,
        );
      }
      if (deleteErrors.length > 0) {
        this.logger.warn(
          `[verifyPoolIntegrity] ${deleteErrors.length} delete batch(es) failed — some hallucinated questions may remain`,
        );
      }
    }

    if (options.apply && corrections.length > 0) {
      this.logger.debug(
        `[verifyPoolIntegrity] Fixed ${corrections.length} questions with wrong answers`,
      );
    }

    return {
      scanned,
      fixed: corrections.length,
      failed: failures.length,
      deleted,
      corrections,
      failures,
    };
  }

  /**
   * Strips LLM hallucination where correctedMeta is wrapped in a category-named key
   * e.g. { "PLAYER_ID": { "career": [...] } } → { "career": [...] }
   */
  private sanitizeCorrectedMeta(
    correctedMeta: Record<string, unknown>,
    category: string,
  ): Record<string, unknown> {
    const keys = Object.keys(correctedMeta);
    if (
      keys.length === 1 &&
      keys[0] === category &&
      typeof correctedMeta[category] === 'object' &&
      correctedMeta[category] !== null
    ) {
      return correctedMeta[category] as Record<string, unknown>;
    }
    return correctedMeta;
  }
}
