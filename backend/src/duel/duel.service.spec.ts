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

/**
 * Scoped to `finalizeDuelGame` — the shared finalize pipeline extracted
 * from submitAnswer + advanceTimedOutQuestion during /review Fix #6.
 *
 * Pre-refactor bug: the timeout path skipped incrementDuelWins, XP,
 * achievements, and notifications, so timeout-won duels silently failed
 * to update duel_wins. These tests lock in that both sources fire the
 * same side effects.
 */

interface MockRow {
  id: string;
  host_id: string;
  guest_id: string | null;
  game_type: 'standard' | 'logo';
}

function mkRow(partial: Partial<MockRow> = {}): any {
  return {
    id: partial.id ?? 'game-1',
    host_id: partial.host_id ?? 'host-user',
    // Preserve explicit null — `?? 'guest-user'` would clobber null-on-purpose.
    guest_id: 'guest_id' in partial ? partial.guest_id : 'guest-user',
    game_type: partial.game_type ?? 'standard',
  };
}

describe('DuelService.finalizeDuelGame', () => {
  let service: DuelService;
  let supabase: any;
  let achievements: any;
  let notifications: any;
  let xp: any;

  beforeEach(async () => {
    supabase = {
      saveMatchResult: jest.fn().mockResolvedValue(true),
      incrementDuelWins: jest.fn().mockResolvedValue(1),
      getDuelWinCount: jest.fn().mockResolvedValue(1),
      getDuelGameCount: jest.fn().mockResolvedValue(1),
      updateDailyStreak: jest.fn().mockResolvedValue({ current_daily_streak: 1 }),
      addModePlayed: jest.fn().mockResolvedValue(['duel']),
      getProfile: jest.fn().mockResolvedValue({ id: 'host-user', username: 'host' }),
    };
    achievements = {
      checkAndAward: jest.fn().mockResolvedValue([]),
      getByIds: jest.fn().mockResolvedValue([]),
    };
    notifications = {
      create: jest.fn().mockResolvedValue(undefined),
    };
    xp = {
      award: jest.fn().mockResolvedValue({ xp_gained: 50, total_xp: 100, level: 1, leveled_up: false }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DuelService,
        { provide: SupabaseService, useValue: supabase },
        { provide: QuestionPoolService, useValue: {} },
        { provide: AnswerValidator, useValue: {} },
        { provide: LogoQuizService, useValue: {} },
        { provide: AchievementsService, useValue: achievements },
        { provide: NotificationsService, useValue: notifications },
        { provide: XpService, useValue: xp },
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
          useValue: { powersEnabled: jest.fn().mockResolvedValue(false) },
        },
        {
          provide: AnomalyFlagService,
          useValue: {
            checkSustainedAccuracy: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();
    service = module.get<DuelService>(DuelService);

    // Stub the private getUsername so we don't hit the mocked supabase chain.
    (service as any).getUsername = jest.fn().mockResolvedValue('user');
    // Stub sendDuelResultNotifications (it uses getPushTokens etc. not relevant here).
    (service as any).sendDuelResultNotifications = jest.fn().mockResolvedValue(undefined);
  });

  // Helper: invoke private finalizeDuelGame + wait for fire-and-forget chains.
  async function finalize(row: any, scores: { host: number; guest: number }, winnerId: string | null, source: 'submit' | 'timeout') {
    (service as any).finalizeDuelGame(row, scores, winnerId, source);
    // Give fire-and-forget async blocks time to resolve.
    await new Promise((r) => setTimeout(r, 50));
  }

  describe('match_history save', () => {
    it("saves match_mode='duel' for standard game_type", async () => {
      await finalize(mkRow({ game_type: 'standard' }), { host: 5, guest: 3 }, 'host-user', 'submit');
      expect(supabase.saveMatchResult).toHaveBeenCalledWith(jasmine_like({ match_mode: 'duel', game_ref_type: 'duel' }));
    });

    it("saves match_mode='logo_duel' for logo game_type", async () => {
      await finalize(mkRow({ game_type: 'logo' }), { host: 5, guest: 3 }, 'host-user', 'submit');
      expect(supabase.saveMatchResult).toHaveBeenCalledWith(jasmine_like({ match_mode: 'logo_duel', game_ref_type: 'duel' }));
    });

    it('saves match_history on BOTH submit and timeout sources', async () => {
      await finalize(mkRow(), { host: 5, guest: 3 }, 'host-user', 'submit');
      expect(supabase.saveMatchResult).toHaveBeenCalledTimes(1);
      supabase.saveMatchResult.mockClear();
      await finalize(mkRow(), { host: 3, guest: 0 }, 'host-user', 'timeout');
      expect(supabase.saveMatchResult).toHaveBeenCalledTimes(1);
    });
  });

  describe('per-player win increment', () => {
    it("calls incrementDuelWins on the WINNER only, with correct game_type", async () => {
      await finalize(mkRow({ game_type: 'standard' }), { host: 5, guest: 3 }, 'host-user', 'submit');
      expect(supabase.incrementDuelWins).toHaveBeenCalledWith('host-user', 'standard');
      expect(supabase.incrementDuelWins).not.toHaveBeenCalledWith('guest-user', expect.anything());
    });

    it('logo game_type routes winner increment with p_game_type=logo', async () => {
      await finalize(mkRow({ game_type: 'logo' }), { host: 0, guest: 5 }, 'guest-user', 'submit');
      expect(supabase.incrementDuelWins).toHaveBeenCalledWith('guest-user', 'logo');
    });

    it('fires on timeout source (Fix #6 — pre-refactor bug)', async () => {
      await finalize(mkRow(), { host: 3, guest: 0 }, 'host-user', 'timeout');
      expect(supabase.incrementDuelWins).toHaveBeenCalledWith('host-user', 'standard');
    });

    it('no increment when winnerId is null (draw)', async () => {
      await finalize(mkRow(), { host: 3, guest: 3 }, null, 'submit');
      expect(supabase.incrementDuelWins).not.toHaveBeenCalled();
    });
  });

  describe('XP + achievements pipeline', () => {
    it('awards DUEL_WIN XP to the winner', async () => {
      await finalize(mkRow(), { host: 5, guest: 3 }, 'host-user', 'submit');
      expect(xp.award).toHaveBeenCalledWith('host-user', 'duel_win', expect.any(Number), { mode: 'duel' });
    });

    it('does NOT award XP to the loser', async () => {
      await finalize(mkRow(), { host: 5, guest: 3 }, 'host-user', 'submit');
      const awardedUserIds = xp.award.mock.calls.map((call: any[]) => call[0]);
      expect(awardedUserIds).not.toContain('guest-user');
    });

    it('checks achievements for BOTH players regardless of winner', async () => {
      await finalize(mkRow(), { host: 5, guest: 3 }, 'host-user', 'submit');
      const checkedUserIds = achievements.checkAndAward.mock.calls.map((call: any[]) => call[0]);
      expect(checkedUserIds).toContain('host-user');
      expect(checkedUserIds).toContain('guest-user');
    });

    it("scopes duel-win count to standard when fetching for achievement context", async () => {
      await finalize(mkRow({ game_type: 'logo' }), { host: 5, guest: 3 }, 'host-user', 'submit');
      // Winner's count is fetched with 'standard' scope — logo duels don't
      // count toward duel_5_wins/etc (plan decision).
      expect(supabase.getDuelWinCount).toHaveBeenCalledWith('host-user', 'standard');
      expect(supabase.getDuelGameCount).toHaveBeenCalledWith('host-user', 'standard');
    });

    it('timeout source still triggers achievement pipeline (Fix #6)', async () => {
      await finalize(mkRow(), { host: 3, guest: 0 }, 'host-user', 'timeout');
      expect(achievements.checkAndAward).toHaveBeenCalled();
      expect(xp.award).toHaveBeenCalledWith('host-user', 'duel_win', expect.any(Number), expect.anything());
    });
  });

  describe('guard clauses', () => {
    it('no-ops when guest_id is null (no 2P duel to finalize)', async () => {
      await finalize(mkRow({ guest_id: null }), { host: 5, guest: 0 }, 'host-user', 'submit');
      expect(supabase.saveMatchResult).not.toHaveBeenCalled();
      expect(supabase.incrementDuelWins).not.toHaveBeenCalled();
    });
  });
});

function jasmine_like<T extends object>(partial: T): T {
  return expect.objectContaining(partial) as unknown as T;
}

/**
 * Scoped to the private `toPublicQuestion` serializer — the boundary that
 * decides which question fields reach the client.
 *
 * Locks in two guarantees the duel-display fix depends on:
 *   1. GUESS_SCORE ships team names but NEVER home_score/away_score. Both
 *      racers see the same live question, so the score is the answer and
 *      must stay server-side. A future "just spread q.meta" refactor would
 *      reintroduce the leak with every other test still green — this is the
 *      guard against that.
 *   2. LOGO_QUIZ surfaces its crest image_url even in a *standard* duel
 *      (DUEL_CATEGORIES mixes logo questions into standard games); the crest
 *      IS the question, so dropping it makes the round unplayable.
 */
describe('DuelService.toPublicQuestion', () => {
  let service: DuelService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DuelService,
        { provide: SupabaseService, useValue: {} },
        { provide: QuestionPoolService, useValue: {} },
        { provide: AnswerValidator, useValue: {} },
        { provide: LogoQuizService, useValue: {} },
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
            markAnswerPower: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: FeatureFlagsService,
          useValue: { powersEnabled: jest.fn().mockResolvedValue(false) },
        },
        {
          provide: AnomalyFlagService,
          useValue: {
            checkSustainedAccuracy: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();
    service = module.get<DuelService>(DuelService);
  });

  // Invoke the private serializer directly — it only reads questions[index].
  const toPublic = (q: any) => (service as any).toPublicQuestion([q], 0);

  it('GUESS_SCORE: ships team names + competition/date but NOT the scores', () => {
    const result = toPublic({
      id: 'q1',
      category: 'GUESS_SCORE',
      difficulty: 'EASY',
      question_text: 'What was the final score?',
      explanation: 'secret',
      meta: {
        home_team: 'Valencia',
        away_team: 'Real Madrid',
        competition: 'La Liga',
        date: '2024-05-11',
        home_score: 2,
        away_score: 2,
      },
    });

    expect(result.meta).toEqual({
      home_team: 'Valencia',
      away_team: 'Real Madrid',
      competition: 'La Liga',
      date: '2024-05-11',
    });
    // The answer must never leave the server.
    expect(result.meta).not.toHaveProperty('home_score');
    expect(result.meta).not.toHaveProperty('away_score');
    // explanation is withheld until the round is won.
    expect(result.explanation).toBe('');
  });

  it('PLAYER_ID: ships the career rail — it IS the question body', () => {
    const career = [
      { club: 'Sporting CP', from: '2002', to: '2003' },
      { club: 'Manchester United', from: '2003', to: '2009', is_loan: false },
    ];
    const result = toPublic({
      id: 'q3',
      category: 'PLAYER_ID',
      difficulty: 'MEDIUM',
      question_text: 'Guess the player',
      explanation: 'secret',
      meta: { career, position: 'Forward', nationality: 'Portuguese' },
    });

    expect(result.meta?.career).toEqual(career);
    // Whitelisted field-by-field — the unshown hints stay server-side.
    expect(result.meta).not.toHaveProperty('position');
    expect(result.meta).not.toHaveProperty('nationality');
  });

  it('LOGO_QUIZ: forwards image_url even when the duel is standard (not a logo duel)', () => {
    const result = toPublic({
      id: 'q2',
      category: 'LOGO_QUIZ',
      difficulty: 'MEDIUM',
      question_text: 'Identify this football club',
      explanation: '',
      image_url: 'https://cdn.example/crest-obscured.png',
    });

    expect(result.image_url).toBe('https://cdn.example/crest-obscured.png');
    // No meta for a non-match question.
    expect(result.meta).toBeUndefined();
  });

  it('non-match question with no meta and no image: omits both optional fields', () => {
    const result = toPublic({
      id: 'q3',
      category: 'HISTORY',
      difficulty: 'HARD',
      question_text: 'Who won the 1966 World Cup?',
      explanation: '',
    });

    expect(result.meta).toBeUndefined();
    expect(result.image_url).toBeUndefined();
  });
});
