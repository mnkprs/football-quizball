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
 * Focused tests for DuelService.markReady.
 * Part of the gameplay surface split — see duel.create-game.spec.ts,
 * duel.join-by-code.spec.ts, duel.submit-answer.spec.ts,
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
// markReady
// ---------------------------------------------------------------------------

describe('markReady', () => {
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

  it('throws BadRequestException when status is not "waiting" or "active"', async () => {
    const row = makeRow({ status: 'finished' });
    (service as any).fetchGame = jest.fn().mockResolvedValue(row);

    await expect(service.markReady('host-user', 'game-1')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('throws BadRequestException when row.guest_id is null (no opponent yet)', async () => {
    const row = makeRow({ status: 'waiting', guest_id: null });
    (service as any).fetchGame = jest.fn().mockResolvedValue(row);

    await expect(service.markReady('host-user', 'game-1')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('first ready: patches only own ready flag, no status change, no trial consumption', async () => {
    // Only host is readying up; guest not ready yet
    const row = makeRow({
      status: 'waiting',
      host_ready: false,
      guest_ready: false,
    });
    (service as any).fetchGame = jest.fn().mockResolvedValue(row);

    const readyOnlyChain = makeChainable({
      data: { ...row, host_ready: true },
      error: null,
    });
    supabase.client.from = jest.fn().mockReturnValue(readyOnlyChain);

    const trialSpy = jest
      .spyOn(service as any, 'consumeTrialFor')
      .mockResolvedValue(undefined);

    await service.markReady('host-user', 'game-1');

    // Should NOT have tried the CAS activation path (maybeSingle not called)
    expect(readyOnlyChain.maybeSingle).not.toHaveBeenCalled();
    // Status stays 'waiting' — the update payload should not include status
    const updatePayload = readyOnlyChain.update.mock.calls[0]?.[0];
    expect(updatePayload?.status).toBeUndefined();
    // No trial consumed
    expect(trialSpy).not.toHaveBeenCalled();
  });

  it('second ready: uses activation CAS, sets status=active, consumes trial for both players', async () => {
    // Both sides ready — host was already ready, guest is now readying
    const row = makeRow({
      status: 'waiting',
      host_ready: true,
      guest_ready: false,
    });
    (service as any).fetchGame = jest.fn().mockResolvedValue(row);

    const activatedRow = makeRow({
      status: 'active',
      host_ready: true,
      guest_ready: true,
    });
    const activationChain = makeChainable({
      data: activatedRow,
      error: null,
    });
    supabase.client.from = jest.fn().mockReturnValue(activationChain);

    const trialSpy = jest
      .spyOn(service as any, 'consumeTrialFor')
      .mockResolvedValue(undefined);

    await service.markReady('guest-user', 'game-1');

    // Activation path ends in .maybeSingle()
    expect(activationChain.maybeSingle).toHaveBeenCalled();
    // Update payload must include status='active' and question_started_at
    const updatePayload = activationChain.update.mock.calls[0]?.[0];
    expect(updatePayload?.status).toBe('active');
    expect(updatePayload?.question_started_at).toBeTruthy();
    // CAS gate: .eq('status', 'waiting') must have been chained
    const eqCalls = activationChain.eq.mock.calls;
    expect(eqCalls).toContainEqual(['status', 'waiting']);
    // Trial consumed for both players
    expect(trialSpy).toHaveBeenCalledTimes(2);
    expect(trialSpy).toHaveBeenCalledWith('host-user', 'markReady');
    expect(trialSpy).toHaveBeenCalledWith('guest-user', 'markReady');
  });

  it('activation CAS race loser falls back to ready-only patch, does NOT call consumeTrialFor', async () => {
    // Both sides ready — same scenario, but CAS returns null (another caller won)
    const row = makeRow({
      status: 'waiting',
      host_ready: true,
      guest_ready: false,
    });
    (service as any).fetchGame = jest.fn().mockResolvedValue(row);

    const trialSpy = jest
      .spyOn(service as any, 'consumeTrialFor')
      .mockResolvedValue(undefined);

    let callCount = 0;
    supabase.client.from = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        // Activation CAS returns null — lost the race
        return makeChainable({ data: null, error: null });
      }
      // Fallback ready-only update
      const fallbackRow = makeRow({
        status: 'active',
        host_ready: true,
        guest_ready: true,
      });
      return makeChainable({ data: fallbackRow, error: null });
    });

    await service.markReady('guest-user', 'game-1');

    // No trial consumption on CAS loss
    expect(trialSpy).not.toHaveBeenCalled();
  });
});
