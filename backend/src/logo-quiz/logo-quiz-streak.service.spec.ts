/**
 * Logo quiz streak redesign (2026-12): weighted crest picking, no repeats per
 * session, the server-counted streak, the streak saver and its percentile.
 * Solo logo quiz is unrated — ELO must never move.
 */
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import {
  LogoQuizService,
  STREAK_SAVE_COST,
} from './logo-quiz.service';
import { getStreakBonus } from '../xp/xp.constants';

const USER = 'user-1';
const SESSION = 'sess-abc123';

function fakeRedis() {
  const kv = new Map<string, unknown>();
  const sets = new Map<string, Set<string>>();
  return {
    kv,
    sets,
    get: jest.fn(async (k: string) => kv.get(k)),
    set: jest.fn(async (k: string, v: unknown) => {
      kv.set(k, v);
    }),
    del: jest.fn(async (k: string) => {
      kv.delete(k);
      sets.delete(k);
    }),
    getDel: jest.fn(async (k: string) => {
      const v = kv.get(k);
      kv.delete(k);
      return v;
    }),
    has: jest.fn(async (k: string) => kv.has(k)),
    client: {
      smembers: jest.fn(async (k: string) => [...(sets.get(k) ?? [])]),
      sadd: jest.fn(async (k: string, m: string) => {
        if (!sets.has(k)) sets.set(k, new Set());
        sets.get(k)!.add(m);
      }),
      expire: jest.fn(async () => 1),
      del: jest.fn(async (k: string) => (kv.delete(k) ? 1 : 0)),
      incr: jest.fn(async (k: string) => {
        const v = (Number(kv.get(k)) || 0) + 1;
        kv.set(k, v);
        return v;
      }),
    },
  };
}

const crestRow = (id: string, elo = 600, difficulty = 'EASY') => ({
  id,
  difficulty,
  question_elo: elo,
  image_url: `https://cdn/${id}.png`,
  question: { correct_answer: 'Arsenal', meta: { slug: id } },
});

function build(
  opts: {
    profile?: Record<string, unknown>;
    /** draw_logo_questions_by_elo responder; default: one row per call. */
    drawByElo?: (args: Record<string, unknown>) => unknown[];
    drawQuestions?: (args: Record<string, unknown>) => unknown[];
    distribution?: Array<{ best_streak: number; players: number }> | null;
    spend?: Record<string, unknown>;
  } = {},
) {
  const redis = fakeRedis();
  const best = { normal: 0, hardcore: 0 };
  const profile = {
    id: USER,
    logo_quiz_elo: 1234,
    logo_quiz_hardcore_elo: 1500,
    logo_quiz_games_played: 3,
    logo_quiz_hardcore_games_played: 2,
    logo_quiz_best_streak: 4,
    logo_quiz_hardcore_best_streak: 9,
    logo_bonus_count: 0,
    ...opts.profile,
  };
  best.normal = profile.logo_quiz_best_streak as number;
  best.hardcore = profile.logo_quiz_hardcore_best_streak as number;

  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    switch (name) {
      case 'draw_logo_questions_by_elo':
        return {
          data: opts.drawByElo
            ? opts.drawByElo(args)
            : [crestRow('crest-1', args.p_target_elo as number)],
          error: null,
        };
      case 'draw_questions':
        return { data: opts.drawQuestions?.(args) ?? [], error: null };
      case 'get_free_logo_cutoff':
        return { data: 692, error: null }; // the old free cap; must not apply
      case 'record_logo_quiz_correct': {
        const mode = args.p_hardcore ? 'hardcore' : 'normal';
        best[mode] = Math.max(best[mode], args.p_streak as number);
        return { data: best[mode], error: null };
      }
      case 'get_logo_streak_distribution':
        return opts.distribution === null
          ? { data: null, error: { message: 'boom' } }
          : { data: opts.distribution ?? [], error: null };
      default:
        return { data: null, error: null };
    }
  });

  /** points_ledger idempotency keys written by spendPoints. */
  const ledger = new Set<string>();
  const supabase = {
    getProfile: jest.fn(async () => profile),
    getProStatus: jest.fn(async () => ({ is_pro: false })),
    incrementQuestionStats: jest.fn(async () => undefined),
    incrementLogoQuizCorrect: jest.fn(async () => undefined),
    recordAnswerOutcome: jest.fn(async () => undefined),
    spendPoints: jest.fn(
      async (_u: string, _a: number, _r: string, key: string) => {
        // Like spend_points: an existing key replays without debiting.
        if (ledger.has(key) && !opts.spend) {
          return { success: true, idempotent: true, spent: STREAK_SAVE_COST, remaining_points: 70 };
        }
        const res = opts.spend ?? {
          success: true,
          spent: STREAK_SAVE_COST,
          remaining_points: 70,
        };
        if (res.success) ledger.add(key);
        return res;
      },
    ),
    client: {
      rpc,
      from: jest.fn((table: string) => ({
        select: () => ({
          eq: (_col: string, value: string) =>
            table === 'points_ledger'
              ? {
                  maybeSingle: async () => ({
                    data: ledger.has(value) ? { id: 1 } : null,
                    error: null,
                  }),
                }
              : {
                  eq: () => ({
                    maybeSingle: async () => ({
                      data: crestRow('q-1'),
                      error: null,
                    }),
                  }),
                },
        }),
      })),
    },
  };
  const cacheStore = new Map<string, unknown>();
  const cache = {
    get: jest.fn(async (k: string) => cacheStore.get(k)),
    set: jest.fn(async (k: string, v: unknown) => {
      cacheStore.set(k, v);
    }),
  };
  const xp = {
    awardForAnswer: jest.fn(async () => undefined),
    awardStreakBonus: jest.fn(async (_u: string, streak: number) => {
      const bonus = getStreakBonus(streak);
      return bonus ? { xp_gained: bonus } : null;
    }),
  };
  const powers = { takeAnswerPowers: jest.fn(async () => null) };

  const service = new (LogoQuizService as unknown as new (
    ...args: unknown[]
  ) => LogoQuizService)(supabase, null, cache, redis, xp, powers);

  /** Serve + answer one crest. */
  const answer = async (
    correct: boolean,
    { hardcore = false, noSession = false } = {},
  ) => {
    redis.kv.set(`logo:served:${USER}:q-1`, Date.now() - 5_000);
    return service.submitAnswer(
      USER,
      'q-1',
      correct ? 'Arsenal' : 'Chelsea',
      false,
      hardcore,
      noSession ? undefined : SESSION,
    );
  };

  return { service, redis, rpc, supabase, xp, powers, ledger, answer, best };
}

const drawCalls = (rpc: jest.Mock, name = 'draw_logo_questions_by_elo') =>
  rpc.mock.calls.filter(([n]) => n === name).map(([, a]) => a);

afterEach(() => jest.restoreAllMocks());

describe('LogoQuizService.getQuestion — weighted level roll', () => {
  it.each([
    [0.1, { p_target_elo: 600, p_range: 200, p_max_elo: 799 }, 'EASY 400-799'],
    [0.6, { p_target_elo: 1050, p_range: 250, p_max_elo: 1299 }, 'MEDIUM 800-1299'],
    [0.9, { p_target_elo: 1650, p_range: 350, p_max_elo: 2000 }, 'HARD 1300-2000'],
  ])('roll %p draws the %j band (%s), ignoring player ELO', async (roll, band) => {
    jest.spyOn(Math, 'random').mockReturnValue(roll);
    const { service, rpc } = build();

    await service.getQuestion(USER);

    expect(drawCalls(rpc)).toEqual([expect.objectContaining(band)]);
  });

  it('rolls at the 50/30/20 boundaries', async () => {
    const levelFor = async (roll: number) => {
      jest.spyOn(Math, 'random').mockReturnValue(roll);
      const { service, rpc } = build();
      await service.getQuestion(USER);
      return drawCalls(rpc)[0].p_target_elo;
    };
    expect(await levelFor(0.4999)).toBe(600);
    expect(await levelFor(0.5)).toBe(1050);
    expect(await levelFor(0.7999)).toBe(1050);
    expect(await levelFor(0.8)).toBe(1650);
    expect(await levelFor(0.99999)).toBe(1650);
  });

  it('serves a non-Pro player a HARD crest from the full band (no free-pool cap)', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.95); // HARD
    const { service, rpc, supabase } = build({
      drawByElo: () => [crestRow('hard-1', 1700, 'HARD')],
    });

    const q = await service.getQuestion(USER);

    expect(drawCalls(rpc)).toEqual([
      expect.objectContaining({ p_target_elo: 1650, p_max_elo: 2000 }),
    ]);
    expect(q.difficulty).toBe('HARD');
    expect(supabase.getProStatus).not.toHaveBeenCalled();
  });

  it('falls back to the next easier band when a band is empty', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.95); // HARD
    const { service, rpc } = build({
      drawByElo: (a) =>
        a.p_target_elo === 1650 ? [] : [crestRow('mid', 900, 'MEDIUM')],
    });

    const q = await service.getQuestion(USER);

    expect(drawCalls(rpc).map((a) => a.p_target_elo)).toEqual([1650, 1050]);
    expect(q.id).toBe('mid');
    expect(q.difficulty).toBe('MEDIUM');
  });

  it('tries the harder bands before the run is treated as exhausted', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.1); // EASY
    const { service, rpc, redis } = build({
      drawByElo: (a) =>
        a.p_target_elo === 1050 ? [crestRow('mid', 900, 'MEDIUM')] : [],
    });
    const seenKey = `logo:seen:${USER}:${SESSION}`;
    redis.sets.set(seenKey, new Set(['every-easy-crest']));

    const q = await service.getQuestion(USER, undefined, false, SESSION);

    expect(q.id).toBe('mid');
    expect(drawCalls(rpc).map((a) => a.p_target_elo)).toEqual([600, 1050]);
    expect(redis.del).not.toHaveBeenCalledWith(seenKey);
  });

  it('uses draw_questions as the last resort', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.6); // MEDIUM
    const { service, rpc } = build({
      drawByElo: () => [],
      drawQuestions: (a) =>
        a.p_difficulty === 'MEDIUM' ? [crestRow('fb', 900, 'MEDIUM')] : [],
    });

    const q = await service.getQuestion(USER);

    expect(drawCalls(rpc).map((a) => a.p_target_elo)).toEqual([1050, 600, 1650]);
    expect(q.id).toBe('fb');
  });
});

describe('LogoQuizService.getQuestion — no repeats inside a session', () => {
  it('without session_id: no exclusions and no seen-set writes (old clients)', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.1);
    const { service, rpc, redis } = build();

    await service.getQuestion(USER);

    expect(drawCalls(rpc)[0].p_exclude_ids).toBeNull();
    expect(redis.client.smembers).not.toHaveBeenCalled();
    expect(redis.client.sadd).not.toHaveBeenCalled();
  });

  it('passes the served set as p_exclude_ids and adds the drawn crest', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.1);
    const { service, rpc, redis } = build();
    const seenKey = `logo:seen:${USER}:${SESSION}`;
    redis.sets.set(seenKey, new Set(['a', 'b']));

    await service.getQuestion(USER, undefined, false, SESSION);

    expect(drawCalls(rpc)[0].p_exclude_ids).toEqual(['a', 'b']);
    expect([...redis.sets.get(seenKey)!]).toEqual(['a', 'b', 'crest-1']);
    expect(redis.client.expire).toHaveBeenCalledWith(seenKey, expect.any(Number));
  });

  it('clears the set and draws again when exclusions empty every band', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.1);
    const { service, rpc, redis } = build({
      drawByElo: (a) => (a.p_exclude_ids ? [] : [crestRow('again')]),
    });
    const seenKey = `logo:seen:${USER}:${SESSION}`;
    redis.sets.set(seenKey, new Set(['a']));

    const q = await service.getQuestion(USER, undefined, false, SESSION);

    expect(q.id).toBe('again');
    expect(redis.del).toHaveBeenCalledWith(seenKey);
    expect(drawCalls(rpc).at(-1)!.p_exclude_ids).toBeNull();
    expect([...redis.sets.get(seenKey)!]).toEqual(['again']);
  });

  it('a failed draw keeps the seen set and answers 503', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.1);
    const { service, rpc, redis } = build();
    rpc.mockImplementation(async () => ({ data: null, error: { message: 'down' } }));
    const seenKey = `logo:seen:${USER}:${SESSION}`;
    redis.sets.set(seenKey, new Set(['a']));

    await expect(
      service.getQuestion(USER, undefined, false, SESSION),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(redis.del).not.toHaveBeenCalledWith(seenKey);
    expect([...redis.sets.get(seenKey)!]).toEqual(['a']);
  });
});

describe('LogoQuizService.submitAnswer — unrated', () => {
  it('commits with elo_after = elo_before and change 0, and reports elo_change 0', async () => {
    const { rpc, answer } = build();

    const res = await answer(true);

    const commit = rpc.mock.calls.find(([n]) => n === 'commit_logo_quiz_answer')![1];
    expect(commit).toEqual(
      expect.objectContaining({
        p_elo_before: 1234,
        p_elo_after: 1234,
        p_elo_change: 0,
        p_correct: true,
      }),
    );
    expect(res).toEqual(
      expect.objectContaining({ elo_before: 1234, elo_after: 1234, elo_change: 0 }),
    );
  });

  it('hardcore wrong answer also leaves ELO untouched', async () => {
    const { rpc, answer } = build();

    const res = await answer(false, { hardcore: true });

    const commit = rpc.mock.calls.find(
      ([n]) => n === 'commit_logo_quiz_hardcore_answer',
    )![1];
    expect(commit.p_elo_after).toBe(commit.p_elo_before);
    expect(commit.p_elo_change).toBe(0);
    expect(res.elo_change).toBe(0);
  });
});

describe('LogoQuizService.submitAnswer — server streak', () => {
  it('increments on correct answers, pays the XP streak bonus and raises the best', async () => {
    const { answer, xp, rpc } = build({ profile: { logo_quiz_best_streak: 1 } });

    const r1 = await answer(true);
    const r2 = await answer(true);
    const r3 = await answer(true);

    expect([r1.streak, r2.streak, r3.streak]).toEqual([1, 2, 3]);
    expect([r1.streak_bonus_xp, r2.streak_bonus_xp, r3.streak_bonus_xp]).toEqual([
      0, 0, getStreakBonus(3),
    ]);
    expect(xp.awardStreakBonus).toHaveBeenLastCalledWith(USER, 3, 'logo_quiz');
    expect([r1.best_streak, r2.best_streak, r3.best_streak]).toEqual([1, 2, 3]);
    expect(
      rpc.mock.calls.filter(([n]) => n === 'record_logo_quiz_correct').at(-1)![1],
    ).toEqual({ p_user_id: USER, p_hardcore: false, p_streak: 3 });
  });

  it('resets to 0 on a wrong answer and on a timeout', async () => {
    const { answer, service, redis } = build();
    await answer(true);
    await answer(true);

    const wrong = await answer(false);
    expect(wrong.streak).toBe(0);
    expect(wrong.streak_bonus_xp).toBe(0);

    await answer(true);
    redis.kv.set(`logo:served:${USER}:q-1`, Date.now() - 5_000);
    const timeout = await service.submitAnswer(USER, 'q-1', 'TIMEOUT', true, false, SESSION);
    expect(timeout.streak).toBe(0);
    expect((await answer(true)).streak).toBe(1);
  });

  it('keeps separate streaks per mode', async () => {
    const { answer } = build();
    await answer(true);
    await answer(true);
    expect((await answer(true, { hardcore: true })).streak).toBe(1);
    expect((await answer(true)).streak).toBe(3);
  });

  it('a power-assisted correct answer extends the streak', async () => {
    const { answer, powers, rpc } = build();
    await answer(true);
    powers.takeAnswerPowers.mockResolvedValueOnce(['letter_reveal'] as never);

    expect((await answer(true)).streak).toBe(2);
    const commit = rpc.mock.calls.filter(([n]) => n === 'commit_logo_quiz_answer').at(-1)![1];
    expect(commit.p_power_used).toEqual(['letter_reveal']);
  });

  it('only one of several concurrent submissions of one serve is graded', async () => {
    const { service, redis } = build();
    redis.kv.set(`logo:served:${USER}:q-1`, Date.now() - 5_000);

    const results = await Promise.allSettled(
      [1, 2, 3].map(() =>
        service.submitAnswer(USER, 'q-1', 'Arsenal', false, false, SESSION),
      ),
    );

    const ok = results.filter((r) => r.status === 'fulfilled');
    expect(ok).toHaveLength(1);
    expect((ok[0] as PromiseFulfilledResult<{ streak: number }>).value.streak).toBe(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(2);
  });

  it('a retry after a lost reply gets the first verdict, with no second grading', async () => {
    const { service, redis, rpc } = build();
    redis.kv.set(`logo:served:${USER}:q-1`, Date.now() - 5_000);
    const first = await service.submitAnswer(USER, 'q-1', 'Arsenal', false, false, SESSION);

    const retry = await service.submitAnswer(USER, 'q-1', 'Chelsea', false, false, SESSION);

    expect(retry).toEqual(first);
    expect(retry.correct).toBe(true);
    expect(rpc.mock.calls.filter(([n]) => n === 'commit_logo_quiz_answer')).toHaveLength(1);
    expect(redis.kv.get(`logo:streak:${USER}:normal:${SESSION}`)).toBe(1);
  });

  it('a rejected-too-fast answer neither advances nor breaks the streak', async () => {
    const { answer, service, redis } = build();
    await answer(true);
    await answer(true);

    redis.kv.set(`logo:served:${USER}:q-1`, Date.now()); // instant submit
    const fast = await service.submitAnswer(USER, 'q-1', 'Arsenal', false, false, SESSION);

    expect(fast.rejected_too_fast).toBe(true);
    expect(fast.streak).toBe(2);
    expect((await answer(true)).streak).toBe(3);
  });

  it('records the session max for check-achievements', async () => {
    const { answer, redis } = build();
    await answer(true);
    await answer(true);
    await answer(false);
    await answer(true);
    expect(redis.kv.get(`logo:streak_max:${USER}:${SESSION}`)).toBe(2);
  });

  it('without session_id behaves like before: streak 0, profile best, no bonus, no save offer', async () => {
    const { answer, redis, xp } = build({ profile: { logo_quiz_best_streak: 6 } });

    const ok = await answer(true, { noSession: true });
    expect(ok).toEqual(
      expect.objectContaining({ streak: 0, best_streak: 6, streak_bonus_xp: 0 }),
    );
    expect(xp.awardStreakBonus).not.toHaveBeenCalled();

    const bad = await answer(false, { noSession: true });
    expect(bad.streak).toBe(0);
    expect(bad.best_streak).toBe(6);
    expect(bad).not.toHaveProperty('streak_save');
    expect([...redis.kv.keys()].some((k) => k.startsWith('logo:streak'))).toBe(false);
  });
});

describe('LogoQuizService.submitAnswer — streak saver offer', () => {
  const breakAt = async (
    ctx: ReturnType<typeof build>,
    n: number,
    hardcore = false,
  ) => {
    for (let i = 0; i < n; i++) await ctx.answer(true, { hardcore });
    return ctx.answer(false, { hardcore });
  };

  it('offers a save in normal mode when a streak of 5+ breaks, and parks it', async () => {
    const ctx = build();
    const res = await breakAt(ctx, 5);

    expect(res.streak_save).toEqual({
      lost_streak: 5,
      cost: STREAK_SAVE_COST,
      beats_percent: null,
      expires_at: expect.any(String),
    });
    expect(ctx.redis.kv.get(`logo:streak_parked:${USER}:${SESSION}`)).toBe(5);
    const expiresIn = Date.parse(res.streak_save!.expires_at) - Date.now();
    expect(expiresIn).toBeGreaterThan(590_000);
    expect(expiresIn).toBeLessThanOrEqual(600_000);
  });

  it('does not offer below 5', async () => {
    const res = await breakAt(build(), 4);
    expect(res).not.toHaveProperty('streak_save');
  });

  it('never offers in hardcore', async () => {
    const ctx = build();
    const res = await breakAt(ctx, 8, true);
    expect(res).not.toHaveProperty('streak_save');
    expect(ctx.redis.kv.has(`logo:streak_parked:${USER}:${SESSION}`)).toBe(false);
  });

  it('is offered only until the session uses its save', async () => {
    const ctx = build();
    expect((await breakAt(ctx, 5)).streak_save).toBeDefined();
    await ctx.service.saveStreak(USER, SESSION);
    const again = await breakAt(ctx, 2); // restored 5 + 2 = 7, then break
    expect(again).not.toHaveProperty('streak_save');
  });

  it('is never offered again once the session paid, even after Redis keys expire', async () => {
    const ctx = build();
    // A save for this session id landed long ago (any Redis state is gone).
    ctx.ledger.add(`streak_save:${USER}:${SESSION}`);

    const res = await breakAt(ctx, 6);

    expect(res).not.toHaveProperty('streak_save');
    expect(ctx.redis.kv.has(`logo:streak_parked:${USER}:${SESSION}`)).toBe(false);
  });

  it('any later answer voids the parked streak', async () => {
    const ctx = build();
    await breakAt(ctx, 5);
    await ctx.answer(true);
    expect(ctx.redis.kv.has(`logo:streak_parked:${USER}:${SESSION}`)).toBe(false);
    await expect(ctx.service.saveStreak(USER, SESSION)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

describe('LogoQuizService.saveStreak', () => {
  const parked = (ctx: ReturnType<typeof build>, value: number) =>
    ctx.redis.kv.set(`logo:streak_parked:${USER}:${SESSION}`, value);

  it('spends the flat cost through the ledger, then restores the streak', async () => {
    const ctx = build();
    parked(ctx, 7);

    const res = await ctx.service.saveStreak(USER, SESSION);

    expect(ctx.supabase.spendPoints).toHaveBeenCalledWith(
      USER,
      30,
      'streak_save',
      `streak_save:${USER}:${SESSION}`,
    );
    expect(res).toEqual({ streak: 7, points_balance: 70 });
    expect(ctx.redis.kv.get(`logo:streak:${USER}:normal:${SESSION}`)).toBe(7);
    expect(ctx.redis.kv.has(`logo:streak_parked:${USER}:${SESSION}`)).toBe(false);
    // The next correct answer continues from the restored value.
    expect((await ctx.answer(true)).streak).toBe(8);
  });

  it('restores on an idempotent replay of an already-applied spend', async () => {
    const ctx = build({
      spend: { success: true, idempotent: true, spent: 30, remaining_points: 40 },
    });
    parked(ctx, 6);

    const res = await ctx.service.saveStreak(USER, SESSION);

    expect(res).toEqual({ streak: 6, points_balance: 40 });
    expect(ctx.redis.kv.get(`logo:streak:${USER}:normal:${SESSION}`)).toBe(6);
  });

  it('of two concurrent saves only one restores: the late one cannot re-restore after a break', async () => {
    const ctx = build();
    parked(ctx, 7);
    const ok = { success: true, spent: 30, remaining_points: 70 };
    let release!: () => void;
    ctx.supabase.spendPoints
      .mockImplementationOnce(async () => ok)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ ...ok, idempotent: true });
          }),
      );

    const first = ctx.service.saveStreak(USER, SESSION);
    const late = ctx.service.saveStreak(USER, SESSION); // also read the parked streak
    expect(await first).toEqual({ streak: 7, points_balance: 70 });

    // The restored streak then breaks. The session already paid, so nothing is parked.
    ctx.redis.kv.delete(`logo:streak:${USER}:normal:${SESSION}`);
    release();

    // The ledger key replays for free, so the late save must not restore again.
    expect((await late).streak).toBe(0);
    expect(ctx.redis.kv.has(`logo:streak:${USER}:normal:${SESSION}`)).toBe(false);
  });

  it('a debit always restores, even if the parked streak expired during the spend', async () => {
    const ctx = build();
    parked(ctx, 7);
    const spend = ctx.supabase.spendPoints.getMockImplementation()!;
    ctx.supabase.spendPoints.mockImplementationOnce(async (...args) => {
      ctx.redis.kv.delete(`logo:streak_parked:${USER}:${SESSION}`); // TTL ran out
      return spend(...args);
    });

    const res = await ctx.service.saveStreak(USER, SESSION);

    expect(res).toEqual({ streak: 7, points_balance: 70 });
    expect(ctx.redis.kv.get(`logo:streak:${USER}:normal:${SESSION}`)).toBe(7);
  });

  it('a retry after a lost reply gets the same success, charged once', async () => {
    const ctx = build();
    parked(ctx, 7);
    const first = await ctx.service.saveStreak(USER, SESSION);

    const retry = await ctx.service.saveStreak(USER, SESSION);

    expect(retry).toEqual(first);
    const debits = await Promise.all(
      ctx.supabase.spendPoints.mock.results.map((r) => r.value),
    );
    expect(debits.filter((d) => !d.idempotent)).toHaveLength(1);
  });

  it('409 insufficient_points keeps the parked streak and restores nothing', async () => {
    const ctx = build({
      spend: { success: false, error: 'insufficient_points', available: 10, required: 30 },
    });
    parked(ctx, 6);

    await expect(ctx.service.saveStreak(USER, SESSION)).rejects.toMatchObject({
      status: 409,
      response: { error: 'insufficient_points' },
    });
    expect(ctx.redis.kv.get(`logo:streak_parked:${USER}:${SESSION}`)).toBe(6);
    expect(ctx.redis.kv.has(`logo:streak:${USER}:normal:${SESSION}`)).toBe(false);
  });

  it('409 no_streak_to_save without a parked streak, and never spends', async () => {
    const ctx = build();

    await expect(ctx.service.saveStreak(USER, SESSION)).rejects.toMatchObject({
      status: 409,
      response: { error: 'no_streak_to_save' },
    });
    expect(ctx.supabase.spendPoints).not.toHaveBeenCalled();
  });
});

describe('LogoQuizService.streakBeatsPercent', () => {
  it('is null while fewer than 100 players have a best streak', async () => {
    const { service } = build({
      distribution: [
        { best_streak: 1, players: 60 },
        { best_streak: 9, players: 39 },
      ],
    });
    expect(await service.streakBeatsPercent(10)).toBeNull();
  });

  it('is the floored % of players whose best is strictly lower', async () => {
    const { service, rpc } = build({
      distribution: [
        { best_streak: 2, players: 50 },
        { best_streak: 5, players: 30 },
        { best_streak: 12, players: 23 },
      ],
    });
    // strictly below 5 → 50 of 103 = 48.5% → 48
    expect(await service.streakBeatsPercent(5)).toBe(48);
    // strictly below 6 → 80 of 103 = 77.6% → 77
    expect(await service.streakBeatsPercent(6)).toBe(77);
    // one cached query for both
    expect(
      rpc.mock.calls.filter(([n]) => n === 'get_logo_streak_distribution'),
    ).toHaveLength(1);
  });

  it('is null (not a default) when the distribution cannot be read', async () => {
    const { service } = build({ distribution: null });
    expect(await service.streakBeatsPercent(7)).toBeNull();
  });

  it('feeds beats_percent on the save offer', async () => {
    const ctx = build({
      distribution: [
        { best_streak: 1, players: 90 },
        { best_streak: 20, players: 10 },
      ],
    });
    for (let i = 0; i < 6; i++) await ctx.answer(true);
    const res = await ctx.answer(false);
    expect(res.streak_save).toEqual({
      lost_streak: 6,
      cost: 30,
      beats_percent: 90,
      expires_at: expect.any(String),
    });
  });
});
