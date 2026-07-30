import { ServiceUnavailableException } from '@nestjs/common';
import { LogoQuizService } from './logo-quiz.service';
import type { LogoQuestion, LogoShowcaseEntry } from './logo-quiz.types';

/**
 * Tests for isEffectivelyTimedOut — the timeout verdict that drives
 * `correct = !effectiveTimedOut && fuzzyMatch(...)` in submitAnswer.
 *
 * Why this exists: logo-quiz PREFETCHES the next question while the user reads
 * the previous reveal, so the server's served-at timestamp is set at prefetch
 * time, not when the question is presented. `Date.now() - servedAt` therefore
 * overstates think time, and a prior server-clock guard mis-scored legitimate
 * in-time answers as timeouts (a correct "Ajax" submitted with 25s still on the
 * client timer was marked wrong + ELO penalty). The verdict must instead come
 * from the CLIENT's `timed_out` flag — its 30s timer starts at presentation and
 * is the only accurate deadline signal — plus the explicit 'TIMEOUT' sentinel.
 * Server elapsed time is intentionally NOT an input.
 */
describe('LogoQuizService.isEffectivelyTimedOut (trusts client flag, not the prefetch-stale server clock)', () => {
  const isTimedOut = (answer: string, clientTimedOut: boolean): boolean =>
    (
      LogoQuizService as unknown as {
        isEffectivelyTimedOut(answer: string, clientTimedOut: boolean): boolean;
      }
    ).isEffectivelyTimedOut(answer, clientTimedOut);

  it('is NOT timed out for an active submit (client timed_out=false) — even though server elapsed is irrelevant here', () => {
    // The user submitted in time per their own 30s timer → validate the answer.
    expect(isTimedOut('Ajax', false)).toBe(false);
  });

  it('is timed out when the client reports its 30s timer fired (timed_out=true)', () => {
    expect(isTimedOut('Ajax', true)).toBe(true);
  });

  it('treats the explicit TIMEOUT sentinel as a timeout (no answer was typed), regardless of the flag', () => {
    // sentinel → effectiveTimedOut=true → the too-fast guard is also skipped.
    expect(isTimedOut('TIMEOUT', false)).toBe(true);
  });
});

/**
 * Regression tests for the anti-cheat leak hardening (feat/anti-cheat-answer-hardening).
 *
 * The GET /api/logo-quiz/question response MUST NOT contain team_name, slug,
 * league, country, or original_image_url — any of these would let a cheater
 * read the answer off the wire. toPublicQuestion is the single chokepoint
 * that enforces this; if a future edit re-adds a sensitive field, these
 * tests should fail.
 */
describe('LogoQuizService.toPublicQuestion (leak regression)', () => {
  const makeFullQuestion = (): LogoQuestion => ({
    id: 'q-123',
    team_name: 'Arsenal',
    slug: 'arsenal-fc',
    league: 'Premier League',
    country: 'England',
    difficulty: 'EASY',
    image_url: 'https://cdn/obscured.png',
    original_image_url: 'https://cdn/original.png',
  });

  /**
   * Construct a bare instance that bypasses Nest DI — we only need to call
   * the private method via the `any` cast. Dependencies are never touched.
   */
  const getService = () =>
    new (LogoQuizService as unknown as new (...args: unknown[]) => unknown)(
      null,
      null,
      null,
      null,
      null,
      null,
    ) as unknown as {
      toPublicQuestion(
        full: LogoQuestion,
        questionElo?: number,
      ): Record<string, unknown>;
    };

  it('does not expose team_name', () => {
    const out = getService().toPublicQuestion(makeFullQuestion());
    expect(out).not.toHaveProperty('team_name');
  });

  it('does not expose original_image_url (the unobscured logo)', () => {
    const out = getService().toPublicQuestion(makeFullQuestion());
    expect(out).not.toHaveProperty('original_image_url');
  });

  it('does not expose slug / league / country (answer-narrowing metadata)', () => {
    const out = getService().toPublicQuestion(makeFullQuestion());
    expect(out).not.toHaveProperty('slug');
    expect(out).not.toHaveProperty('league');
    expect(out).not.toHaveProperty('country');
  });

  it('preserves id, difficulty, image_url (safe fields)', () => {
    const out = getService().toPublicQuestion(makeFullQuestion());
    expect(out).toEqual({
      id: 'q-123',
      difficulty: 'EASY',
      image_url: 'https://cdn/obscured.png',
    });
  });

  it('propagates question_elo when provided', () => {
    const out = getService().toPublicQuestion(makeFullQuestion(), 1550);
    expect(out).toHaveProperty('question_elo', 1550);
  });

  it('omits question_elo when not provided (instead of setting undefined)', () => {
    const out = getService().toPublicQuestion(makeFullQuestion());
    expect(Object.keys(out)).not.toContain('question_elo');
  });
});

/**
 * Tests for getTeamLogos — surfaces the name→un-obscured-crest map used by
 * non-LogoQuiz consumers (e.g. the GUESS_SCORE match-meta card in 2-player).
 *
 * Critical invariants:
 *  - Uses meta.original_image_url (NOT the obscured `image_url` shown during play)
 *  - Falls back to the top-level image_url only when original_image_url is absent
 *  - Deduplicates by display name (prevents 2× the same team in the map)
 *  - Returns the cached payload when present, skipping the DB hit entirely
 *  - Writes the computed payload to cache with the configured TTL
 *  - Paginates through the pool (handles pools >1000 rows)
 */
describe('LogoQuizService.getTeamLogos', () => {
  type CacheCalls = { get: jest.Mock; set: jest.Mock; del: jest.Mock };
  type SbCalls = { range: jest.Mock };

  const buildService = (
    overrides: {
      cached?: Array<{ name: string; image_url: string }> | null;
      pages?: Array<Array<Record<string, unknown>>>;
    } = {},
  ) => {
    const cacheGet = jest.fn().mockResolvedValue(overrides.cached ?? null);
    const cacheSet = jest.fn().mockResolvedValue(undefined);
    const cacheDel = jest.fn().mockResolvedValue(undefined);

    const pages = overrides.pages ?? [[]];
    let pageIdx = 0;
    const rangeMock = jest.fn().mockImplementation(() => {
      const data = pages[pageIdx] ?? [];
      pageIdx += 1;
      return Promise.resolve({ data });
    });

    const supabaseClient = {
      from: () => ({
        select: () => ({
          eq: () => ({ range: rangeMock }),
        }),
      }),
    };

    const svc = new (LogoQuizService as unknown as new (
      ...args: unknown[]
    ) => unknown)(
      { client: supabaseClient }, // supabaseService
      null, // eloService
      null, // achievementsService
      { get: cacheGet, set: cacheSet, del: cacheDel }, // cacheService
      null, // redisService
      null, // xpService
    ) as unknown as LogoQuizService;

    return {
      svc,
      cache: { get: cacheGet, set: cacheSet, del: cacheDel } as CacheCalls,
      sb: { range: rangeMock } as SbCalls,
    };
  };

  it('returns the cached payload without hitting Supabase when cache is warm', async () => {
    const cached = [{ name: 'Arsenal', image_url: 'https://cdn/arsenal.png' }];
    const { svc, sb } = buildService({ cached });

    const out = await svc.getTeamLogos();

    expect(out).toBe(cached);
    expect(sb.range).not.toHaveBeenCalled();
  });

  it('prefers meta.original_image_url over the top-level (obscured) image_url', async () => {
    const { svc } = buildService({
      pages: [
        [
          {
            image_url: 'https://cdn/obscured.png',
            correct_answer: 'Arsenal',
            meta: { original_image_url: 'https://cdn/arsenal-original.png' },
          },
        ],
      ],
    });

    const out = await svc.getTeamLogos();

    expect(out).toEqual([
      { name: 'Arsenal', image_url: 'https://cdn/arsenal-original.png' },
    ]);
  });

  it('falls back to the top-level image_url when meta.original_image_url is absent', async () => {
    const { svc } = buildService({
      pages: [
        [
          {
            image_url: 'https://cdn/top.png',
            correct_answer: 'Chelsea',
            meta: {},
          },
        ],
      ],
    });

    const out = await svc.getTeamLogos();

    expect(out).toEqual([
      { name: 'Chelsea', image_url: 'https://cdn/top.png' },
    ]);
  });

  it('deduplicates by display name — first occurrence wins', async () => {
    const { svc } = buildService({
      pages: [
        [
          {
            image_url: '',
            correct_answer: 'Real Madrid',
            meta: { original_image_url: 'https://cdn/real-1.png' },
          },
          {
            image_url: '',
            correct_answer: 'Real Madrid',
            meta: { original_image_url: 'https://cdn/real-2.png' },
          },
        ],
      ],
    });

    const out = await svc.getTeamLogos();

    expect(out).toHaveLength(1);
    expect(out[0]).toEqual({
      name: 'Real Madrid',
      image_url: 'https://cdn/real-1.png',
    });
  });

  it('drops rows with no usable name or URL (instead of emitting empty entries)', async () => {
    const { svc } = buildService({
      pages: [
        [
          {
            image_url: '',
            correct_answer: '',
            meta: { original_image_url: 'https://cdn/x.png' },
          },
          {
            image_url: '',
            correct_answer: 'Liverpool',
            meta: { original_image_url: '' },
          },
          {
            image_url: '',
            correct_answer: 'Liverpool',
            meta: { original_image_url: 'https://cdn/liverpool.png' },
          },
        ],
      ],
    });

    const out = await svc.getTeamLogos();

    expect(out).toEqual([
      { name: 'Liverpool', image_url: 'https://cdn/liverpool.png' },
    ]);
  });

  it('returns entries sorted alphabetically by display name', async () => {
    const { svc } = buildService({
      pages: [
        [
          {
            image_url: '',
            correct_answer: 'Manchester United',
            meta: { original_image_url: 'https://cdn/m.png' },
          },
          {
            image_url: '',
            correct_answer: 'Arsenal',
            meta: { original_image_url: 'https://cdn/a.png' },
          },
          {
            image_url: '',
            correct_answer: 'Chelsea',
            meta: { original_image_url: 'https://cdn/c.png' },
          },
        ],
      ],
    });

    const out = await svc.getTeamLogos();

    expect(out.map((r) => r.name)).toEqual([
      'Arsenal',
      'Chelsea',
      'Manchester United',
    ]);
  });

  it('paginates through the pool when more than one page is available', async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({
      image_url: '',
      correct_answer: `Team ${i.toString().padStart(4, '0')}`,
      meta: { original_image_url: `https://cdn/${i}.png` },
    }));
    const page2 = [
      {
        image_url: '',
        correct_answer: 'Team Last',
        meta: { original_image_url: 'https://cdn/last.png' },
      },
    ];
    const { svc, sb } = buildService({ pages: [page1, page2] });

    const out = await svc.getTeamLogos();

    expect(sb.range).toHaveBeenCalledTimes(2);
    expect(out).toHaveLength(1001);
    expect(out[out.length - 1]).toEqual({
      name: 'Team Last',
      image_url: 'https://cdn/last.png',
    });
  });

  it('writes the computed payload to cache with the configured TTL', async () => {
    const { svc, cache } = buildService({
      pages: [
        [
          {
            image_url: '',
            correct_answer: 'Arsenal',
            meta: { original_image_url: 'https://cdn/a.png' },
          },
        ],
      ],
    });

    await svc.getTeamLogos();

    expect(cache.set).toHaveBeenCalledTimes(1);
    const [key, payload, ttl] = cache.set.mock.calls[0];
    expect(key).toBe('logo:team_logos');
    expect(payload).toEqual([
      { name: 'Arsenal', image_url: 'https://cdn/a.png' },
    ]);
    expect(ttl).toBe(3600);
  });
});

/**
 * Tests for invalidateTeamNamesCache — must purge ALL list caches that
 * derive from the LOGO_QUIZ pool, otherwise a fresh seed of new teams
 * stays hidden behind stale caches for up to 1h.
 */
describe('LogoQuizService.invalidateTeamNamesCache', () => {
  const buildService = () => {
    const cacheDel = jest.fn().mockResolvedValue(undefined);
    const svc = new (LogoQuizService as unknown as new (
      ...args: unknown[]
    ) => unknown)(
      null,
      null,
      null,
      { get: jest.fn(), set: jest.fn(), del: cacheDel },
      null,
      null,
    ) as unknown as LogoQuizService;
    return { svc, del: cacheDel };
  };

  it('purges the team-names, anon-pool, AND team-logos caches', async () => {
    const { svc, del } = buildService();

    await svc.invalidateTeamNamesCache();

    const keys = del.mock.calls.map((c) => c[0]);
    expect(keys).toEqual(
      expect.arrayContaining([
        'logo:team_names',
        'logo:anon_pool',
        'logo:team_logos',
      ]),
    );
  });
});

/**
 * Tests for purchaseBonusLogos — the Points-purchased unlock that bumps
 * logo_bonus_count AND returns the newly-unlocked logos for the one-shot
 * unranked showcase (Monetization v2 Phase 3; replaced the client-trust
 * rewarded grant).
 *
 * The atomic spend+band computation lives in the purchase_bonus_logos RPC
 * (SQL); these tests pin the service's mapping contract: jsonb
 * { success, bonus_logos, unlocked, remaining_points } →
 * { bonus_logos, pool_size, remaining_points, unlocked_logos }, the empty-band
 * (cap) case, the insufficient-points 409, and the error path. They also
 * assert p_base_pool_size is forwarded so the SQL rank offset stays in sync
 * with FREE_LOGO_POOL_SIZE.
 */
describe('LogoQuizService.purchaseBonusLogos (Points-purchased showcase unlock)', () => {
  const buildService = (rpc: jest.Mock) => {
    const supabaseClient = { rpc };
    return new (LogoQuizService as unknown as new (
      ...args: unknown[]
    ) => unknown)(
      { client: supabaseClient }, // supabaseService
      null, // eloService
      null, // achievementsService
      null, // cacheService
      null, // redisService
      null, // xpService
    ) as unknown as LogoQuizService;
  };

  const sampleEntry = (id: string): LogoShowcaseEntry => ({
    id,
    difficulty: 'EASY',
    correct_answer: 'Sample FC',
    image_url: `/logos/${id}.png`,
    hard_image_url: `/logos/${id}-hard.png`,
    original_image_url: `/logos/${id}-orig.png`,
    league: 'Premier League',
    country: 'England',
    slug: id,
  });

  it('maps the RPC jsonb onto the purchase result and forwards cost, request id, and base pool size', async () => {
    const unlocked = [sampleEntry('club-101'), sampleEntry('club-102')];
    const rpc = jest.fn().mockResolvedValue({
      data: {
        success: true,
        bonus_logos: 20,
        remaining_points: 35,
        unlocked,
      },
      error: null,
    });
    const svc = buildService(rpc);

    const out = await svc.purchaseBonusLogos('user-1', 'req-abc-123');

    expect(out.bonus_logos).toBe(20);
    expect(out.pool_size).toBe(120); // FREE_LOGO_POOL_SIZE (100) + bonus
    expect(out.remaining_points).toBe(35);
    expect(out.unlocked_logos).toEqual(unlocked);
    expect(rpc).toHaveBeenCalledWith(
      'purchase_bonus_logos',
      expect.objectContaining({
        p_user_id: 'user-1',
        p_request_id: 'req-abc-123',
        p_points_cost: 20,
        p_base_pool_size: 100,
      }),
    );
  });

  it('returns an empty unlocked_logos array when the band is empty (cap reached)', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: { success: true, bonus_logos: 1000, unlocked: [] },
      error: null,
    });
    const svc = buildService(rpc);

    const out = await svc.purchaseBonusLogos('user-1', 'req-1');

    expect(out.unlocked_logos).toEqual([]);
    expect(out.bonus_logos).toBe(1000);
  });

  it('defaults unlocked_logos to [] when the RPC omits the `unlocked` key (idempotent replay)', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: { success: true, idempotent: true, bonus_logos: 10 },
      error: null,
    });
    const svc = buildService(rpc);

    const out = await svc.purchaseBonusLogos('user-1', 'req-1');

    expect(out.unlocked_logos).toEqual([]);
    expect(out.pool_size).toBe(110);
  });

  it('throws 409 with available/required when the spend is refused (insufficient_points)', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: {
        success: false,
        error: 'insufficient_points',
        available: 5,
        required: 20,
      },
      error: null,
    });
    const svc = buildService(rpc);

    await expect(
      svc.purchaseBonusLogos('user-1', 'req-1'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        error: 'insufficient_points',
        available: 5,
        required: 20,
      }),
    });
  });

  it('throws ServiceUnavailableException when the RPC returns an error', async () => {
    const rpc = jest
      .fn()
      .mockResolvedValue({ data: null, error: { message: 'boom' } });
    const svc = buildService(rpc);

    await expect(
      svc.purchaseBonusLogos('user-1', 'req-1'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
