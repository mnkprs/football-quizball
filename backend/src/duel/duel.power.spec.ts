import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { DuelService, WIN_TARGET } from './duel.service';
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
import { makeChainable } from '../../test/helpers/supabase-chain.mock';
import type { DuelGameRow } from './duel.types';

/**
 * Focused tests for DuelService.usePower (Monetization v3 Phase 2).
 * Part of the gameplay surface split — see duel.submit-answer.spec.ts,
 * duel.timeout-question.spec.ts, duel.create-game.spec.ts for the others.
 *
 * What this pins:
 *   • the powers.duel flag is enforced SERVER-side (client gating is decoration)
 *   • the catalog is the mode chokepoint: no 50/50 in duels, letter_reveal in
 *     logo duels only
 *   • per-duel caps count ATTEMPTS, so a skip that loses the CAS still burns one
 *   • a lost skip race refunds the charge and leaves the opponent's point alone
 *   • a landed skip advances without consuming a deck slot or a score
 *   • 2x arms opponent-visibly and is consumed in the same atomic write as the
 *     claim it doubles
 */

function makeRow(overrides: Partial<DuelGameRow> = {}): DuelGameRow {
  return {
    id: 'g1',
    invite_code: null,
    host_id: 'host-1',
    guest_id: 'guest-1',
    status: 'active',
    questions: Array.from({ length: 30 }, (_, i) => ({
      id: `q${i}`,
      question_text: `Q${i}?`,
      correct_answer: 'Arsenal',
      explanation: '',
      category: 'HISTORY',
      difficulty: 'MEDIUM',
      points: 10,
    })) as any,
    current_question_index: 0,
    current_question_answered_by: null,
    host_ready: true,
    guest_ready: true,
    scores: { host: 0, guest: 0 },
    question_results: [],
    pool_question_ids: [],
    question_started_at: new Date().toISOString(),
    game_type: 'standard',
    power_state: {},
    reserved_at: null,
    host_accepted_at: null,
    guest_accepted_at: null,
    abandoned_by: null,
    host_elo_before: null,
    host_elo_after: null,
    guest_elo_before: null,
    guest_elo_after: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  } as DuelGameRow;
}

async function buildService(opts: {
  row?: DuelGameRow;
  flagOn?: boolean;
  updateResult?: { data: unknown; error: unknown };
  claim?: { claimed: boolean; error?: string; power_state?: unknown };
} = {}) {
  const chain = makeChainable(
    opts.updateResult ?? { data: { id: 'g1' }, error: null },
  );
  // claim_duel_power_attempt does the cap check + increment atomically in SQL.
  const rpc = jest.fn().mockImplementation((fn: string) =>
    fn === 'claim_duel_power_attempt'
      ? Promise.resolve({
          data: opts.claim ?? { claimed: true, power_state: {} },
          error: null,
        })
      : Promise.resolve({ data: null, error: null }),
  );
  (chain as any).rpc = rpc;
  const supabase = { client: chain };
  const powers = {
    consumeForDuel: jest.fn().mockResolvedValue(2),
    refundCharge: jest.fn().mockResolvedValue(3),
    takeAnswerPowers: jest.fn().mockResolvedValue(null),
            markAnswerPower: jest.fn().mockResolvedValue(undefined),
  };
  const featureFlags = {
    powersEnabled: jest.fn().mockResolvedValue(opts.flagOn ?? true),
  };

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      DuelService,
      { provide: SupabaseService, useValue: supabase },
      { provide: QuestionPoolService, useValue: {} },
      { provide: AnswerValidator, useValue: {} },
      { provide: LogoQuizService, useValue: {} },
      { provide: AchievementsService, useValue: {} },
      { provide: NotificationsService, useValue: {} },
      { provide: XpService, useValue: {} },
      { provide: RedisService, useValue: {} },
      { provide: PowersService, useValue: powers },
      { provide: FeatureFlagsService, useValue: featureFlags },
      {
        provide: AnomalyFlagService,
        useValue: { checkSustainedAccuracy: jest.fn() },
      },
    ],
  }).compile();

  const service = module.get<DuelService>(DuelService);
  (service as any).fetchGame = jest
    .fn()
    .mockResolvedValue(opts.row ?? makeRow());
  return { service, powers, featureFlags, chain, rpc };
}


/** Full-service build for the submitAnswer path (2x scoring lives there). */
async function buildForSubmit(row: DuelGameRow) {
  const chain = makeChainable({ data: { id: 'g1' }, error: null });
  (chain as any).rpc = jest.fn().mockResolvedValue({ data: null, error: null });
  const supabase = {
    client: chain,
    recordAnswerOutcome: jest.fn().mockResolvedValue(undefined),
    incrementQuestionStats: jest.fn().mockResolvedValue(undefined),
    incrementTotalQuestions: jest.fn().mockResolvedValue(0),
    updateDailyStreak: jest.fn().mockResolvedValue({ current_daily_streak: 1 }),
  };
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      DuelService,
      { provide: SupabaseService, useValue: supabase },
      { provide: QuestionPoolService, useValue: {} },
      {
        provide: AnswerValidator,
        useValue: { validateAsync: jest.fn().mockResolvedValue(true) },
      },
      { provide: LogoQuizService, useValue: {} },
      { provide: AchievementsService, useValue: {} },
      { provide: NotificationsService, useValue: {} },
      {
        provide: XpService,
        useValue: {
          awardForAnswer: jest.fn().mockResolvedValue({
            xp_gained: 10, total_xp: 100, level: 1, leveled_up: false,
          }),
        },
      },
      { provide: RedisService, useValue: {} },
      {
        provide: PowersService,
        useValue: {
          consumeForDuel: jest.fn(),
          refundCharge: jest.fn(),
          takeAnswerPowers: jest.fn().mockResolvedValue(null),
          markAnswerPower: jest.fn().mockResolvedValue(undefined),
            markAnswerPower: jest.fn().mockResolvedValue(undefined),
        },
      },
      {
        provide: FeatureFlagsService,
        useValue: { powersEnabled: jest.fn().mockResolvedValue(true) },
      },
      {
        provide: AnomalyFlagService,
        useValue: { checkSustainedAccuracy: jest.fn().mockResolvedValue(undefined) },
      },
    ],
  }).compile();
  const service = module.get<DuelService>(DuelService);
  (service as any).fetchGame = jest.fn().mockResolvedValue(row);
  (service as any).finalizeDuelGame = jest.fn();
  (service as any).getUsername = jest.fn().mockResolvedValue('user');
  (service as any).toPublicView = jest.fn().mockReturnValue({});
  return { service, chain };
}

describe('DuelService.usePower — gating', () => {
  it('refuses every power while powers.duel is off (server-side, not just UI)', async () => {
    const { service, powers } = await buildService({ flagOn: false });

    await expect(
      service.usePower('host-1', 'g1', 'skip', 0),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(powers.consumeForDuel).not.toHaveBeenCalled();
  });

  it('rejects powers that do not belong in duels (50/50 — answers are typed)', async () => {
    const { service, powers } = await buildService();

    await expect(
      service.usePower('host-1', 'g1', 'fifty_fifty', 0),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(powers.consumeForDuel).not.toHaveBeenCalled();
  });

  it('rejects letter_reveal in a STANDARD duel and allows it in a logo duel', async () => {
    const std = await buildService();
    await expect(
      std.service.usePower('host-1', 'g1', 'letter_reveal', 0),
    ).rejects.toBeInstanceOf(BadRequestException);

    const logo = await buildService({ row: makeRow({ game_type: 'logo' }) });
    const res = await logo.service.usePower('host-1', 'g1', 'letter_reveal', 0);
    expect(res.applied).toBe(true);
    expect(res.revealed?.[0]).toEqual({ index: 0, char: 'A' });
  });

  it('rejects a stale tap aimed at a question that already advanced', async () => {
    const { service } = await buildService({
      row: makeRow({ current_question_index: 3 }),
    });

    await expect(
      service.usePower('host-1', 'g1', 'skip', 0),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('enforces the per-duel cap in SQL, and a capped attempt costs no charge', async () => {
    // The cap check lives inside claim_duel_power_attempt's WHERE so it is
    // evaluated under the same row lock as the increment — a TS-side check
    // would let two concurrent requests both pass.
    const { service, powers, rpc } = await buildService({
      claim: { claimed: false, error: 'power_cap_reached' },
    });

    await expect(
      service.usePower('host-1', 'g1', 'skip', 0),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(rpc).toHaveBeenCalledWith(
      'claim_duel_power_attempt',
      expect.objectContaining({ p_field: 'skips', p_cap: 1 }),
    );
    // The attempt is claimed BEFORE the spend, so a cap rejection is free.
    expect(powers.consumeForDuel).not.toHaveBeenCalled();
  });
});

describe('DuelService.usePower — skip', () => {
  it('advances the question for both players without touching either score', async () => {
    const { service, chain } = await buildService();

    const res = await service.usePower('host-1', 'g1', 'skip', 0);

    expect(res).toMatchObject({ power: 'skip', applied: true, skippedIndex: 0 });
    const payload = chain.update.mock.calls[0][0];
    // No score movement, and the index is NOT advanced by the write — the
    // replacement question is spliced in at the played position instead.
    expect(payload.scores).toBeUndefined();
    expect(payload.question_results.at(-1)).toMatchObject({
      index: 0,
      winner: null,
      skipped_by: 'host',
    });
    // The CAS guard that makes a mid-flight claim win the race.
    expect(chain.eq).toHaveBeenCalledWith('current_question_index', 0);
  });

  it('advances the index (so the skipped question never comes back) and extends the budget instead of costing a question', async () => {
    const { service, chain } = await buildService();

    await service.usePower('host-1', 'g1', 'skip', 0);

    const payload = chain.update.mock.calls[0][0];
    // Advancing is what makes the CAS meaningful AND what stops the skipped
    // question being re-served — an earlier design spliced the deck instead
    // and left the index alone, so the question returned one slot later.
    expect(payload.current_question_index).toBe(1);
    expect(payload.questions).toBeUndefined(); // the deck is not rewritten
    expect(payload.status).toBeUndefined(); // nowhere near the question cap
  });

  it('a skip never shortens the duel — the question budget grows with it', async () => {
    // One skip already recorded + this one: at index 10 the duel would have
    // ended on the raw MAX_QUESTIONS cap; the extension keeps it alive.
    const { service, chain } = await buildService({
      row: makeRow({
        current_question_index: 10,
        power_state: { host: { skips: 1 }, guest: {} },
      }),
    });

    await service.usePower('host-1', 'g1', 'skip', 10);

    const payload = chain.update.mock.calls[0][0];
    expect(payload.status).toBeUndefined();
    expect(payload.current_question_index).toBe(11);
  });

  it('losing the CAS race refunds the charge, keeps the opponent point, and still burns the attempt', async () => {
    const { service, powers, chain } = await buildService({
      // 0-row CAS: the opponent's correct answer already advanced the question.
      updateResult: { data: null, error: { code: 'PGRST116' } },
    });

    const res = await service.usePower('host-1', 'g1', 'skip', 0);

    expect(res).toMatchObject({ power: 'skip', applied: false, lostRace: true });
    expect(powers.refundCharge).toHaveBeenCalledWith(
      'host-1',
      'skip',
      'duel:g1:0:skip:host-1',
    );
    // The attempt was already burnt atomically before the CAS, so losing the
    // race cannot hand it back — otherwise skip requests could be spammed
    // until one lands at the perfect denial moment. Crucially there is NO
    // follow-up power_state write: a blind whole-blob write here used to
    // resurrect a 2x arm the winning claim had just consumed.
    const followUpStateWrite = chain.update.mock.calls
      .map((c: any[]) => c[0])
      .find((p: any) => p.power_state);
    expect(followUpStateWrite).toBeUndefined();
  });

  it('refunds the charge idempotently per (duel, question, power, user)', async () => {
    const { service, powers } = await buildService({
      updateResult: { data: null, error: { code: 'PGRST116' } },
    });

    await service.usePower('host-1', 'g1', 'skip', 0);

    // The ref is what makes a retried response safe — it must be stable.
    const [, , ref] = powers.refundCharge.mock.calls[0];
    expect(ref).toBe('duel:g1:0:skip:host-1');
  });
});

describe('DuelService.usePower — 2x', () => {
  it('arms opponent-visibly in the same atomic statement that counts the attempt', async () => {
    const { service, rpc, chain } = await buildService();

    const res = await service.usePower('guest-1', 'g1', 'double_points', 0);

    expect(res).toMatchObject({ applied: true, armed: true });
    expect(rpc).toHaveBeenCalledWith('claim_duel_power_attempt', {
      p_game_id: 'g1',
      p_role: 'guest',
      p_field: 'doubles',
      p_cap: 1,
      p_arm: true,
    });
    // No read-modify-write of the whole power_state blob anywhere.
    expect(chain.update).not.toHaveBeenCalled();
  });

  it('an armed 2x makes the next claim worth 2, and clears in the same write', async () => {
    // Drive submitAnswer with an armed host at 4 points: the doubled claim
    // must end the duel via the >= win check (4 → 6 skips past WIN_TARGET).
    const row = makeRow({
      scores: { host: WIN_TARGET - 1, guest: 0 },
      power_state: { host: { armed2x: true, doubles: 1 }, guest: {} },
    });
    const { service, chain } = await buildForSubmit(row);

    await service.submitAnswer('host-1', 'g1', {
      answer: 'Arsenal',
      questionIndex: 0,
    } as any);

    const payload = chain.update.mock.calls[0][0];
    expect(payload.scores.host).toBe(WIN_TARGET + 1); // +2, not +1
    expect(payload.status).toBe('finished'); // >= check, not ==
    // Consumed in the SAME write as the claim it doubled — a separate write
    // could double a second question on a retry.
    expect(payload.power_state.host.armed2x).toBe(false);
  });

  it('an unarmed claim is worth 1 and writes no power_state', async () => {
    const row = makeRow({ scores: { host: 0, guest: 0 } });
    const { service, chain } = await buildForSubmit(row);

    await service.submitAnswer('host-1', 'g1', {
      answer: 'Arsenal',
      questionIndex: 0,
    } as any);

    const payload = chain.update.mock.calls[0][0];
    expect(payload.scores.host).toBe(1);
    expect(payload.power_state).toBeUndefined();
  });
});

// ─── Regressions for the defects the Phase 2 review caught ───────────────────

describe('DuelService — duel power regressions', () => {
  it('marks a revealed answer as ASSISTED so the anomaly flagger discounts it', async () => {
    // Without this the player could reveal every hard answer and still show a
    // spotless unassisted-accuracy window.
    const { service, powers } = await buildService({
      row: makeRow({ game_type: 'logo' }),
    });

    await service.usePower('host-1', 'g1', 'letter_reveal', 0);

    expect(powers.markAnswerPower).toHaveBeenCalledWith(
      'host-1',
      'q0',
      'letter_reveal',
    );
  });

  it('refunds one charge PER recorded reveal when a skip destroys the question', async () => {
    // letter_reveal has duelCap 2, so the opponent may have burned two on the
    // question the skip deleted — refunding a single charge would eat one.
    const { service, powers, chain } = await buildService();
    const events = [
      { id: 'ev1', power_used: ['letter_reveal'] },
      { id: 'ev2', power_used: ['letter_reveal'] },
      // A 2x arm survives a skip by design — it carries to the next question,
      // so it must NOT be refunded here.
      { id: 'ev3', power_used: ['double_points'] },
    ];
    (chain as any).eq = jest.fn().mockReturnValue(
      Object.assign(Promise.resolve({ data: events, error: null }), {
        eq: jest.fn().mockReturnValue(
          Object.assign(Promise.resolve({ data: events, error: null }), {
            eq: jest.fn().mockResolvedValue({ data: events, error: null }),
          }),
        ),
      }),
    );

    await (service as any).refundOpponentQuestionCharges(makeRow(), 'host', 0);

    const reveals = powers.refundCharge.mock.calls.filter(
      (c: any[]) => c[1] === 'letter_reveal',
    );
    expect(reveals).toHaveLength(2);
    // Per-EVENT refs, so two refunds for the same power on the same question
    // are distinct and neither is swallowed by idempotency.
    expect(new Set(reveals.map((c: any[]) => c[2])).size).toBe(2);
    expect(
      powers.refundCharge.mock.calls.some((c: any[]) => c[1] === 'double_points'),
    ).toBe(false);
  });

  it('releases and refunds an armed 2x the duel ended without firing', async () => {
    const { service, powers, chain } = await buildService();
    (chain as any).rpc = jest
      .fn()
      .mockImplementation((fn: string) =>
        Promise.resolve({
          data: fn === 'release_duel_double' ? true : { claimed: true },
          error: null,
        }),
      );

    (service as any).finalizeDuelGame(
      makeRow(),
      { host: 1, guest: 0 },
      'host-1',
      'timeout',
    );
    await new Promise((r) => setTimeout(r, 0));

    // Only a genuinely un-fired arm is released, so no refund can be conjured
    // from a power that already doubled a claim.
    expect(powers.refundCharge).toHaveBeenCalledWith(
      'host-1',
      'double_points',
      'duel:g1:unfired2x:host-1',
    );
  });
});
