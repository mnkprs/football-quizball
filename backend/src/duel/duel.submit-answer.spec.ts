import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { DuelService } from './duel.service';
import { WIN_TARGET, MAX_QUESTIONS } from './duel.service';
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
 * Focused tests for DuelService.submitAnswer.
 * Part of the gameplay surface split — see duel.create-game.spec.ts,
 * duel.join-by-code.spec.ts, duel.mark-ready.spec.ts,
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

const FAKE_XP = { xp_gained: 10, total_xp: 100, level: 1, leveled_up: false };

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
          acquireLock: jest.fn().mockResolvedValue(true),
          releaseLock: jest.fn().mockResolvedValue(undefined),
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
// submitAnswer
// ---------------------------------------------------------------------------

describe('submitAnswer', () => {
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
      getProfile: jest.fn().mockResolvedValue({
        id: 'host-user',
        username: 'hostUser',
        elo: 1000,
      }),
      getSeenQuestionIds: jest.fn().mockResolvedValue([]),
      recordAnswerOutcome: jest.fn().mockResolvedValue(undefined),
      updateQuestionElo: jest.fn().mockResolvedValue(undefined),
      incrementQuestionStats: jest.fn().mockResolvedValue(undefined),
      consumeDuelTrial: jest.fn().mockResolvedValue(0),
      updateElo: jest.fn().mockResolvedValue(undefined),
      insertEloHistory: jest.fn().mockResolvedValue(undefined),
      recordDuelNoShow: jest.fn().mockResolvedValue(null),
    };

    questionPool = {
      drawForDuel: jest.fn().mockResolvedValue([
        {
          id: 'q1',
          question_text: 'Q1',
          correct_answer: 'A1',
          explanation: '',
          category: 'H',
          difficulty: 'medium',
        },
      ]),
      recordBoardHistory: jest.fn().mockResolvedValue(undefined),
      returnUnansweredToPool: jest.fn().mockResolvedValue(undefined),
    };

    answerValidator = {
      validateAsync: jest.fn().mockResolvedValue(true),
    };

    logoQuiz = {
      getFreePoolCutoff: jest.fn().mockResolvedValue(null),
      drawLogosForTeamMode: jest.fn().mockResolvedValue([
        {
          id: 'logo1',
          correct_answer: 'Barcelona',
          explanation: '',
          difficulty: 'medium',
          image_url: 'x',
          original_image_url: 'y',
        },
      ]),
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

  it('throws BadRequestException when status is not "active"', async () => {
    (service as any).fetchGame = jest
      .fn()
      .mockResolvedValue(makeRow({ status: 'waiting' }));

    await expect(
      service.submitAnswer('host-user', 'game-1', {
        answer: 'X',
        questionIndex: 0,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws ConflictException when current_question_answered_by is already set', async () => {
    (service as any).fetchGame = jest
      .fn()
      .mockResolvedValue(
        makeRow({ status: 'active', current_question_answered_by: 'host' }),
      );

    await expect(
      service.submitAnswer('guest-user', 'game-1', {
        answer: 'X',
        questionIndex: 0,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('throws BadRequestException when dto.questionIndex !== current_question_index (stale submission)', async () => {
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        current_question_index: 3,
      }),
    );

    await expect(
      service.submitAnswer('host-user', 'game-1', {
        answer: 'X',
        questionIndex: 0,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('wrong answer: returns { correct: false } with xp, does not update scores', async () => {
    (service as any).fetchGame = jest
      .fn()
      .mockResolvedValue(
        makeRow({ status: 'active', current_question_answered_by: null }),
      );
    answerValidator.validateAsync.mockResolvedValue(false);

    const result = await service.submitAnswer('host-user', 'game-1', {
      answer: 'Wrong Team',
      questionIndex: 0,
    });

    expect(result.correct).toBe(false);
    expect(result.xp).toBeDefined();
    expect(result.scores).toBeUndefined();
    // No CAS update attempted
    expect(supabase.client.update).not.toHaveBeenCalled();
  });

  it('correct + CAS claim: increments score, advances index, returns { correct: true, winner, scores, gameFinished: false }', async () => {
    const row = makeRow({
      status: 'active',
      current_question_answered_by: null,
      scores: { host: 2, guest: 1 },
      current_question_index: 0,
    });
    (service as any).fetchGame = jest.fn().mockResolvedValue(row);
    answerValidator.validateAsync.mockResolvedValue(true);

    const claimedRow = makeChainable({ data: { id: 'game-1' }, error: null });
    supabase.client.from = jest.fn().mockReturnValue(claimedRow);

    const result = await service.submitAnswer('host-user', 'game-1', {
      answer: 'Manchester United',
      questionIndex: 0,
    });

    expect(result.correct).toBe(true);
    expect(result.winner).toBe('host');
    expect(result.scores?.host).toBe(3);
    expect(result.scores?.guest).toBe(1);
    expect(result.gameFinished).toBe(false);
    expect(result.lostRace).toBeUndefined();
    // CAS guards on the claim update
    const eqCalls = claimedRow.eq.mock.calls;
    const isCalls = claimedRow.is.mock.calls;
    expect(eqCalls).toContainEqual(['status', 'active']);
    expect(eqCalls).toContainEqual([
      'current_question_index',
      row.current_question_index,
    ]);
    expect(isCalls).toContainEqual(['current_question_answered_by', null]);
  });

  it('correct + CAS race lost: returns { correct: true, lostRace: true } and awards xp', async () => {
    const row = makeRow({
      status: 'active',
      current_question_answered_by: null,
      scores: { host: 0, guest: 0 },
    });
    (service as any).fetchGame = jest.fn().mockResolvedValue(row);
    answerValidator.validateAsync.mockResolvedValue(true);

    // Claim returns null — race lost
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: null, error: null }));

    const result = await service.submitAnswer('host-user', 'game-1', {
      answer: 'Manchester United',
      questionIndex: 0,
    });

    expect(result.correct).toBe(true);
    expect(result.lostRace).toBe(true);
    expect(result.xp).toBeDefined();
    expect(result.scores).toBeUndefined();
    expect(xpService.awardForAnswer).toHaveBeenCalledWith(
      'host-user',
      true,
      'duel',
    );
  });

  it('reaching WIN_TARGET sets status=finished in update and calls finalizeDuelGame', async () => {
    // host at WIN_TARGET - 1, one correct answer pushes them to WIN_TARGET
    const row = makeRow({
      status: 'active',
      current_question_answered_by: null,
      scores: { host: WIN_TARGET - 1, guest: 2 },
      current_question_index: 0,
    });
    (service as any).fetchGame = jest.fn().mockResolvedValue(row);
    answerValidator.validateAsync.mockResolvedValue(true);

    const finalizeSpy = jest
      .spyOn(service as any, 'finalizeDuelGame')
      .mockImplementation(() => undefined);
    const claimChain = makeChainable({ data: { id: 'game-1' }, error: null });
    supabase.client.from = jest.fn().mockReturnValue(claimChain);

    const result = await service.submitAnswer('host-user', 'game-1', {
      answer: 'Manchester United',
      questionIndex: 0,
    });

    expect(result.gameFinished).toBe(true);
    const updatePayload = claimChain.update.mock.calls[0]?.[0];
    expect(updatePayload?.status).toBe('finished');
    expect(finalizeSpy).toHaveBeenCalled();
  });

  it('reaching MAX_QUESTIONS without WIN_TARGET sets status=finished and calls finalizeDuelGame', async () => {
    // Neither player has WIN_TARGET, but we're at the last question (index MAX_QUESTIONS-1 → nextIndex=MAX_QUESTIONS)
    const row = makeRow({
      status: 'active',
      current_question_answered_by: null,
      scores: { host: 3, guest: 4 },
      current_question_index: MAX_QUESTIONS - 1,
    });
    (service as any).fetchGame = jest.fn().mockResolvedValue(row);
    answerValidator.validateAsync.mockResolvedValue(true);

    const finalizeSpy = jest
      .spyOn(service as any, 'finalizeDuelGame')
      .mockImplementation(() => undefined);
    const claimChain = makeChainable({ data: { id: 'game-1' }, error: null });
    supabase.client.from = jest.fn().mockReturnValue(claimChain);

    const result = await service.submitAnswer('host-user', 'game-1', {
      answer: 'Manchester United',
      questionIndex: MAX_QUESTIONS - 1,
    });

    expect(result.gameFinished).toBe(true);
    const updatePayload = claimChain.update.mock.calls[0]?.[0];
    expect(updatePayload?.status).toBe('finished');
    expect(finalizeSpy).toHaveBeenCalled();
  });

  it('standard gameType uses answerValidator.validateAsync, not fuzzyMatch', async () => {
    const standardRow = makeRow({
      status: 'active',
      current_question_answered_by: null,
      game_type: 'standard',
    });
    (service as any).fetchGame = jest.fn().mockResolvedValue(standardRow);
    answerValidator.validateAsync.mockResolvedValue(false);
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: null, error: null }));

    await service.submitAnswer('host-user', 'game-1', {
      answer: 'X',
      questionIndex: 0,
    });

    expect(answerValidator.validateAsync).toHaveBeenCalled();
    expect(logoQuiz.fuzzyMatch).not.toHaveBeenCalled();
  });

  it('does NOT write question-side ELO on a correct claim when ENABLE_QUESTION_ELO_LOOP is off (default)', async () => {
    // No ConfigService is provided in this module, so the flag resolves from
    // process.env — explicitly forced off here. With the flag off, the
    // submitAnswer IIFE never reaches updateQuestionElo even on the winning
    // CAS-claim path. Guards/restores env so a leak can't flip sibling specs.
    const prev = process.env.ENABLE_QUESTION_ELO_LOOP;
    delete process.env.ENABLE_QUESTION_ELO_LOOP;
    try {
      const row = makeRow({
        status: 'active',
        current_question_answered_by: null,
        scores: { host: 0, guest: 0 },
        current_question_index: 0,
      });
      (service as any).fetchGame = jest.fn().mockResolvedValue(row);
      answerValidator.validateAsync.mockResolvedValue(true);
      supabase.client.from = jest
        .fn()
        .mockReturnValue(
          makeChainable({ data: { id: 'game-1' }, error: null }),
        );

      const result = await service.submitAnswer('host-user', 'game-1', {
        answer: 'Manchester United',
        questionIndex: 0,
      });
      // Let any (non-existent) fire-and-forget microtask settle before asserting.
      await new Promise((r) => setTimeout(r, 10));

      expect(result.correct).toBe(true);
      expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete process.env.ENABLE_QUESTION_ELO_LOOP;
      else process.env.ENABLE_QUESTION_ELO_LOOP = prev;
    }
  });

  it('logo gameType uses logoQuizService.fuzzyMatch, not answerValidator.validateAsync', async () => {
    const logoRow = makeRow({
      status: 'active',
      current_question_answered_by: null,
      game_type: 'logo',
    });
    (service as any).fetchGame = jest.fn().mockResolvedValue(logoRow);
    logoQuiz.fuzzyMatch.mockReturnValue(false);
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: null, error: null }));

    await service.submitAnswer('host-user', 'game-1', {
      answer: 'X',
      questionIndex: 0,
    });

    expect(logoQuiz.fuzzyMatch).toHaveBeenCalled();
    expect(answerValidator.validateAsync).not.toHaveBeenCalled();
  });
});
