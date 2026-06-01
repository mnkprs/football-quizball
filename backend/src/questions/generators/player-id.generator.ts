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
  getSingleAnswerInstruction,
  getRelativityConstraint,
  getLeagueFameGuidanceForBatch,
  getFactualAccuracyInstruction,
  getSquadPlayerInstruction,
} from '../diversity-hints';
import {
  BaseGenerator,
  GeneratorOptions,
  GeneratorBatchOptions,
} from './base-generator';

interface CareerEntry {
  club: string;
  from: string;
  to: string;
  is_loan?: boolean;
}

interface PlayerIdPayload {
  player_name: string;
  career: CareerEntry[];
  nationality: string;
  position: string;
  wrong_player_name: string;
  wrong_choices?: string[];
  image_url: string | null;
  source_url?: string;
  competition: string;
  event_year: number;
  fame_score: number;
  specificity_score?: number;
  combinational_thinking_score?: number;
  question_text?: string;
  explanation?: string;
}

@Injectable()
export class PlayerIdGenerator extends BaseGenerator {
  constructor(llmService: LlmService) {
    super(llmService);
  }

  async generate(options?: GeneratorOptions): Promise<GeneratedQuestion> {
    const systemPrompt = `You are a football expert. Generate a "Guess the Player" question where the player's career clubs are shown.
Pick a professional footballer who had a real career but is NOT a universally famous superstar — think squad players, backup goalkeepers, journeymen, cult heroes, dependable pros. Any era, any well-known league.${getSquadPlayerInstruction()}${getSingleAnswerInstruction()}${getAntiConvergenceInstruction()}${getCompactQuestionInstruction()}${getFactualAccuracyInstruction()}
Return ONLY a valid JSON object with these exact fields:
{
  "player_name": "Full Name",
  "career": [{"club": "Club Name", "from": "YYYY", "to": "YYYY or Present", "is_loan": false}],
  "nationality": "Nationality",
  "position": "Position",
  "wrong_player_name": "A different real player who played in a similar era/league (decoy for 50-50)",${this.wrongChoicesPromptBlock('player')}
  "image_url": null,
  ${this.getSourceUrlInstruction()},
  "competition": "most notable league/competition where this player was famous e.g. Premier League",
  "event_year": 2022,
  "fame_score": 9,
  "specificity_score": 2,
  "combinational_thinking_score": 2,
  "question_text": "Question prompt shown to the player",
  "explanation": "Brief explanation naming the player and career summary"
}
CRITICAL: The career array must be COMPLETE from the player's first professional club to their last. NEVER omit or truncate early clubs (e.g. Den Bosch, Heerenveen, youth clubs). Include every club in chronological order. Use source_url to verify the full career before returning.
The career array must have at least 3 entries.
combinational_thinking_score 1-10: 1 = single fact (iconic player with unique path), 5 = combines career path + era + league, 10 = multi-dimensional reasoning across many clubs/eras. All career data must be factually accurate.
Set "is_loan": true for any spell where the player was on loan, otherwise false.
${this.getFameScoreInstruction('player')}
specificity_score is 1-5: 1 = iconic player with unique club path, 3 = known player but career path not top-of-mind, 5 = obscure player few would recognize.`;

    const { promptPart, constraints } = getExplicitConstraintsWithMeta(
      'PLAYER_ID',
      options?.slotIndex,
      options?.minorityScale,
      options?.targetDifficulty,
    );
    this.logConstraints('PLAYER_ID', options?.slotIndex, constraints);
    const userPrompt = `Generate a unique "guess the player" challenge with accurate career history. Return JSON only.${promptPart}${getAvoidInstruction(options?.avoidAnswers)}`;

    const result =
      await this.llmService.generateStructuredJson<PlayerIdPayload>(
        systemPrompt,
        userPrompt,
      );
    return this.mapQuestion(result);
  }

  async generateBatch(
    options?: GeneratorBatchOptions,
  ): Promise<GeneratedQuestion[]> {
    const questionCount = options?.questionCount ?? 2;
    const systemPrompt = `You are a football expert. Generate ${questionCount} "Guess the Player" questions where each player is identified by a factual career path.
Each player must be a real professional footballer who is NOT a universally famous superstar — target squad players, journeymen, backup roles, cult heroes at specific clubs. Any well-known league or era.${getSquadPlayerInstruction()}${getSingleAnswerInstruction()}${getAntiConvergenceInstruction()}${getCompactQuestionInstruction()}${getFactualAccuracyInstruction()}
Return ONLY a valid JSON object with a "questions" array. Each question must include:
{
  "player_name": "Full Name",
  "career": [{"club": "Club Name", "from": "YYYY", "to": "YYYY or Present", "is_loan": false}],
  "nationality": "Nationality",
  "position": "Position",
  "wrong_player_name": "A plausible wrong player",
  "wrong_choices": ["plausible wrong player 1", "plausible wrong player 2", "plausible wrong player 3"],
  "image_url": null,
  "source_url": "URL to verify the player and career",
  "competition": "most notable competition",
  "event_year": 2022,
  "fame_score": 8,
  "specificity_score": 2,
  "combinational_thinking_score": 2,
  "question_text": "Prompt",
  "explanation": "Short explanation"
}
Set "is_loan": true for any loan spell in the career path, otherwise false.
CRITICAL: career must be COMPLETE from first professional club to last — never omit early clubs. Verify via source_url (Wikipedia, Transfermarkt).
${getLeagueFameGuidanceForBatch('PLAYER_ID')}`;
    const userPrompt = `Generate ${questionCount} player-id questions in one batch. ${getRelativityConstraint('PLAYER_ID', questionCount)}${getConceptSteeringInstruction(options?.concept)}${getEntityTargetsInstruction(options?.entityTargets)}${getAvoidInstruction(options?.avoidAnswers)}${getAvoidQuestionsInstruction(options?.avoidQuestions)}`;

    const result = await this.llmService.generateStructuredJson<{
      questions: PlayerIdPayload[];
    }>(systemPrompt, userPrompt);
    return this.mapBatchItems(result.questions ?? [], (item) =>
      this.mapQuestion(item),
    );
  }

  private mapQuestion(result: PlayerIdPayload): GeneratedQuestion {
    if (!result.player_name || !result.career?.length) {
      throw new Error('Invalid LLM response: missing player_name or career');
    }

    // Filter out any non-object elements (LLM garbage strings that sometimes leak into arrays)
    const career = result.career.filter(
      (c): c is CareerEntry =>
        typeof c === 'object' &&
        c !== null &&
        typeof (c as CareerEntry).club === 'string',
    );
    if (career.length < 1) {
      throw new Error(
        'Invalid LLM response: career array has no valid entries after filtering',
      );
    }

    const careerText = career
      .map((c) => `${c.club}${c.is_loan ? ' [Loan]' : ''} (${c.from}–${c.to})`)
      .join(' → ');

    return {
      id: crypto.randomUUID(),
      category: 'PLAYER_ID',
      difficulty: 'EASY',
      points: 1,
      question_text:
        result.question_text ?? 'Identify the player from their career path:',
      correct_answer: result.player_name,
      wrong_choices: this.extractWrongChoices(
        result.wrong_choices,
        result.player_name,
      ),
      fifty_fifty_hint: result.wrong_player_name || null,
      fifty_fifty_applicable: true,
      explanation:
        result.explanation ??
        `The player is ${result.player_name}. Career: ${careerText}`,
      source_url:
        typeof result.source_url === 'string' && result.source_url.trim()
          ? result.source_url.trim()
          : undefined,
      image_url: result.image_url,
      meta: {
        career,
        nationality: result.nationality,
        position: result.position,
      },
      difficulty_factors: {
        event_year: result.event_year ?? new Date().getFullYear(),
        competition: result.competition ?? 'Unknown',
        fame_score: result.fame_score ?? null,
        category: 'PLAYER_ID',
        answer_type: 'name',
        specificity_score: result.specificity_score ?? 3,
        combinational_thinking_score: result.combinational_thinking_score,
      },
    };
  }
}
