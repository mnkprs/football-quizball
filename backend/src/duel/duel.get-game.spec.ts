import { Test, TestingModule } from '@nestjs/testing';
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
import { makeChainable } from '../../test/helpers/supabase-chain.mock';

/**
 * Scoped to getGame's omit_deck contract (scaling plan W2-B, 2026-08-06).
 *
 * The 15s duel poll re-downloaded the full row — including the immutable
 * ~30-question `questions` jsonb — from Supabase AND re-serialized the static
 * question payload to the client on every tick. Slim mode (`?omit_deck=1`)
 * stops both. These tests lock in the two guarantees that make it safe:
 *
 *   1. WITHOUT the param the payload is byte-identical to the legacy one
 *      (same code path, same keys) — native clients in the wild depend on it.
 *   2. WITH the param, everything mutable (status, scores, index, results,
 *      reservation) still ships; only the deck-derived statics are dropped
 *      and the deck columns are excluded from the Supabase select.
 */
describe('DuelService.getGame — omit_deck slim mode', () => {
  let service: DuelService;
  let supabase: any;
  let logoQuiz: any;

  const LOGO_QUESTION = {
    id: 'q-1',
    question_text: 'Identify this football club',
    correct_answer: 'Arsenal',
    explanation: '',
    category: 'LOGO_QUIZ',
    difficulty: 'EASY',
    image_url: 'https://cdn.example/crest.png',
    question_elo: 1500,
  };

  function makeRow(partial: Record<string, unknown> = {}) {
    return {
      id: 'g1',
      invite_code: null,
      host_id: 'host',
      guest_id: 'guest',
      status: 'active',
      questions: [LOGO_QUESTION],
      current_question_index: 0,
      current_question_answered_by: null,
      host_ready: true,
      guest_ready: true,
      scores: { host: 1, guest: 0 },
      question_results: [
        { index: 0, winner: 'host', question_text: 'Identify this football club', correct_answer: 'Arsenal' },
      ],
      pool_question_ids: [],
      question_started_at: '2026-08-08T10:00:00.000Z',
      game_type: 'logo',
      power_state: {},
      reserved_at: null,
      host_accepted_at: null,
      guest_accepted_at: null,
      abandoned_by: null,
      host_elo_before: null,
      host_elo_after: null,
      guest_elo_before: null,
      guest_elo_after: null,
      created_at: '2026-08-08T09:00:00.000Z',
      updated_at: '2026-08-08T10:00:00.000Z',
      ...partial,
    };
  }

  async function build(row: Record<string, unknown>) {
    const chain = makeChainable({ data: row, error: null });
    supabase = { client: chain };
    logoQuiz = { getFreePoolCutoff: jest.fn().mockResolvedValue(1000) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DuelService,
        { provide: SupabaseService, useValue: supabase },
        { provide: QuestionPoolService, useValue: {} },
        { provide: AnswerValidator, useValue: {} },
        { provide: LogoQuizService, useValue: logoQuiz },
        { provide: AchievementsService, useValue: {} },
        { provide: NotificationsService, useValue: {} },
        { provide: XpService, useValue: {} },
        { provide: RedisService, useValue: {} },
        {
          provide: PowersService,
          useValue: {
            consumeForDuel: jest.fn().mockResolvedValue(2),
            refundCharge: jest.fn().mockResolvedValue(3),
            takeAnswerPowers: jest.fn().mockResolvedValue(null),
            markAnswerPower: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: FeatureFlagsService,
          useValue: { powersEnabled: jest.fn().mockResolvedValue(false) },
        },
        {
          provide: AnomalyFlagService,
          useValue: { checkSustainedAccuracy: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    }).compile();
    service = module.get<DuelService>(DuelService);
    (service as any).getUsername = jest.fn().mockResolvedValue('user');
  }

  describe('default (no param) — the legacy payload, unchanged', () => {
    it('selects the FULL row (*) and ships currentQuestion', async () => {
      await build(makeRow());
      const view = await service.getGame('host', 'g1');

      expect(supabase.client.select).toHaveBeenCalledWith('*');
      // The key is present — object for a live question, never omitted.
      expect('currentQuestion' in view).toBe(true);
      expect(view.currentQuestion).toMatchObject({
        index: 0,
        question_text: 'Identify this football club',
        image_url: 'https://cdn.example/crest.png',
      });
      // correct_answer stripping is untouched by this feature.
      expect(view.currentQuestion).not.toHaveProperty('correct_answer');
    });

    it('enriches logo question_results with is_pro_logo via the pool cutoff', async () => {
      await build(makeRow());
      const view = await service.getGame('host', 'g1');

      expect(logoQuiz.getFreePoolCutoff).toHaveBeenCalled();
      // question_elo 1500 > cutoff 1000 → pro logo.
      expect(view.questionResults[0].is_pro_logo).toBe(true);
    });

    it('omitting the third argument behaves exactly like omitDeck=false', async () => {
      await build(makeRow());
      const implicit = await service.getGame('host', 'g1');
      const explicit = await service.getGame('host', 'g1', false);
      // serverNow is stamped per call — normalize it before comparing.
      expect({ ...implicit, serverNow: 'now' }).toEqual({ ...explicit, serverNow: 'now' });
    });
  });

  describe('omit_deck=1 — slim mode', () => {
    it('excludes the deck columns from the Supabase select', async () => {
      await build(makeRow());
      await service.getGame('host', 'g1', true);

      const selected = (supabase.client.select as jest.Mock).mock.calls[0][0] as string;
      const columns = selected.split(',').map((c: string) => c.trim());
      // The two immutable-bulk columns stay on the server…
      expect(columns).not.toContain('questions');
      expect(columns).not.toContain('pool_question_ids');
      // …while the mutable state the view needs is still fetched.
      for (const col of ['status', 'scores', 'current_question_index', 'question_results', 'reserved_at']) {
        expect(columns).toContain(col);
      }
    });

    it('OMITS the currentQuestion key entirely (absent, not null)', async () => {
      await build(makeRow());
      const view = await service.getGame('host', 'g1', true);

      expect('currentQuestion' in view).toBe(false);
    });

    it('still ships every mutable field the pollers consume', async () => {
      await build(makeRow());
      const view = await service.getGame('host', 'g1', true);

      expect(view.status).toBe('active');
      expect(view.scores).toEqual({ host: 1, guest: 0 });
      expect(view.currentQuestionIndex).toBe(0);
      expect(view.questionResults).toHaveLength(1);
      expect(view.hostUsername).toBe('user');
      expect(view.powers).toBeDefined();
      expect(view.serverNow).toEqual(expect.any(String));
    });

    it('ships the reservation block for reserved games — the queue widget polls slim', async () => {
      await build(
        makeRow({
          status: 'reserved',
          reserved_at: new Date().toISOString(),
          host_accepted_at: new Date().toISOString(),
        }),
      );
      const view = await service.getGame('host', 'g1', true);

      expect(view.reservation).toMatchObject({ hostAccepted: true, guestAccepted: false });
      expect(view.reservation!.secondsRemaining).toBeGreaterThanOrEqual(0);
    });

    it('skips the logo pool cutoff round trip and ships results unenriched', async () => {
      await build(makeRow());
      const view = await service.getGame('host', 'g1', true);

      // is_pro_logo is deck-derived; slim clients merge it from their cached
      // full fetch, so the server neither loads the deck nor prices logos.
      expect(logoQuiz.getFreePoolCutoff).not.toHaveBeenCalled();
      expect(view.questionResults[0]).not.toHaveProperty('is_pro_logo');
    });
  });
});
