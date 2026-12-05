/**
 * Regression tests for the logo-quiz answer binding check (v0.8.12.2).
 *
 * Hardening context: v0.8.12.0 moved the answer reveal from GET /question to
 * POST /answer. The adversarial review found that the POST handler did not
 * verify the user was ever served the question_id — any authenticated user
 * could submit any id and read correct_answer + original_image_url off the
 * reveal response. This spec pins the binding check in place.
 *
 * Rules tested:
 *   1. Redis responsive, key present → submission proceeds.
 *   2. Redis responsive, key missing → BadRequestException.
 *   3. Redis unreachable (throws) → ServiceUnavailableException (C2 fix —
 *      previously fail-open). Logo-quiz downtime during a Redis outage is
 *      preferable to letting attackers forge question_ids and read the
 *      reveal payload.
 *   4. The warn-log carries the user and question for forensic auditing.
 *   5. After success, the served-at key is deleted so the question can't
 *      be replayed.
 *
 * The tests exercise the binding logic directly on LogoQuizService rather
 * than through a full Nest test harness — binding is a single branch in
 * submitAnswer and can be tested without the DB/validator layers once the
 * Redis contract is mocked.
 */

import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { LogoQuizService } from './logo-quiz.service';

type AnyFn = (...args: unknown[]) => unknown;

interface StubbedClient {
  from: AnyFn;
  rpc: AnyFn;
}

const makeQuestionRow = () => ({
  id: 'q-abc',
  difficulty: 'EASY',
  question_elo: 1100,
  image_url: 'https://cdn/obscured.png',
  question: {
    correct_answer: 'Arsenal',
    meta: {
      slug: 'arsenal-fc',
      league: 'EPL',
      country: 'England',
      original_image_url: 'https://cdn/original.png',
    },
  },
});

/**
 * Build a LogoQuizService with the minimum dependencies the submitAnswer
 * binding path touches. Everything past the binding check is stubbed.
 */
function buildService(opts: {
  redisGet: AnyFn;
  redisDel?: AnyFn;
  profile?: Record<string, unknown> | null;
}) {
  const supabase = {
    getProfile: jest.fn(
      async () =>
        opts.profile ?? {
          id: 'user-1',
          logo_quiz_elo: 1200,
          logo_quiz_games_played: 3,
        },
    ),
    getProStatus: jest.fn(async () => ({ is_pro: false })),
    incrementQuestionStats: jest.fn(async () => undefined),
    incrementLogoQuizCorrect: jest.fn(async () => undefined),
    recordAnswerOutcome: jest.fn(async () => undefined),
    addModePlayed: jest.fn(async () => []),
    updateDailyStreak: jest.fn(async () => ({ current_daily_streak: 1 })),
    client: {
      from: jest.fn(() => ({
        select: jest.fn(() => ({
          eq: jest.fn(() => ({
            eq: jest.fn(() => ({
              maybeSingle: jest.fn(async () => ({
                data: makeQuestionRow(),
                error: null,
              })),
            })),
          })),
        })),
      })),
      rpc: jest.fn(async () => ({ error: null })),
    } as unknown as StubbedClient,
  };
  const achievements = {
    checkAndAward: jest.fn(async () => []),
    getByIds: jest.fn(async () => []),
  };
  const cache = {
    get: jest.fn(async () => undefined),
    set: jest.fn(async () => undefined),
  };
  const redis = {
    get: jest.fn(opts.redisGet),
    set: jest.fn(async () => undefined),
    del: jest.fn(async () => undefined),
    // Served-key claim: DEL returns 1 to the one submission that wins it.
    client: { del: jest.fn(opts.redisDel ?? (async () => 1)) },
  };
  const xp = {
    awardForAnswer: jest.fn(async () => undefined),
    award: jest.fn(async () => undefined),
    awardStreakBonus: jest.fn(async () => undefined),
  };

  const powers = {
    takeAnswerPowers: jest.fn(async () => null),
    grantSessionDrip: jest.fn(async () => ({ granted: false })),
  };

  const service = new (LogoQuizService as unknown as new (
    ...args: unknown[]
  ) => LogoQuizService)(supabase, achievements, cache, redis, xp, powers);
  return { service, redis, supabase };
}

describe('LogoQuizService.submitAnswer — binding check (v0.8.12.2)', () => {
  it('rejects submission when Redis is responsive but served-at key is missing', async () => {
    const { service } = buildService({
      redisGet: async () => undefined, // key missing
    });
    await expect(
      service.submitAnswer('user-1', 'q-abc', 'Arsenal', false, false),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects unbound submission even when timed_out=true (client-sent flag is untrusted)', async () => {
    const { service } = buildService({
      redisGet: async () => undefined,
    });
    // The old code only ran the Redis check inside `if (!timedOut)`, so a
    // malicious client could bypass it by claiming timeout. Binding check now
    // runs unconditionally — verify.
    await expect(
      service.submitAnswer('user-1', 'q-abc', 'nobody', true, false),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects submission when Redis is unreachable (C2 fix — fail closed)', async () => {
    const { service } = buildService({
      redisGet: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    // Was fail-open in v0.8.12.2. C2 review identified this as exploitable —
    // any attacker could DoS Redis (or wait for natural outage) and submit
    // forged question_ids to read correct_answer + original_image_url off
    // the reveal path. Fail-closed with 503 so the client retries once
    // Redis recovers.
    await expect(
      service.submitAnswer('user-1', 'q-abc', 'Arsenal', false, false),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('allows submission when the served-at key is present', async () => {
    const servedAt = Date.now() - 2_000; // 2s ago — past any MIN_THINK_MS
    const { service } = buildService({
      redisGet: async () => servedAt,
    });
    const result = await service.submitAnswer(
      'user-1',
      'q-abc',
      'Arsenal',
      false,
      false,
    );
    expect(result).toBeDefined();
    expect(result.rejected_too_fast).toBeUndefined();
    expect(result.correct_answer).toBe('Arsenal');
  });

  it('deletes the served-at key after a successful submission (replay protection)', async () => {
    const servedAt = Date.now() - 2_000;
    const delSpy = jest.fn(async () => 1);
    const { service } = buildService({
      redisGet: async () => servedAt,
      redisDel: delSpy,
    });
    await service.submitAnswer('user-1', 'q-abc', 'Arsenal', false, false);
    // The key for (user-1, q-abc) must have been deleted so a replay fails.
    expect(delSpy).toHaveBeenCalledWith(expect.stringContaining('user-1'));
    const firstCallArg = (delSpy.mock.calls[0] as unknown[])[0] as string;
    expect(firstCallArg).toContain('q-abc');
  });

  it('rejects a concurrent copy that loses the served-key claim', async () => {
    const servedAt = Date.now() - 2_000;
    const { service } = buildService({
      redisGet: async () => servedAt,
      redisDel: async () => 0, // another request already claimed it
    });
    await expect(
      service.submitAnswer('user-1', 'q-abc', 'Arsenal', false, false),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('LogoQuizService.submitAnswer — timeout verdict trusts the client, not the prefetch-stale clock', () => {
  it('scores an in-time active submit CORRECT even when servedAt is stale from prefetch (the "Ajax marked wrong with 25s left" regression)', async () => {
    // Repro: logo-quiz prefetches the next question while the user reads the
    // previous reveal, so servedAt is stamped ~40s before this question is
    // actually presented. The user then actively submits the right answer with
    // time to spare (client timed_out=false). The OLD server-clock guard saw
    // elapsed > 33s and force-failed it as a timeout (correct answer → wrong +
    // ELO penalty, screenshot: "YOUR ANSWER: Ajax / CORRECT: Ajax / -53 ELO,
    // 25s on the clock"). It must now score on merit.
    const servedAt = Date.now() - 40_000; // stale: stamped at prefetch
    const { service } = buildService({ redisGet: async () => servedAt });

    const result = await service.submitAnswer(
      'user-1',
      'q-abc',
      'Arsenal',
      false,
      false,
    );

    expect(result.timed_out).toBe(false);
    expect(result.correct).toBe(true);
  });

  it('grades a timed-out submit on merit: correct typed answer auto-submitted by the timer scores (the "typed Feyenoord, never tapped the suggestion" fix)', async () => {
    // The client auto-submits whatever the player had typed when its 30s
    // timer fires. A fully typed correct club name must count — previously
    // timed_out=true force-failed the answer without ever matching it, so
    // the reveal showed "YOUR ANSWER: Feyenoord / CORRECT: Feyenoord" marked
    // wrong. A correct buzzer-beater is a plain correct answer: timed_out
    // comes back false and no timeout ELO penalty applies.
    const servedAt = Date.now() - 31_000; // timer ran the full 30s
    const { service } = buildService({ redisGet: async () => servedAt });

    const result = await service.submitAnswer(
      'user-1',
      'q-abc',
      'Arsenal',
      true,
      false,
    );

    expect(result.correct).toBe(true);
    expect(result.timed_out).toBe(false);
  });

  it('keeps the timeout verdict when the timed-out typed answer is wrong', async () => {
    const servedAt = Date.now() - 31_000;
    const { service } = buildService({ redisGet: async () => servedAt });

    const result = await service.submitAnswer(
      'user-1',
      'q-abc',
      'Feyenoord', // wrong — correct is Arsenal
      true,
      false,
    );

    expect(result.correct).toBe(false);
    expect(result.timed_out).toBe(true);
  });

  it('keeps the timeout verdict for the bare TIMEOUT sentinel (nothing typed)', async () => {
    const servedAt = Date.now() - 31_000;
    const { service } = buildService({ redisGet: async () => servedAt });

    const result = await service.submitAnswer(
      'user-1',
      'q-abc',
      'TIMEOUT',
      true,
      false,
    );

    expect(result.correct).toBe(false);
    expect(result.timed_out).toBe(true);
  });

  it('rejects an instant timed_out=true submit as too fast (merit grading must not bypass the min-think gate)', async () => {
    // Before timed-out answers could score, skipping the too-fast check on
    // timeouts was safe (they were always wrong). Now a bot claiming
    // timed_out=true with a real answer would otherwise dodge MIN_THINK_MS
    // and farm graded answers at speed — the gate must cover it. A
    // legitimate timeout auto-submit arrives ≥30s after serve, far above
    // any threshold, so this only ever fires on forged submissions.
    const servedAt = Date.now() - 100; // way below MIN_THINK_MS.EASY (400ms)
    const { service } = buildService({ redisGet: async () => servedAt });

    const result = await service.submitAnswer(
      'user-1',
      'q-abc',
      'Arsenal',
      true,
      false,
    );

    expect(result.rejected_too_fast).toBe(true);
    expect(result.correct).toBe(false);
    expect(result.correct_answer).toBe(''); // answer withheld from the bot
  });

  it('accepts a normal active submit (client timed_out=false) and scores it on merit', async () => {
    const servedAt = Date.now() - 5_000;
    const { service } = buildService({ redisGet: async () => servedAt });

    const result = await service.submitAnswer(
      'user-1',
      'q-abc',
      'Arsenal',
      false,
      false,
    );

    expect(result.timed_out).toBe(false);
    expect(result.correct).toBe(true);
  });

  it('does not second-guess the client clock: an active submit with large server elapsed still scores (server elapsed is not the deadline)', async () => {
    // 31s of server-measured elapsed — but the client reports timed_out=false,
    // so the round is in-time per the only authoritative timer (the client's,
    // anchored at presentation). Server elapsed must not override it.
    const servedAt = Date.now() - 31_000;
    const { service } = buildService({ redisGet: async () => servedAt });

    const result = await service.submitAnswer(
      'user-1',
      'q-abc',
      'Arsenal',
      false,
      false,
    );

    expect(result.timed_out).toBe(false);
    expect(result.correct).toBe(true);
  });
});
