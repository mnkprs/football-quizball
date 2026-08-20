import { Injectable } from '@nestjs/common';
import { LlmService } from '../../llm/llm.service';
import { GeneratedQuestion } from '../question.types';
import {
  getExplicitConstraintsWithMeta,
  getAvoidInstruction,
  getAvoidQuestionsInstruction,
  getConceptSteeringInstruction,
  getEntityTargetsInstruction,
  getAntiConvergenceInstruction,
  getCompactQuestionInstruction,
  getRelativityConstraint,
  getLeagueFameGuidanceForBatch,
  getFactualAccuracyInstruction,
} from '../diversity-hints';
import {
  BaseGenerator,
  GeneratorOptions,
  GeneratorBatchOptions,
} from './base-generator';

interface ClubComboPayload {
  club_a: string;
  club_b: string;
  question_text: string;
  correct_answer: string;
  valid_answers?: string[];
  fifty_fifty_hint?: string;
  explanation: string;
  source_url?: string;
  event_year?: number;
  competition?: string;
  fame_score: number;
  specificity_score: number;
  combinational_thinking_score?: number;
}

const MULTI_ANSWER_RULES = `
CLUB COMBO RULES (strictly enforced):
- Pick two real football clubs that you are confident share at least one real player in their history (senior first-team squad, loan spells count; youth-academy-only does not).
- Prefer pairs where the shared history is verifiable — same country/region or a well-known transfer corridor increases confidence. Avoid a club paired with its own reserve/B team or a trivially-linked sister club.
- "correct_answer" is the single BEST-KNOWN player who played for both — this is the primary/display answer.
- "valid_answers" is the COMPLETE list of every player you are confident played competitively for both clubs, correct_answer included. List all you know (2-6 is typical) — do not pad with guesses, and do not artificially cap at one if you know of more.
- NEVER invent a name. If you are only confident about one player, valid_answers has exactly one entry — that is fine.
- question_text must ask the player to name ONE such player — do not require every valid answer, any one of them is accepted.`;

@Injectable()
export class ClubComboGenerator extends BaseGenerator {
  constructor(llmService: LlmService) {
    super(llmService);
  }

  async generate(options?: GeneratorOptions): Promise<GeneratedQuestion> {
    const systemPrompt = `You are a football transfer historian. Generate a "Club Combo" question: two clubs, and the player must name ONE footballer who played for both.${getAntiConvergenceInstruction()}${getCompactQuestionInstruction()}${getFactualAccuracyInstruction()}${MULTI_ANSWER_RULES}
Return ONLY a valid JSON object with these exact fields:
{
  "club_a": "First club's full common name",
  "club_b": "Second club's full common name",
  "question_text": "e.g. Name a player who has played for both ${'{club_a}'} and ${'{club_b}'}.",
  "correct_answer": "the best-known shared player (short, 1-4 words)",
  "valid_answers": ["every player you are confident played for both clubs, correct_answer included"],
  "fifty_fifty_hint": "a real player who did NOT play for both clubs — plausible decoy, same name format as correct_answer",
  "explanation": "brief explanation naming correct_answer and their spell at each club (1-2 sentences)",
  ${this.getSourceUrlInstruction()},
  "event_year": 2022,
  "competition": "Most relevant league/competition for context, e.g. Eredivisie",
  "fame_score": 7,
  "specificity_score": 3,
  "combinational_thinking_score": 3
}
${this.getFameScoreInstruction('club pairing')}
specificity_score is 1-5: 1 = very well-known pair with many shared players, 3 = moderate, 5 = obscure pair with exactly one known shared player.
combinational_thinking_score 1-10: how much cross-referencing two separate squads' histories this requires. Club Combo is inherently multi-dimensional — use 3-6 typically.`;

    const { promptPart, constraints } = getExplicitConstraintsWithMeta(
      'CLUB_COMBO',
      options?.slotIndex,
      options?.minorityScale,
      options?.targetDifficulty,
    );
    this.logConstraints('CLUB_COMBO', options?.slotIndex, constraints);
    const userPrompt = `Generate a unique Club Combo question. Return JSON only.${promptPart}${getAvoidInstruction(options?.avoidAnswers)}`;

    const result =
      await this.llmService.generateStructuredJson<ClubComboPayload>(
        systemPrompt,
        userPrompt,
      );
    return this.mapQuestion(result);
  }

  async generateBatch(
    options?: GeneratorBatchOptions,
  ): Promise<GeneratedQuestion[]> {
    const questionCount = options?.questionCount ?? 3;
    const systemPrompt = `You are a football transfer historian. Generate ${questionCount} "Club Combo" questions: two clubs, and the player must name ONE footballer who played for both.
Each question must use a DIFFERENT pair of clubs, spanning different countries/leagues where possible.${getAntiConvergenceInstruction()}${getCompactQuestionInstruction()}${getFactualAccuracyInstruction()}${MULTI_ANSWER_RULES}
Return ONLY a valid JSON object with a "questions" array. Each item must include:
{
  "club_a": "First club's full common name",
  "club_b": "Second club's full common name",
  "question_text": "e.g. Name a player who has played for both ${'{club_a}'} and ${'{club_b}'}.",
  "correct_answer": "the best-known shared player",
  "valid_answers": ["every player you are confident played for both clubs, correct_answer included"],
  "fifty_fifty_hint": "a real player who did NOT play for both clubs",
  "explanation": "brief explanation",
  "source_url": "URL to verify",
  "event_year": 2022,
  "competition": "Most relevant league/competition",
  "fame_score": 7,
  "specificity_score": 3,
  "combinational_thinking_score": 3
}
${getLeagueFameGuidanceForBatch('CLUB_COMBO', options?.targetDifficulty)}`;
    const userPrompt = `Generate ${questionCount} Club Combo questions in one batch. ${getRelativityConstraint('CLUB_COMBO', questionCount)}${getConceptSteeringInstruction(options?.concept)}${getEntityTargetsInstruction(options?.entityTargets)}${getAvoidInstruction(options?.avoidAnswers)}${getAvoidQuestionsInstruction(options?.avoidQuestions)}`;

    const result = await this.llmService.generateStructuredJson<{
      questions: ClubComboPayload[];
    }>(systemPrompt, userPrompt);
    return this.mapBatchItems(result.questions ?? [], (item) =>
      this.mapQuestion(item),
    );
  }

  private mapQuestion(result: ClubComboPayload): GeneratedQuestion {
    if (
      !result.question_text ||
      !result.correct_answer ||
      !result.club_a ||
      !result.club_b
    ) {
      throw new Error(
        'Invalid LLM response: missing question_text, correct_answer, club_a, or club_b',
      );
    }

    const seen = new Set<string>();
    const validAnswers = [
      result.correct_answer,
      ...(result.valid_answers ?? []),
    ]
      .filter(
        (name): name is string =>
          typeof name === 'string' && name.trim() !== '',
      )
      .map((name) => name.trim())
      .filter((name) => {
        const key = name.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

    return {
      id: crypto.randomUUID(),
      category: 'CLUB_COMBO',
      difficulty: 'EASY',
      points: 1,
      question_text: result.question_text,
      correct_answer: result.correct_answer,
      valid_answers: validAnswers,
      fifty_fifty_hint: result.fifty_fifty_hint || null,
      fifty_fifty_applicable: true,
      explanation: result.explanation || '',
      source_url:
        typeof result.source_url === 'string' && result.source_url.trim()
          ? result.source_url.trim()
          : undefined,
      image_url: null,
      meta: {
        clubs: [result.club_a.trim(), result.club_b.trim()],
      },
      difficulty_factors: {
        event_year: result.event_year ?? new Date().getFullYear(),
        competition: result.competition ?? 'Unknown',
        fame_score: result.fame_score ?? null,
        category: 'CLUB_COMBO',
        answer_type: 'player name',
        specificity_score: result.specificity_score ?? 3,
        combinational_thinking_score: result.combinational_thinking_score,
      },
    };
  }
}
