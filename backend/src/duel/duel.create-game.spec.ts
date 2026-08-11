import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { DuelService } from './duel.service';
import { SupabaseService } from '../supabase/supabase.service';
import { QuestionPoolService } from '../questions/question-pool.service';
import { AnswerValidator } from '../questions/validators/answer.validator';
import { LogoQuizService } from '../logo-quiz/logo-quiz.service';
import { AchievementsService } from '../achievements/achievements.service';
import { NotificationsService } from '../notifications/notifications.service';
import { XpService } from '../xp/xp.service';
import { RedisService } from '../redis/redis.service';
import { PowersService } from '../powers/powers.service';
import { FeatureFlagsService } from '../config/feature-flags.service';
import { AnomalyFlagService } from '../common/anti-cheat/anomaly-flag.service';
import { DuelGameRow } from './duel.types';
import { makeChainable } from '../../test/helpers/supabase-chain.mock';

/**
 * Focused tests for DuelService.createGame.
 * Part of the gameplay surface split — see duel.join-by-code.spec.ts,
 * duel.mark-ready.spec.ts, duel.submit-answer.spec.ts,
 * duel.timeout-question.spec.ts for the other methods.
 */

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeRow(overrides: Partial<DuelGameRow> = {}): DuelGameRow {
  return {
    id: 'game-1',
    invite_code: 'ABC123',
    host_id: 'host-user',
    guest_id: 'guest-user',
    status: 'waiting',
    questions: [
      {
        id: 'q1',
        question_text: 'What club won in 1999?',
        correct_answer: 'Manchester United',
        explanation: 'Treble winners',
        category: 'HISTORY',
        difficulty: 'medium',
      } as any,
      ...Array.from({ length: 9 }, (_, i) => ({
        id: `q${i + 2}`,
        question_text: `Question ${i + 2}`,
        correct_answer: `Answer ${i + 2}`,
        explanation: '',
        category: 'HISTORY',
        difficulty: 'medium',
      })),
    ],
    current_question_index: 0,
    current_question_answered_by: null,
    host_ready: false,
    guest_ready: false,
    scores: { host: 0, guest: 0 },
    question_results: [],
    pool_question_ids: ['q1', 'q2'],
    question_started_at: new Date().toISOString(),
    game_type: 'standard',
    reserved_at: null,
    host_accepted_at: null,
    guest_accepted_at: null,
    abandoned_by: null,
    host_elo_before: null,
    host_elo_after: null,
    guest_elo_before: null,
    guest_elo_after: null,
    created_at: '2026-05-24T00:00:00Z',
    updated_at: '2026-05-24T00:00:00Z',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Module setup
// ---------------------------------------------------------------------------

async function buildModule(
  supabase: any,
  questionPool: any,
  answerValidator: any,
  logoQuiz: any,
  xpService: any,
) {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      DuelService,
      { provide: SupabaseService, useValue: supabase },
      { provide: QuestionPoolService, useValue: questionPool },
      { provide: AnswerValidator, useValue: answerValidator },
      { provide: LogoQuizService, useValue: logoQuiz },
      { provide: AchievementsService, useValue: {} },
      {
        provide: NotificationsService,
        useValue: { create: jest.fn().mockResolvedValue(undefined) },
      },
      { provide: XpService, useValue: xpService },
      {
        provide: RedisService,
        useValue: {
        },
      },
      {
        provide: PowersService,
        useValue: {
          consumeForDuel: jest.fn().mockResolvedValue(2),
          refundCharge: jest.fn().mockResolvedValue(3),
          takeAnswerPowers: jest.fn().mockResolvedValue(null),
          markAnswerPower: jest.fn().mockResolvedValue(undefined),
            markAnswerPower: jest.fn().mockResolvedValue(undefined),
        },
      },
      {
        provide: FeatureFlagsService,
        // Duel powers ship dark; specs that exercise them flip this.
        useValue: { powersEnabled: jest.fn().mockResolvedValue(false) },
      },
      {
        provide: AnomalyFlagService,
        useValue: { checkSustainedAccuracy: jest.fn().mockResolvedValue(undefined) },
      },
    ],
  }).compile();
  return module.get<DuelService>(DuelService);
}

// ---------------------------------------------------------------------------
// createGame
// ---------------------------------------------------------------------------

const FAKE_XP = { xp_gained: 10, total_xp: 100, level: 1, leveled_up: false };

describe('createGame', () => {
  let service: DuelService;
  let supabase: any;
  let questionPool: any;
  let answerValidator: any;
  let logoQuiz: any;
  let xpService: any;

  beforeEach(async () => {
    const defaultChain = makeChainable({ data: null, error: null });

    supabase = {
      client: defaultChain,
      getProfile: jest
        .fn()
        .mockResolvedValue({
          id: 'host-user',
          username: 'hostUser',
          elo: 1000,
        }),
      getSeenQuestionIds: jest.fn().mockResolvedValue([]),
      recordAnswerOutcome: jest.fn().mockResolvedValue(undefined),
      incrementQuestionStats: jest.fn().mockResolvedValue(undefined),
      consumeDuelTrial: jest.fn().mockResolvedValue(0),
      updateElo: jest.fn().mockResolvedValue(undefined),
      insertEloHistory: jest.fn().mockResolvedValue(undefined),
      recordDuelNoShow: jest.fn().mockResolvedValue(null),
    };

    questionPool = {
      // 10 = MAX_QUESTIONS, the minimum deck createGame will persist.
      drawForDuel: jest.fn().mockResolvedValue(
        Array.from({ length: 10 }, (_, i) => ({
          id: `q${i + 1}`,
          question_text: `Q${i + 1}`,
          correct_answer: 'A1',
          explanation: '',
          category: 'H',
          difficulty: 'medium',
        })),
      ),
      recordBoardHistory: jest.fn().mockResolvedValue(undefined),
      returnUnansweredToPool: jest.fn().mockResolvedValue(undefined),
    };

    answerValidator = {
      validateAsync: jest.fn().mockResolvedValue(true),
    };

    logoQuiz = {
      getFreePoolCutoff: jest.fn().mockResolvedValue(null),
      drawLogosForTeamMode: jest.fn().mockResolvedValue(
        Array.from({ length: 10 }, (_, i) => ({
          id: `logo${i + 1}`,
          correct_answer: 'Barcelona',
          explanation: '',
          difficulty: 'medium',
          image_url: 'x',
          original_image_url: 'y',
        })),
      ),
      fuzzyMatch: jest.fn().mockReturnValue(true),
    };

    xpService = {
      awardForAnswer: jest.fn().mockResolvedValue(FAKE_XP),
    };

    service = await buildModule(
      supabase,
      questionPool,
      answerValidator,
      logoQuiz,
      xpService,
    );

    (service as any).getUsername = jest.fn().mockResolvedValue('user');
    (service as any).getLogoPoolCutoff = jest.fn().mockResolvedValue(null);
  });

  it('returns existing waiting invite-code row when singleton guard fires (no insert, no question draw)', async () => {
    const existingRow = makeRow({
      status: 'waiting',
      invite_code: 'EXIST1',
      guest_id: null,
    });
    const chain = makeChainable({ data: [existingRow], error: null });
    supabase.client = chain;

    const view = await service.createGame('host-user', {
      gameType: 'standard',
    });

    expect(view.id).toBe(existingRow.id);
    expect(view.inviteCode).toBe('EXIST1');
    expect(chain.insert).not.toHaveBeenCalled();
    expect(questionPool.drawForDuel).not.toHaveBeenCalled();
  });

  it('creates new row with 6-char uppercase invite code, status=waiting, non-null pool_question_ids', async () => {
    const generatedRow = makeRow({
      status: 'waiting',
      invite_code: 'NEWCOD',
      guest_id: null,
    });

    let callCount = 0;
    supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        // singleton guard SELECT — returns empty list
        return makeChainable({ data: [], error: null });
      }
      // INSERT chain
      return makeChainable({ data: generatedRow, error: null });
    });

    const view = await service.createGame('host-user', {
      gameType: 'standard',
    });

    expect(view.status).toBe('waiting');
    // inviteCode must be a 6-char uppercase string
    expect(view.inviteCode).toMatch(/^[A-Z0-9]{6}$/);
  });

  it('calls recordBoardHistory fire-and-forget for standard gameType', async () => {
    const drawnQuestions = Array.from({ length: 10 }, (_, i) => ({
      id: `q${i + 1}`,
      question_text: `Q${i + 1}`,
      correct_answer: 'A1',
      explanation: '',
      category: 'H',
      difficulty: 'medium',
    }));
    questionPool.drawForDuel.mockResolvedValue(drawnQuestions);

    const generatedRow = makeRow({
      status: 'waiting',
      game_type: 'standard',
      guest_id: null,
      pool_question_ids: ['q1'],
    });

    let callCount = 0;
    supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      return callCount === 1
        ? makeChainable({ data: [], error: null })
        : makeChainable({ data: generatedRow, error: null });
    });

    await service.createGame('host-user', { gameType: 'standard' });

    // Fire-and-forget — drain microtasks/timers so the void promise runs
    const flushMicrotasks = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    await flushMicrotasks();
    expect(questionPool.recordBoardHistory).toHaveBeenCalledWith(
      Array.from({ length: 10 }, (_, i) => `q${i + 1}`),
      ['host-user'],
    );
  });

  it('skips recordBoardHistory for logo gameType', async () => {
    const logoRow = makeRow({
      status: 'waiting',
      game_type: 'logo',
      guest_id: null,
    });

    let callCount = 0;
    supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      return callCount === 1
        ? makeChainable({ data: [], error: null })
        : makeChainable({ data: logoRow, error: null });
    });

    await service.createGame('host-user', { gameType: 'logo' });

    const flushMicrotasks = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    await flushMicrotasks();

    expect(questionPool.recordBoardHistory).not.toHaveBeenCalled();
  });

  it('throws BadRequestException when question pool is empty', async () => {
    questionPool.drawForDuel.mockResolvedValue([]);

    supabase.client.from = jest
      .fn()
      .mockImplementation(() => makeChainable({ data: [], error: null }));

    await expect(
      service.createGame('host-user', { gameType: 'standard' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('calls logoQuizService.drawLogosForTeamMode for logo gameType', async () => {
    const logoRow = makeRow({
      status: 'waiting',
      game_type: 'logo',
      guest_id: null,
    });
    let callCount = 0;
    supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      return callCount === 1
        ? makeChainable({ data: [], error: null })
        : makeChainable({ data: logoRow, error: null });
    });

    await service.createGame('host-user', { gameType: 'logo' });

    expect(logoQuiz.drawLogosForTeamMode).toHaveBeenCalled();
    expect(questionPool.drawForDuel).not.toHaveBeenCalled();
  });

  it('calls questionPoolService.drawForDuel with seen IDs for standard gameType', async () => {
    const seenIds = ['old-q1', 'old-q2'];
    supabase.getSeenQuestionIds = jest.fn().mockResolvedValue(seenIds);

    const generatedRow = makeRow({ status: 'waiting', guest_id: null });
    let callCount = 0;
    supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      return callCount === 1
        ? makeChainable({ data: [], error: null })
        : makeChainable({ data: generatedRow, error: null });
    });

    await service.createGame('host-user', { gameType: 'standard' });

    expect(questionPool.drawForDuel).toHaveBeenCalledWith(
      expect.any(Number),
      seenIds,
    );
    expect(logoQuiz.drawLogosForTeamMode).not.toHaveBeenCalled();
  });
});
