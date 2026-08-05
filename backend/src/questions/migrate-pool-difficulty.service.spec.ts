import { Test, TestingModule } from '@nestjs/testing';
import { MigratePoolDifficultyService } from './migrate-pool-difficulty.service';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionsService } from './questions.service';
import { QuestionValidator } from './validators/question.validator';
import { ThresholdConfigService } from './threshold-config.service';
import { MATURE_ELO_GAMES } from './config/question-elo.config';
import type { GeneratedQuestion } from './config';

// ─── Fixtures ────────────────────────────────────────────────────────────────

type PoolRowFixture = {
  id: string;
  category: string;
  difficulty: string;
  raw_score: number | null;
  allowed_difficulties: string[] | null;
  generation_version: string | null;
  question_elo: number | null;
  elo_games: number;
  question: GeneratedQuestion;
};

/**
 * A row stored as MEDIUM. The stubbed scorer below always re-scores it to HARD,
 * so any row that reaches the scorer produces a visible update.
 */
function makeRow(overrides: Partial<PoolRowFixture> = {}): PoolRowFixture {
  return {
    id: 'row-1',
    category: 'HISTORY',
    difficulty: 'MEDIUM',
    raw_score: 0.3,
    allowed_difficulties: ['MEDIUM'],
    generation_version: 'v1',
    question_elo: null,
    elo_games: 0,
    question: {
      id: 'q1',
      question_text: 'Q?',
      correct_answer: 'A',
      wrong_choices: ['W1', 'W2', 'W3'],
      explanation: 'why',
      category: 'HISTORY',
      difficulty: 'MEDIUM',
      points: 2,
    } as GeneratedQuestion,
    ...overrides,
  };
}

type AppliedUpdate = { id: string; payload: Record<string, unknown> };

async function buildService(rows: PoolRowFixture[]): Promise<{
  service: MigratePoolDifficultyService;
  applied: AppliedUpdate[];
  scoreQuestionWithDetails: jest.Mock;
}> {
  const applied: AppliedUpdate[] = [];

  const supabaseMock = {
    client: {
      from: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        order: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        range: jest.fn().mockResolvedValue({ data: rows, error: null }),
        update: jest.fn((payload: Record<string, unknown>) => ({
          eq: jest.fn((_column: string, id: string) => {
            applied.push({ id, payload });
            return Promise.resolve({ error: null });
          }),
        })),
      })),
    },
  };

  const scoreQuestionWithDetails = jest.fn((question: GeneratedQuestion) => ({
    scored: {
      ...question,
      difficulty: 'HARD',
      points: 3,
      raw_score: 0.5,
      allowedDifficulties: ['HARD'],
    },
  }));

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      MigratePoolDifficultyService,
      { provide: SupabaseService, useValue: supabaseMock },
      { provide: QuestionsService, useValue: { scoreQuestionWithDetails } },
      { provide: QuestionValidator, useValue: { validate: jest.fn() } },
      {
        provide: ThresholdConfigService,
        useValue: {
          getThresholds: jest.fn().mockReturnValue({
            rawThresholdEasy: 0.26,
            rawThresholdMedium: 0.44,
            boundaryTolerance: 0.08,
          }),
        },
      },
    ],
  }).compile();

  return {
    service: module.get<MigratePoolDifficultyService>(MigratePoolDifficultyService),
    applied,
    scoreQuestionWithDetails,
  };
}

// ─── Measurement beats prediction ────────────────────────────────────────────

describe('MigratePoolDifficultyService — elo-calibrated rows are not re-scored', () => {
  beforeEach(() => jest.clearAllMocks());

  it('skips a mature elo-calibrated row while still re-scoring an immature one', async () => {
    const mature = makeRow({
      id: 'mature',
      question_elo: 1550,
      elo_games: MATURE_ELO_GAMES,
    });
    const immature = makeRow({
      id: 'immature',
      question_elo: 1100,
      elo_games: MATURE_ELO_GAMES - 1,
    });
    const { service, applied, scoreQuestionWithDetails } = await buildService([
      mature,
      immature,
    ]);

    const result = await service.migrate({ apply: true });

    expect(result.scanned).toBe(2);
    expect(result.eloCalibrated).toBe(1);
    expect(result.wouldUpdate).toBe(1);
    expect(result.updated).toBe(1);
    // The measured row never even reaches the frozen-factor scorer.
    expect(scoreQuestionWithDetails).toHaveBeenCalledTimes(1);
    expect(applied.map((u) => u.id)).toEqual(['immature']);
    expect(applied[0].payload.difficulty).toBe('HARD');
    expect(applied[0].payload.allowed_difficulties).toEqual(['HARD']);
    expect(result.changes.map((c) => c.id)).toEqual(['immature']);
  });

  it('writes nothing at all when every row is elo-calibrated', async () => {
    const { service, applied } = await buildService([
      makeRow({ id: 'a', question_elo: 700, elo_games: MATURE_ELO_GAMES }),
      makeRow({ id: 'b', question_elo: 2100, elo_games: MATURE_ELO_GAMES + 500 }),
    ]);

    const result = await service.migrate({ apply: true });

    expect(result.eloCalibrated).toBe(2);
    expect(result.wouldUpdate).toBe(0);
    expect(result.seeded).toBe(0);
    expect(applied).toHaveLength(0);
  });

  it('re-scores a row with many elo_games but no learned question_elo', async () => {
    const { service, applied } = await buildService([
      makeRow({ id: 'no-elo', question_elo: null, elo_games: MATURE_ELO_GAMES + 10 }),
    ]);

    const result = await service.migrate({ apply: true });

    expect(result.eloCalibrated).toBe(0);
    expect(applied.map((u) => u.id)).toEqual(['no-elo']);
  });

  it('re-scores a mature PLAYER_ID row while skipping a mature HISTORY one', async () => {
    // PLAYER_ID is drawn by solo hardcore and duel, so it does accumulate a
    // mature question_elo — but its difficulty is fixed by board slot and the
    // re-bander refuses it. Skipping it here would leave it with no maintainer.
    const { service, applied, scoreQuestionWithDetails } = await buildService([
      makeRow({
        id: 'player-id',
        category: 'PLAYER_ID',
        question_elo: 1900,
        elo_games: MATURE_ELO_GAMES + 100,
      }),
      makeRow({ id: 'history', question_elo: 1550, elo_games: MATURE_ELO_GAMES }),
    ]);

    const result = await service.migrate({ apply: true });

    expect(result.eloCalibrated).toBe(1);
    expect(scoreQuestionWithDetails).toHaveBeenCalledTimes(1);
    expect(applied.map((u) => u.id)).toEqual(['player-id']);
    expect(applied[0].payload.difficulty).toBe('HARD');
    // Already learned — the seed must not overwrite it.
    expect(applied[0].payload.question_elo).toBeUndefined();
  });

  it('re-scores mature rows in categories that are not band-served', async () => {
    const { service, applied } = await buildService([
      makeRow({
        id: 'news',
        category: 'NEWS',
        question_elo: 1200,
        elo_games: MATURE_ELO_GAMES + 5,
      }),
      makeRow({
        id: 'higher-or-lower',
        category: 'HIGHER_OR_LOWER',
        question_elo: 800,
        elo_games: MATURE_ELO_GAMES,
      }),
    ]);

    const result = await service.migrate({ apply: true });

    expect(result.eloCalibrated).toBe(0);
    expect(applied.map((u) => u.id)).toEqual(['news', 'higher-or-lower']);
  });

  it('re-scores mature LOGO_QUIZ rows — question_elo is a free-pool gate there', async () => {
    const { service, applied } = await buildService([
      makeRow({
        id: 'logo',
        category: 'LOGO_QUIZ',
        question_elo: 4200,
        elo_games: MATURE_ELO_GAMES + 1,
      }),
    ]);

    const result = await service.migrate({ apply: true });

    expect(result.eloCalibrated).toBe(0);
    expect(applied.map((u) => u.id)).toEqual(['logo']);
    // Never seeded: the LOGO_QUIZ composite gate must survive a re-score.
    expect(applied[0].payload.question_elo).toBeUndefined();
    expect(result.seeded).toBe(0);
  });
});
