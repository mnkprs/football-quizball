import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { DuelService } from './duel.service';
import {
  WIN_TARGET,
  MAX_QUESTIONS,
  QUESTION_TIME_MS,
  QELO_MAX_ANSWER_AGE_MS,
} from './duel.service';
import { POWER_MARK_TTL_SEC } from '../powers/powers.constants';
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
  redis: any,
  powers: any,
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
      { provide: RedisService, useValue: redis },
      { provide: PowersService, useValue: powers },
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

/**
 * Runs `fn` with the question-ELO loop flag on. No ConfigService is provided
 * in this module, so the flag resolves from process.env — guarded/restored so
 * a leak can't flip sibling specs. `fn` must settle the fire-and-forget
 * write-back before returning.
 */
async function withEloLoopOn(fn: () => Promise<void>): Promise<void> {
  const prev = process.env.ENABLE_QUESTION_ELO_LOOP;
  process.env.ENABLE_QUESTION_ELO_LOOP = 'true';
  try {
    await fn();
  } finally {
    if (prev === undefined) delete process.env.ENABLE_QUESTION_ELO_LOOP;
    else process.env.ENABLE_QUESTION_ELO_LOOP = prev;
  }
}

/**
 * Real NX semantics over an in-memory key set. The once-guard is the whole
 * mechanism under test here, so a fixed mockResolvedValue would assert nothing
 * about sequencing (wrong attempt → retry must see the key already taken).
 * The returned set can be pre-seeded to stand in for an earlier attempt.
 */
function statefulSetNX(claimed: Set<string> = new Set()) {
  const fn = jest.fn(async (key: string) => {
    if (claimed.has(key)) return false;
    claimed.add(key);
    return true;
  });
  return { fn, claimed };
}

/**
 * Answer age is derived server-side from question_started_at against
 * Date.now(), and the freshness bound is minutes wide — so the clock is pinned
 * rather than slept through. Only Date.now() is stubbed; the service's own
 * `new Date()` row stamps and the real setTimeout used to settle the
 * fire-and-forget write-backs are untouched.
 */
const PINNED_NOW = Date.parse('2026-05-24T12:00:00.000Z');
function servedAgo(ageMs: number): string {
  return new Date(PINNED_NOW - ageMs).toISOString();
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
  let redisService: any;
  let powersService: any;
  let nowSpy: jest.SpyInstance | undefined;

  /** Pins Date.now to PINNED_NOW so servedAgo() ages are exact. */
  function pinNow(): void {
    nowSpy = jest.spyOn(Date, 'now').mockReturnValue(PINNED_NOW);
  }

  afterEach(() => {
    nowSpy?.mockRestore();
    nowSpy = undefined;
  });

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

    redisService = {
      acquireLock: jest.fn().mockResolvedValue(true),
      releaseLock: jest.fn().mockResolvedValue(undefined),
      setNX: jest.fn().mockResolvedValue(true),
    };

    powersService = {
      consumeForDuel: jest.fn().mockResolvedValue(2),
      refundCharge: jest.fn().mockResolvedValue(3),
      takeAnswerPowers: jest.fn().mockResolvedValue(null),
      markAnswerPower: jest.fn().mockResolvedValue(undefined),
    };

    service = await buildModule(
      supabase,
      questionPool,
      answerValidator,
      logoQuiz,
      xpService,
      redisService,
      powersService,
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

  it('does NOT write question-side ELO on a wrong answer when ENABLE_QUESTION_ELO_LOOP is off (default)', async () => {
    const prev = process.env.ENABLE_QUESTION_ELO_LOOP;
    delete process.env.ENABLE_QUESTION_ELO_LOOP;
    try {
      (service as any).fetchGame = jest
        .fn()
        .mockResolvedValue(
          makeRow({ status: 'active', current_question_answered_by: null }),
        );
      answerValidator.validateAsync.mockResolvedValue(false);

      await service.submitAnswer('host-user', 'game-1', {
        answer: 'Wrong Team',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));

      expect(redisService.setNX).not.toHaveBeenCalled();
      expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete process.env.ENABLE_QUESTION_ELO_LOOP;
      else process.env.ENABLE_QUESTION_ELO_LOOP = prev;
    }
  });

  it('wrong answer with the loop on: writes question-side ELO with correct=false, once-guarded per (game, question, user)', async () => {
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        current_question_index: 0,
      }),
    );
    answerValidator.validateAsync.mockResolvedValue(false);

    await withEloLoopOn(async () => {
      const result = await service.submitAnswer('host-user', 'game-1', {
        answer: 'Wrong Team',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(result.correct).toBe(false);
    });

    expect(redisService.setNX).toHaveBeenCalledWith(
      'duel:qelo:game-1:0:host-user',
      1,
      86_400,
    );
    expect(supabase.updateQuestionElo).toHaveBeenCalledWith(
      'q1',
      1000,
      false,
      false,
    );
  });

  it('wrong answer retry: once-guard already taken (setNX false) → no second write-back', async () => {
    (service as any).fetchGame = jest
      .fn()
      .mockResolvedValue(
        makeRow({ status: 'active', current_question_answered_by: null }),
      );
    answerValidator.validateAsync.mockResolvedValue(false);
    redisService.setNX.mockResolvedValue(false);

    await withEloLoopOn(async () => {
      await service.submitAnswer('host-user', 'game-1', {
        answer: 'Wrong Team',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(redisService.setNX).toHaveBeenCalled();
    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
  });

  it('assisted correct claim: powers used → no question-side ELO write-back', async () => {
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        scores: { host: 0, guest: 0 },
        current_question_index: 0,
      }),
    );
    answerValidator.validateAsync.mockResolvedValue(true);
    powersService.takeAnswerPowers.mockResolvedValue(['letter_reveal']);
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: { id: 'game-1' }, error: null }));

    await withEloLoopOn(async () => {
      const result = await service.submitAnswer('host-user', 'game-1', {
        answer: 'Manchester United',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(result.correct).toBe(true);
    });

    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
    // The claim path takes the guard too — an assisted claim still spends this
    // player's evidence slot for the question.
    expect(redisService.setNX).toHaveBeenCalledWith(
      'duel:qelo:game-1:0:host-user',
      1,
      86_400,
    );
  });

  it('assisted wrong answer: no write-back, but the once-guard is still burned', async () => {
    (service as any).fetchGame = jest
      .fn()
      .mockResolvedValue(
        makeRow({ status: 'active', current_question_answered_by: null }),
      );
    answerValidator.validateAsync.mockResolvedValue(false);
    powersService.takeAnswerPowers.mockResolvedValue(['letter_reveal']);

    await withEloLoopOn(async () => {
      await service.submitAnswer('host-user', 'game-1', {
        answer: 'Wrong Team',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
    });

    // Guard claimed regardless of the power check, so an unassisted retry of
    // the SAME question can't write back an answer that was assisted.
    expect(redisService.setNX).toHaveBeenCalledWith(
      'duel:qelo:game-1:0:host-user',
      1,
      86_400,
    );
    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
  });

  it('unassisted correct claim with the loop on: writes question-side ELO with correct=true', async () => {
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        scores: { host: 0, guest: 0 },
        current_question_index: 0,
      }),
    );
    answerValidator.validateAsync.mockResolvedValue(true);
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: { id: 'game-1' }, error: null }));

    await withEloLoopOn(async () => {
      await service.submitAnswer('host-user', 'game-1', {
        answer: 'Manchester United',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(supabase.updateQuestionElo).toHaveBeenCalledWith(
      'q1',
      1000,
      true,
      false,
    );
  });

  it('wrong then correct on the same question: exactly ONE write-back, from the first attempt (correct=false)', async () => {
    // A wrong duel answer claims nothing, so the client keeps the input live —
    // this two-submission sequence is the normal flow, not a retry edge case.
    redisService.setNX = statefulSetNX().fn;
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        current_question_index: 0,
      }),
    );

    await withEloLoopOn(async () => {
      answerValidator.validateAsync.mockResolvedValue(false);
      await service.submitAnswer('host-user', 'game-1', {
        answer: 'Wrong Team',
        questionIndex: 0,
      });
      answerValidator.validateAsync.mockResolvedValue(true);
      supabase.client.from = jest
        .fn()
        .mockReturnValue(
          makeChainable({ data: { id: 'game-1' }, error: null }),
        );
      const claim = await service.submitAnswer('host-user', 'game-1', {
        answer: 'Manchester United',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(claim.correct).toBe(true);
    });

    expect(supabase.updateQuestionElo).toHaveBeenCalledTimes(1);
    expect(supabase.updateQuestionElo).toHaveBeenCalledWith(
      'q1',
      1000,
      false,
      false,
    );
  });

  it('correct on the first attempt: exactly ONE write-back with correct=true', async () => {
    redisService.setNX = statefulSetNX().fn;
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        current_question_index: 0,
      }),
    );
    answerValidator.validateAsync.mockResolvedValue(true);
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: { id: 'game-1' }, error: null }));

    await withEloLoopOn(async () => {
      await service.submitAnswer('host-user', 'game-1', {
        answer: 'Manchester United',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(supabase.updateQuestionElo).toHaveBeenCalledTimes(1);
    expect(supabase.updateQuestionElo).toHaveBeenCalledWith(
      'q1',
      1000,
      true,
      false,
    );
  });

  it('assisted wrong then unassisted correct retry: ZERO write-backs (the marker pop cannot be laundered)', async () => {
    // takeAnswerPowers is a consuming pop, so the retry legitimately sees no
    // powers — the burned guard is what stops the power-fed solve counting.
    redisService.setNX = statefulSetNX().fn;
    powersService.takeAnswerPowers
      .mockResolvedValueOnce(['letter_reveal'])
      .mockResolvedValue(null);
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        current_question_index: 0,
      }),
    );

    await withEloLoopOn(async () => {
      answerValidator.validateAsync.mockResolvedValue(false);
      await service.submitAnswer('host-user', 'game-1', {
        answer: 'Junk',
        questionIndex: 0,
      });
      answerValidator.validateAsync.mockResolvedValue(true);
      supabase.client.from = jest
        .fn()
        .mockReturnValue(
          makeChainable({ data: { id: 'game-1' }, error: null }),
        );
      await service.submitAnswer('host-user', 'game-1', {
        answer: 'Manchester United',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
  });

  it('lostRace on a first attempt: writes question-side ELO with correct=true', async () => {
    // The losing racer did solve it — dropping this while their wrong answers
    // always count would bias the learned ELO upward.
    redisService.setNX = statefulSetNX().fn;
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        current_question_index: 0,
      }),
    );
    answerValidator.validateAsync.mockResolvedValue(true);
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: null, error: null }));

    await withEloLoopOn(async () => {
      const result = await service.submitAnswer('host-user', 'game-1', {
        answer: 'Manchester United',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(result.lostRace).toBe(true);
    });

    expect(supabase.updateQuestionElo).toHaveBeenCalledTimes(1);
    expect(supabase.updateQuestionElo).toHaveBeenCalledWith(
      'q1',
      1000,
      true,
      false,
    );
  });

  it('lostRace after that player already answered wrong: no second write-back', async () => {
    // Guard pre-seeded to stand in for the earlier wrong attempt's slot.
    redisService.setNX = statefulSetNX(
      new Set(['duel:qelo:game-1:0:host-user']),
    ).fn;
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        current_question_index: 0,
      }),
    );
    answerValidator.validateAsync.mockResolvedValue(true);
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: null, error: null }));

    await withEloLoopOn(async () => {
      await service.submitAnswer('host-user', 'game-1', {
        answer: 'Manchester United',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(redisService.setNX).toHaveBeenCalled();
    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
  });

  it('two spellings of the same game uuid: exactly ONE write-back (guard keys on row.id, not the raw param)', async () => {
    // uuid_in is case-insensitive and the route takes the id as a bare string,
    // so both spellings resolve to the SAME duel_games row. A param-keyed
    // guard would hand the second submission a fresh evidence slot.
    const GAME_UUID = '3f2a1c6e-8b47-4d59-9c21-0a6f5e7d8b90';
    const guard = statefulSetNX();
    redisService.setNX = guard.fn;
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        id: GAME_UUID,
        status: 'active',
        current_question_answered_by: null,
        current_question_index: 0,
      }),
    );
    answerValidator.validateAsync.mockResolvedValue(false);

    await withEloLoopOn(async () => {
      await service.submitAnswer('host-user', GAME_UUID, {
        answer: 'Wrong Team',
        questionIndex: 0,
      });
      await service.submitAnswer('host-user', GAME_UUID.toUpperCase(), {
        answer: 'Wrong Again',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
    });

    expect([...guard.claimed]).toEqual([`duel:qelo:${GAME_UUID}:0:host-user`]);
    expect(supabase.updateQuestionElo).toHaveBeenCalledTimes(1);
  });

  it('Redis failure claiming the guard: zero write-backs, answer still returns normally', async () => {
    // Fail closed — a lost sample beats a double count, and the answer path
    // must survive a Redis outage without leaking an unhandled rejection.
    redisService.setNX = jest.fn().mockRejectedValue(new Error('redis down'));
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        scores: { host: 0, guest: 0 },
        current_question_index: 0,
      }),
    );
    answerValidator.validateAsync.mockResolvedValue(true);
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: { id: 'game-1' }, error: null }));

    const rejections: unknown[] = [];
    const onUnhandled = (err: unknown) => rejections.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      await withEloLoopOn(async () => {
        const result = await service.submitAnswer('host-user', 'game-1', {
          answer: 'Manchester United',
          questionIndex: 0,
        });
        await new Promise((r) => setTimeout(r, 10));
        expect(result.correct).toBe(true);
        expect(result.scores?.host).toBe(1);
      });
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }

    expect(rejections).toEqual([]);
    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
  });

  it('answer just inside the freshness bound: still writes question-side ELO', async () => {
    // Positive control for the gate. Server-side elapsed legitimately overruns
    // QUESTION_TIME_MS (mobile latency + the awaited LLM validator), so the
    // bound is checked from the inside edge, not with a trivially fresh stamp.
    pinNow();
    const guard = statefulSetNX();
    redisService.setNX = guard.fn;
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        current_question_index: 0,
        question_started_at: servedAgo(QELO_MAX_ANSWER_AGE_MS - 1_000),
      }),
    );
    answerValidator.validateAsync.mockResolvedValue(true);
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: { id: 'game-1' }, error: null }));

    await withEloLoopOn(async () => {
      const result = await service.submitAnswer('host-user', 'game-1', {
        answer: 'Manchester United',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(result.correct).toBe(true);
    });

    expect([...guard.claimed]).toEqual(['duel:qelo:game-1:0:host-user']);
    expect(supabase.updateQuestionElo).toHaveBeenCalledWith(
      'q1',
      1000,
      true,
      false,
    );
  });

  it('answer past the freshness bound: no write-back, no guard claim, gameplay unchanged', async () => {
    // Nothing sweeps status='active' duels, so a row can sit on the same index
    // indefinitely. An answer produced that far outside the question's timed
    // conditions is not difficulty evidence — and must not spend the evidence
    // slot a fresh attempt at the same question would use.
    pinNow();
    const guard = statefulSetNX();
    redisService.setNX = guard.fn;
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        current_question_index: 0,
        scores: { host: 0, guest: 0 },
        question_started_at: servedAgo(QELO_MAX_ANSWER_AGE_MS + 1_000),
      }),
    );
    answerValidator.validateAsync.mockResolvedValue(true);
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: { id: 'game-1' }, error: null }));

    await withEloLoopOn(async () => {
      const result = await service.submitAnswer('host-user', 'game-1', {
        answer: 'Manchester United',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
      // Player-facing behaviour is untouched — the gate governs evidence only.
      expect(result.correct).toBe(true);
      expect(result.scores?.host).toBe(1);
      expect(result.xp).toBeDefined();
    });

    expect(redisService.setNX).not.toHaveBeenCalled();
    expect([...guard.claimed]).toEqual([]);
    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
  });

  it('power-assisted solve submitted after the power marker expired: ZERO write-backs', async () => {
    // Regression: letter_reveal on a logo duel, the client's /timeout call
    // suppressed, then the revealed answer submitted past POWER_MARK_TTL_SEC.
    // takeAnswerPowers has nothing left to pop (marker gone), so the power
    // check alone would book this power-fed solve as unassisted evidence. The
    // freshness gate closes it: by the time the marker can expire, the answer
    // is already far too old to count.
    pinNow();
    const guard = statefulSetNX();
    redisService.setNX = guard.fn;
    powersService.takeAnswerPowers.mockResolvedValue(null);
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        current_question_index: 0,
        game_type: 'logo',
        question_started_at: servedAgo(POWER_MARK_TTL_SEC * 1000 + 60_000),
      }),
    );
    logoQuiz.fuzzyMatch.mockReturnValue(true);
    supabase.client.from = jest
      .fn()
      .mockReturnValue(makeChainable({ data: { id: 'game-1' }, error: null }));

    await withEloLoopOn(async () => {
      const result = await service.submitAnswer('host-user', 'game-1', {
        answer: 'Manchester United',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(result.correct).toBe(true);
    });

    expect(powersService.takeAnswerPowers).toHaveBeenCalled();
    expect([...guard.claimed]).toEqual([]);
    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
  });

  it('question_started_at null: age unknown → no write-back, no guard claim', async () => {
    // The stamp is nulled when a game finishes, so an unknown age is a real row
    // shape, not a hypothetical. Fails closed rather than assuming freshness.
    pinNow();
    const guard = statefulSetNX();
    redisService.setNX = guard.fn;
    (service as any).fetchGame = jest.fn().mockResolvedValue(
      makeRow({
        status: 'active',
        current_question_answered_by: null,
        current_question_index: 0,
        question_started_at: null,
      }),
    );
    answerValidator.validateAsync.mockResolvedValue(false);

    await withEloLoopOn(async () => {
      await service.submitAnswer('host-user', 'game-1', {
        answer: 'Wrong Team',
        questionIndex: 0,
      });
      await new Promise((r) => setTimeout(r, 10));
    });

    expect([...guard.claimed]).toEqual([]);
    expect(supabase.updateQuestionElo).not.toHaveBeenCalled();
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

describe('QELO_MAX_ANSWER_AGE_MS', () => {
  it('stays strictly under the power-marker TTL, with headroom over the question timer', () => {
    // Load-bearing: while the freshness window is inside POWER_MARK_TTL_SEC,
    // takeAnswerPowers is guaranteed to still see the marker for any answer
    // young enough to be evidence. Widening the window past the marker TTL
    // would silently re-open unassisted write-back of power-fed answers.
    expect(QELO_MAX_ANSWER_AGE_MS).toBeLessThan(POWER_MARK_TTL_SEC * 1000);
    // And generous enough that no honest answer is discarded — the question
    // timer is 30s and server-side elapsed legitimately overruns it.
    expect(QELO_MAX_ANSWER_AGE_MS).toBeGreaterThan(QUESTION_TIME_MS * 2);
  });
});
