import { Injectable, Logger } from '@nestjs/common';
import { LlmService } from '../llm/llm.service';
import { QuestionIntegrityService } from '../questions/validators/question-integrity.service';
import { getCompactQuestionInstruction } from '../questions/diversity-hints';
import type { DailyQuestion } from '../common/interfaces/daily.interface';
import type { GeneratedQuestion } from '../common/interfaces/question.interface';

@Injectable()
export class TodayGenerator {
  private readonly logger = new Logger(TodayGenerator.name);

  constructor(
    private readonly llmService: LlmService,
    private readonly questionIntegrity: QuestionIntegrityService,
  ) {}

  /**
   * Generates 8-10 trivia questions about events that happened on this day in football history,
   * plus a one-line editorial headline summarising the day's most notable event for the lobby.
   *
   * Two-stage pipeline:
   *   1. Grounded LLM generation via Google Search (Vertex AI) — same path as integrity verification.
   *      Cuts down on date/opponent hallucinations because the model can look up real events.
   *   2. Per-question integrity verification (when ENABLE_INTEGRITY_VERIFICATION=true) — drops
   *      circular/contradictory questions and rewrites constraint-mismatched ones.
   */
  async generateForDate(
    day: number,
    month: number,
  ): Promise<{ headline: string; questions: DailyQuestion[] }> {
    const monthNames = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ];
    const dateStr = `${monthNames[month - 1]} ${day}`;

    const systemPrompt = `You are a football trivia expert. Generate "on this day in football history" questions.
Use Google Search to confirm real events on ${dateStr} in football history before writing each question. Do not invent dates, opponents, or scores from memory — verify them.
Rules:
- Each question must be about a real event that happened on ${dateStr} in any year (verify the EXACT date — do not approximate to the same week or month).
- Events: transfers, match results, trophies won, records set, managerial appointments, retirements, etc.
- Answer must be SHORT: a name, team, year, score, or number (1-5 words).
- Generate exactly 8 questions. Each must have 2 plausible wrong choices.
- Vary the years (different decades) and topics.
- Provide a non-empty "explanation" for every question (1-2 sentences with the verified facts).
- The correct_answer must NOT also appear inside the question text as a constraint — never write circular questions like "which team beat X?" with correct_answer "X".
- The correct_answer must satisfy every adjective/nationality/era/role constraint in the question text — never write "which Italian club did X defeat?" with a Spanish answer.
- Also produce a single short editorial "headline" (max 70 characters) that teases the most iconic event from this date — written like a sports newspaper deck. Do not include the year. Keep it punchy. Example: "The night Maradona's hand stunned England."
${getCompactQuestionInstruction()}
Return ONLY a valid JSON object:
{
  "headline": "The night Maradona's hand stunned England.",
  "questions": [
    {
      "question_text": "On ${dateStr} in 2019, which club did Eden Hazard join from Chelsea?",
      "correct_answer": "Real Madrid",
      "wrong_choices": ["Barcelona", "Bayern Munich"],
      "explanation": "Eden Hazard completed his move to Real Madrid on ${dateStr}, 2019."
    }
  ]
}`;

    const userPrompt = `Generate 8 football trivia questions about events on ${dateStr}, plus one short editorial headline. Return JSON with "headline" string and "questions" array only.`;

    let result: { headline?: string; questions?: DailyQuestion[] } | null =
      null;
    try {
      result = await this.llmService.generateStructuredJsonWithWebSearch<{
        headline?: string;
        questions: DailyQuestion[];
      }>(systemPrompt, userPrompt, { useWebSearch: true });
    } catch (err) {
      this.logger.error(
        `[TodayGenerator] Grounded LLM call failed: ${(err as Error).message}`,
      );
      return { headline: '', questions: [] };
    }

    const headline = (result?.headline ?? '').trim().slice(0, 120);
    const rawQuestions = Array.isArray(result?.questions)
      ? result.questions
      : [];
    if (rawQuestions.length === 0) {
      this.logger.warn('[TodayGenerator] No questions in LLM response');
      return { headline, questions: [] };
    }

    const cleaned = this.normalize(rawQuestions);
    if (cleaned.length === 0) {
      this.logger.warn(
        '[TodayGenerator] All questions failed shape normalization',
      );
      return { headline, questions: [] };
    }

    const verified = await this.filterByIntegrity(cleaned, dateStr);
    if (verified.length === 0) {
      this.logger.warn(
        `[TodayGenerator] ${dateStr}: integrity check dropped all ${cleaned.length} questions`,
      );
    }
    return { headline, questions: verified.slice(0, 10) };
  }

  /** Trims, requires non-empty text + answer, clamps wrong_choices to exactly 2, drops blatantly circular ones. */
  private normalize(questions: DailyQuestion[]): DailyQuestion[] {
    return questions
      .filter((q) => q?.question_text?.trim() && q?.correct_answer?.trim())
      .map((q) => ({
        question_text: q.question_text.trim(),
        correct_answer: q.correct_answer.trim(),
        wrong_choices: Array.isArray(q.wrong_choices)
          ? q.wrong_choices
              .filter(
                (s): s is string => typeof s === 'string' && s.trim() !== '',
              )
              .slice(0, 2)
          : [],
        explanation: (q.explanation ?? '').trim(),
      }))
      .filter((q) => q.wrong_choices.length >= 2)
      .filter((q) => !this.isCircular(q));
  }

  /**
   * Cheap pre-flight: catches the most blatant circular questions before paying for verifier
   * tokens. The full LLM-grounded coherence check is the verifier's job.
   */
  private isCircular(q: DailyQuestion): boolean {
    const answer = q.correct_answer.toLowerCase();
    if (!answer) return false;
    const text = q.question_text.toLowerCase();
    const escaped = answer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const wordBoundaryRegex = new RegExp(`\\b${escaped}\\b`);
    return wordBoundaryRegex.test(text);
  }

  /**
   * Runs each question through QuestionIntegrityService when enabled, applying corrections
   * (rewritten question_text / answer / explanation) or dropping invalid ones. No-op when
   * ENABLE_INTEGRITY_VERIFICATION is false — falls back to grounded-only output.
   */
  private async filterByIntegrity(
    questions: DailyQuestion[],
    dateStr: string,
  ): Promise<DailyQuestion[]> {
    if (!this.questionIntegrity.isEnabled || questions.length === 0) {
      if (!this.questionIntegrity.isEnabled) {
        this.logger.warn(
          '[TodayGenerator] ENABLE_INTEGRITY_VERIFICATION is not set — skipping integrity check. Set it on Railway to gate today-in-football generation.',
        );
      }
      return questions;
    }

    const verified = await Promise.all(
      questions.map(async (q, idx) => {
        const wrapped = this.toGeneratedQuestion(q, idx);
        try {
          const vr = await this.questionIntegrity.verify(wrapped);
          if (!vr.valid) {
            this.logger.debug(
              `[TodayGenerator] ${dateStr} #${idx} rejected: ${vr.reason ?? 'unknown'}`,
            );
            return null;
          }
          const corrected: DailyQuestion = {
            question_text: vr.correctedQuestionText?.trim() || q.question_text,
            correct_answer: vr.correctedAnswer?.trim() || q.correct_answer,
            wrong_choices: q.wrong_choices,
            explanation: vr.correctedExplanation?.trim() || q.explanation,
          };
          if (this.isCircular(corrected)) {
            this.logger.debug(
              `[TodayGenerator] ${dateStr} #${idx} dropped after correction: still circular`,
            );
            return null;
          }
          if (
            corrected.question_text !== q.question_text ||
            corrected.correct_answer !== q.correct_answer
          ) {
            this.logger.debug(
              `[TodayGenerator] ${dateStr} #${idx} corrected by integrity verifier`,
            );
          }
          return corrected;
        } catch (err) {
          this.logger.warn(
            `[TodayGenerator] ${dateStr} #${idx} verifier error — dropping: ${(err as Error).message}`,
          );
          return null;
        }
      }),
    );

    return verified.filter((q): q is DailyQuestion => q !== null);
  }

  /**
   * Wraps a daily question into the GeneratedQuestion shape that QuestionIntegrityService
   * expects. The verifier only reads category, question_text, correct_answer, explanation,
   * meta, and difficulty_factors — the rest are filled with sensible neutral defaults.
   */
  private toGeneratedQuestion(
    q: DailyQuestion,
    idx: number,
  ): GeneratedQuestion {
    return {
      id: `today-${idx}`,
      category: 'HISTORY',
      difficulty: 'MEDIUM',
      points: 0,
      question_text: q.question_text,
      correct_answer: q.correct_answer,
      wrong_choices: q.wrong_choices,
      fifty_fifty_hint: null,
      fifty_fifty_applicable: false,
      explanation: q.explanation,
      image_url: null,
    };
  }
}
