import { Injectable, Logger } from '@nestjs/common';
import { LlmService } from '../llm/llm.service';
import { getCompactQuestionInstruction } from '../questions/diversity-hints';
import type { DailyQuestion } from '../common/interfaces/daily.interface';

@Injectable()
export class TodayGenerator {
  private readonly logger = new Logger(TodayGenerator.name);

  constructor(private readonly llmService: LlmService) {}

  /**
   * Generates 8-10 trivia questions about events that happened on this day in football history,
   * plus a one-line editorial headline summarising the day's most notable event for the lobby.
   */
  async generateForDate(day: number, month: number): Promise<{ headline: string; questions: DailyQuestion[] }> {
    const monthNames = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    const dateStr = `${monthNames[month - 1]} ${day}`;

    const systemPrompt = `You are a football trivia expert. Generate "on this day in football history" questions.
Rules:
- Each question must be about a real event that happened on ${dateStr} in any year.
- Events: transfers, match results, trophies won, records set, managerial appointments, retirements, etc.
- Answer must be SHORT: a name, team, year, score, or number (1-5 words).
- Generate exactly 8 questions. Each must have 2 plausible wrong choices.
- Vary the years (different decades) and topics.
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

    try {
      const result = await this.llmService.generateStructuredJson<{
        headline?: string;
        questions: DailyQuestion[];
      }>(systemPrompt, userPrompt);

      const questions = result?.questions ?? [];
      const headline = (result?.headline ?? '').trim().slice(0, 120);
      if (!Array.isArray(questions) || questions.length === 0) {
        this.logger.warn('[TodayGenerator] No questions in LLM response');
        return { headline, questions: [] };
      }

      const cleaned = questions
        .filter((q) => q.question_text?.trim() && q.correct_answer?.trim())
        .map((q) => ({
          question_text: q.question_text.trim(),
          correct_answer: q.correct_answer.trim(),
          wrong_choices: Array.isArray(q.wrong_choices)
            ? q.wrong_choices.filter((s): s is string => typeof s === 'string' && s.trim() !== '').slice(0, 2)
            : [],
          explanation: (q.explanation ?? '').trim(),
        }))
        .filter((q) => q.wrong_choices.length >= 2)
        .slice(0, 10);

      return { headline, questions: cleaned };
    } catch (err) {
      this.logger.error(`[TodayGenerator] Failed: ${(err as Error).message}`);
      return { headline: '', questions: [] };
    }
  }
}
