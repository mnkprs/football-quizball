import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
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
 * Focused tests for DuelService.joinByCode.
 * Part of the gameplay surface split — see duel.create-game.spec.ts,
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
// joinByCode
// ---------------------------------------------------------------------------

describe('joinByCode', () => {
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
      drawForDuel: jest
        .fn()
        .mockResolvedValue([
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
      drawLogosForTeamMode: jest
        .fn()
        .mockResolvedValue([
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

  it('throws NotFoundException when invite code does not match any row', async () => {
    supabase.client.from = jest
      .fn()
      .mockReturnValue(
        makeChainable({ data: null, error: { message: 'not found' } }),
      );

    await expect(
      service.joinByCode('guest-user', { inviteCode: 'XXXXXX' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('throws ConflictException when row status is not "waiting"', async () => {
    const row = makeRow({ status: 'active', invite_code: 'ABC123' });
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: row, error: null }));

    await expect(
      service.joinByCode('guest-user', { inviteCode: 'ABC123' }),
    ).rejects.toThrow(ConflictException);
  });

  it('throws BadRequestException when guestId equals host_id (self-join)', async () => {
    const row = makeRow({
      status: 'waiting',
      host_id: 'same-user',
      guest_id: null,
    });
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: row, error: null }));

    await expect(
      service.joinByCode('same-user', { inviteCode: 'ABC123' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws ConflictException when guest_id is already set to a different user', async () => {
    const row = makeRow({
      status: 'waiting',
      host_id: 'host-user',
      guest_id: 'other-user',
    });
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: row, error: null }));

    await expect(
      service.joinByCode('new-user', { inviteCode: 'ABC123' }),
    ).rejects.toThrow(ConflictException);
  });

  it('throws BadRequestException when dto.gameType mismatches row.game_type', async () => {
    const row = makeRow({
      status: 'waiting',
      game_type: 'standard',
      guest_id: null,
    });
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: row, error: null }));

    await expect(
      service.joinByCode('guest-user', {
        inviteCode: 'ABC123',
        gameType: 'logo',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws ConflictException when the update CAS returns null (concurrent join won the race)', async () => {
    const row = makeRow({ status: 'waiting', guest_id: null });

    let callCount = 0;
    supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        // SELECT by invite code
        return makeChainable({ data: row, error: null });
      }
      // UPDATE CAS lost the race
      return makeChainable({ data: null, error: { message: 'not found' } });
    });

    await expect(
      service.joinByCode('guest-user', { inviteCode: 'ABC123' }),
    ).rejects.toThrow(ConflictException);
  });

  it('happy path: updates guest_id, records board history for standard, returns view with guestUsername', async () => {
    const row = makeRow({
      status: 'waiting',
      guest_id: null,
      game_type: 'standard',
    });
    const updatedRow = makeRow({ ...row, guest_id: 'guest-user' });

    let callCount = 0;
    let updateChain: any;
    supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) return makeChainable({ data: row, error: null });
      updateChain = makeChainable({ data: updatedRow, error: null });
      return updateChain;
    });

    (service as any).getUsername = jest
      .fn()
      .mockResolvedValueOnce('hostUser')
      .mockResolvedValueOnce('guestUser');

    const view = await service.joinByCode('guest-user', {
      inviteCode: 'ABC123',
    });

    // Flush fire-and-forget recordBoardHistory
    const flushMicrotasks = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    await flushMicrotasks();

    expect(view.guestUsername).toBe('guestUser');
    expect(questionPool.recordBoardHistory).toHaveBeenCalledWith(
      updatedRow.pool_question_ids,
      ['guest-user'],
    );
    // CAS guards: .eq('status', 'waiting') and .is('guest_id', null) must be chained on the update
    const eqCalls = updateChain.eq.mock.calls;
    const isCalls = updateChain.is.mock.calls;
    expect(eqCalls).toContainEqual(['status', 'waiting']);
    expect(isCalls).toContainEqual(['guest_id', null]);
  });
});
