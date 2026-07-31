import { Test, TestingModule } from '@nestjs/testing';
import { DuelService } from './duel.service';
import { MAX_QUESTIONS } from './duel.service';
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
 * Focused tests for DuelService.timeoutQuestion / advanceTimedOutQuestion.
 * Part of the gameplay surface split — see duel.create-game.spec.ts,
 * duel.join-by-code.spec.ts, duel.mark-ready.spec.ts,
 * duel.submit-answer.spec.ts for the other methods.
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
// timeoutQuestion / advanceTimedOutQuestion
// ---------------------------------------------------------------------------

describe('timeoutQuestion / advanceTimedOutQuestion', () => {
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

  it('timeoutQuestion returns { ok: false } when status is not "active"', async () => {
    (service as any).fetchGame = jest
      .fn()
      .mockResolvedValue(makeRow({ status: 'waiting' }));

    const result = await service.timeoutQuestion('host-user', 'game-1', 0);

    expect(result).toEqual({ ok: false });
  });

  it('timeoutQuestion returns { ok: true } without advancing when questionIndex !== current_question_index', async () => {
    (service as any).fetchGame = jest
      .fn()
      .mockResolvedValue(
        makeRow({ status: 'active', current_question_index: 3 }),
      );
    const advanceSpy = jest.spyOn(service as any, 'advanceTimedOutQuestion');

    const result = await service.timeoutQuestion('host-user', 'game-1', 0);

    expect(result).toEqual({ ok: true });
    expect(advanceSpy).not.toHaveBeenCalled();
  });

  it('advanceTimedOutQuestion appends timed-out result with winner=null and advances index', async () => {
    const row = makeRow({
      status: 'active',
      current_question_index: 2,
      question_results: [],
    });
    const updateChain = makeChainable({ data: { id: 'g1' }, error: null });
    supabase.client.from = jest.fn().mockReturnValue(updateChain);
    jest
      .spyOn(service as any, 'finalizeDuelGame')
      .mockImplementation(() => undefined);

    await (service as any).advanceTimedOutQuestion(row);

    expect(updateChain.update).toHaveBeenCalled();
    const updatePayload = updateChain.update.mock.calls[0]?.[0];
    expect(updatePayload?.current_question_index).toBe(3);
    // appended result must have winner=null
    const appendedResults: any[] = updatePayload?.question_results;
    expect(appendedResults).toHaveLength(1);
    expect(appendedResults[0].winner).toBeNull();
    expect(appendedResults[0].index).toBe(2);
  });

  it('advanceTimedOutQuestion records the timed-out question via recordAnswerOutcome(questionId, false, true, null)', async () => {
    // current_question_index 2 → questions[2] is q3 (index0=q1, index1=q2).
    const row = makeRow({
      status: 'active',
      current_question_index: 2,
      question_results: [],
    });
    const updateChain = makeChainable({ data: { id: 'g1' }, error: null });
    supabase.client.from = jest.fn().mockReturnValue(updateChain);
    jest
      .spyOn(service as any, 'finalizeDuelGame')
      .mockImplementation(() => undefined);

    await (service as any).advanceTimedOutQuestion(row);

    // Duel timeouts: timed_out=true, correct=false, response_ms=null.
    expect(supabase.recordAnswerOutcome).toHaveBeenCalledWith(
      'q3',
      false,
      true,
      null,
    );
  });

  it('advanceTimedOutQuestion never writes question-side ELO (the timeout path has no flag-gated updateQuestionElo)', async () => {
    const row = makeRow({
      status: 'active',
      current_question_index: 2,
      question_results: [],
    });
    const updateChain = makeChainable({ data: { id: 'g1' }, error: null });
    supabase.client.from = jest.fn().mockReturnValue(updateChain);
    jest
      .spyOn(service as any, 'finalizeDuelGame')
      .mockImplementation(() => undefined);

    await (service as any).advanceTimedOutQuestion(row);

    // The question-elo write-back lives only on the duel submit (correct-claim)
    // path — a timed-out non-answer must never move the question's ELO.
    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
  });

  it('advanceTimedOutQuestion at MAX_QUESTIONS-1 finalizes (status=finished, calls finalizeDuelGame)', async () => {
    // nextIndex will be MAX_QUESTIONS, triggering finalization
    const row = makeRow({
      status: 'active',
      current_question_index: MAX_QUESTIONS - 1,
      question_results: [],
    });
    const finalizeSpy = jest
      .spyOn(service as any, 'finalizeDuelGame')
      .mockImplementation(() => undefined);
    const updateChain = makeChainable({ data: { id: 'g1' }, error: null });
    supabase.client.from = jest.fn().mockReturnValue(updateChain);

    await (service as any).advanceTimedOutQuestion(row);

    const updatePayload = updateChain.update.mock.calls[0]?.[0];
    expect(updatePayload?.status).toBe('finished');
    expect(finalizeSpy).toHaveBeenCalled();
  });

  it('advanceTimedOutQuestion uses CAS .eq("current_question_index") to prevent double-advance', async () => {
    const row = makeRow({ status: 'active', current_question_index: 5 });
    const updateChain = makeChainable({ data: { id: 'g1' }, error: null });
    supabase.client.from = jest.fn().mockReturnValue(updateChain);
    jest
      .spyOn(service as any, 'finalizeDuelGame')
      .mockImplementation(() => undefined);

    await (service as any).advanceTimedOutQuestion(row);

    // Verify the CAS eq('current_question_index', 5) was chained
    const eqCalls: any[] = updateChain.eq.mock.calls;
    const indexCas = eqCalls.find(
      ([field, value]: [string, any]) =>
        field === 'current_question_index' && value === 5,
    );
    expect(indexCas).toBeDefined();
  });
});
