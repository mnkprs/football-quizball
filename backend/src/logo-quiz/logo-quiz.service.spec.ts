import { LogoQuizService } from './logo-quiz.service';
import type { LogoQuestion } from './logo-quiz.types';

/**
 * Tests for isEffectivelyTimedOut — the RAW "did the clock run out?" verdict.
 * submitAnswer grades every non-sentinel answer on merit regardless of this
 * verdict (a correct typed buzzer-beater scores); the verdict only survives
 * into the result/ELO as `effectiveTimedOut = verdict && !correct`.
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
        'logo:anon_pool:300',
        'logo:team_logos',
      ]),
    );
  });
});

