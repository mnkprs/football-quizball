/**
 * Leaderboard service-level unit tests.
 *
 * NOTE: There is no separate LeaderboardService class. The leaderboard logic
 * lives in SupabaseService. This spec exercises those methods as the
 * leaderboard unit — it is placed here (next to the controller) to satisfy
 * the coverage plan path while keeping the subject clear.
 *
 * Design constraints surfaced by this audit:
 *   - Solo/logoQuiz/logoQuizHardcore leaderboards sort via Postgres ORDER BY
 *     {elo} DESC only. There is NO JS-side secondary sort key. Two users with
 *     identical ELO receive Postgres-implementation-defined ordering.
 *     This spec documents the absence of a tiebreak, not a tiebreak contract.
 *   - "Pagination" is limit-only (no offset, no cursor). LIMIT=10 is baked
 *     into the controller; the service accepts any limit and forwards it.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { SupabaseService } from '../supabase/supabase.service';
import { RedisService } from '../redis/redis.service';

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

function buildConfigStub() {
  return {
    get: jest.fn((key: string) => {
      if (key === 'SUPABASE_URL') return 'http://localhost:54321';
      if (key === 'SUPABASE_SERVICE_ROLE_KEY') return 'stub-key';
      return undefined;
    }),
  } as Partial<ConfigService>;
}

/**
 * Build a redis stub.
 * - No argument (or `undefined`) → cache miss (returns undefined, matching RedisService behavior).
 * - Pass any non-undefined value → cache hit (returns that value).
 */
function buildRedisStub(cachedValue: unknown = undefined) {
  return {
    get: jest.fn().mockResolvedValue(cachedValue),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
  };
}

// ---------------------------------------------------------------------------
// Query-chain builder
//
// getSoloRank uses:
//   const { count } = await this.client.from(...).select(...).gt(...)
// so the chain must be directly awaitable and resolve to { count }.
//
// getLeaderboard uses:
//   const { data } = await this.client.from(...).select(...).order(...).limit(...)
// so the chain resolves to { data }.
//
// We build a chainable mock where every method returns `this`, and the chain
// itself is thenable (implements .then() pointing at a resolved promise).
// ---------------------------------------------------------------------------

type FakeChain = Record<string, jest.Mock> & PromiseLike<unknown>;

function makeChain(resolvedValue: unknown): FakeChain {
  const p = Promise.resolve(resolvedValue);
  const chain: Record<string, jest.Mock> = {
    select:      jest.fn(),
    order:       jest.fn(),
    limit:       jest.fn(),
    gt:          jest.fn(),
    eq:          jest.fn(),
    // Public leaderboards filter `.not('leaderboard_consent_at','is',null)`
    // — the guideline 5.1.2 publication gate.
    not:         jest.fn(),
    maybeSingle: jest.fn().mockResolvedValue(resolvedValue),
    then:        jest.fn((onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
                   p.then(onFulfilled, onRejected)),
  };
  // Each chain method returns the same chain (fluent API)
  for (const key of ['select', 'order', 'limit', 'gt', 'eq', 'not']) {
    chain[key].mockReturnValue(chain);
  }
  return chain as FakeChain;
}

// ---------------------------------------------------------------------------
// Service builder
// ---------------------------------------------------------------------------

async function buildService(redisStub = buildRedisStub()) {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      SupabaseService,
      { provide: ConfigService, useValue: buildConfigStub() },
      { provide: RedisService, useValue: redisStub },
    ],
  }).compile();

  const service = module.get<SupabaseService>(SupabaseService);

  // Mock RPC for duel/blitz methods
  const rpcMock = jest.fn();
  (service.client as unknown as Record<string, unknown>).rpc = rpcMock;

  // Default .from() returns an empty chain. Individual tests override as needed.
  const defaultChain = makeChain({ data: [], count: 0 });
  const fromMock = jest.fn().mockReturnValue(defaultChain);
  (service.client as unknown as Record<string, unknown>).from = fromMock;

  return { service, rpcMock, fromMock, redisStub };
}

// ============================================================================
// PART 1 — Ranking math: getSoloRank
// ============================================================================

describe('SupabaseService — getSoloRank (leaderboard ranking math)', () => {
  it('returns rank 1 when no other user has a higher ELO (count = 0)', async () => {
    const { service } = await buildService();
    jest.spyOn(service, 'getProfile').mockResolvedValue({ id: 'u1', elo: 1500 } as any);

    // Chain resolves to { count: 0 } → rank = 0 + 1 = 1
    const chain = makeChain({ data: null, count: 0 });
    (service.client as unknown as Record<string, unknown>).from = jest.fn().mockReturnValue(chain);

    const rank = await service.getSoloRank('u1');
    expect(rank).toBe(1);
  });

  it('returns count + 1 when some users have higher ELO', async () => {
    const { service } = await buildService();
    jest.spyOn(service, 'getProfile').mockResolvedValue({ id: 'u2', elo: 1200 } as any);

    // 4 users have higher ELO → this user is #5
    const chain = makeChain({ data: null, count: 4 });
    (service.client as unknown as Record<string, unknown>).from = jest.fn().mockReturnValue(chain);

    const rank = await service.getSoloRank('u2');
    expect(rank).toBe(5);
  });

  it('uses knownElo to skip the getProfile call', async () => {
    const { service } = await buildService();
    const profileSpy = jest.spyOn(service, 'getProfile');

    const chain = makeChain({ data: null, count: 9 });
    (service.client as unknown as Record<string, unknown>).from = jest.fn().mockReturnValue(chain);

    const rank = await service.getSoloRank('u3', 1800);
    expect(profileSpy).not.toHaveBeenCalled();
    expect(rank).toBe(10);
  });

  it('returns cached rank without querying Supabase', async () => {
    // Redis returns a cached value (not undefined, not null)
    const redisStub = buildRedisStub(3);
    const { service, fromMock } = await buildService(redisStub);

    const rank = await service.getSoloRank('u4', 1000);
    expect(rank).toBe(3);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('returns null when profile not found and no knownElo provided', async () => {
    const { service } = await buildService();
    jest.spyOn(service, 'getProfile').mockResolvedValue(null);

    const rank = await service.getSoloRank('unknown-user');
    expect(rank).toBeNull();
  });
});

// ============================================================================
// PART 2 — Tiebreak characterization (no JS-side tiebreak)
// ============================================================================

describe('SupabaseService — tiebreak characterization (no JS-side secondary sort)', () => {
  /**
   * FINDING: The leaderboard sort is ORDER BY elo DESC (Postgres-side only).
   * Two users with identical ELO receive Postgres heap-order (undefined).
   * There is no secondary sort key (created_at, username, etc.) in the query.
   * This test documents the absence; do NOT add a tiebreak without a
   * corresponding DB migration adding a secondary sort column.
   */
  it('issues exactly one ORDER BY elo DESC call with no secondary sort key', async () => {
    const { service } = await buildService();

    // Capture the arguments passed to chain.order()
    const capturedOrderCalls: unknown[][] = [];
    const chain = makeChain({ data: [] });
    const originalOrder = chain.order;
    chain.order = jest.fn((...args: unknown[]) => {
      capturedOrderCalls.push(args);
      return originalOrder.call(chain, ...args);
    });
    (service.client as unknown as Record<string, unknown>).from = jest.fn().mockReturnValue(chain);

    await service.getLeaderboard(10);

    expect(capturedOrderCalls.length).toBe(1);
    expect(capturedOrderCalls[0][0]).toBe('elo');
    expect(capturedOrderCalls[0][1]).toEqual({ ascending: false });
  });
});

// ============================================================================
// PART 3 — Limit/pagination behavior
// ============================================================================

describe('SupabaseService — getLeaderboard limit (no offset/page pagination)', () => {
  it('forwards the limit argument to the Supabase chain', async () => {
    const { service } = await buildService();

    let capturedLimit: unknown;
    const chain = makeChain({ data: [] });
    const originalLimit = chain.limit;
    chain.limit = jest.fn((n: unknown) => {
      capturedLimit = n;
      return originalLimit.call(chain, n);
    });
    (service.client as unknown as Record<string, unknown>).from = jest.fn().mockReturnValue(chain);

    await service.getLeaderboard(10);
    expect(capturedLimit).toBe(10);
  });

  it('returns empty array when Supabase returns null data', async () => {
    const { service } = await buildService();

    const chain = makeChain({ data: null });
    (service.client as unknown as Record<string, unknown>).from = jest.fn().mockReturnValue(chain);

    const result = await service.getLeaderboard(10);
    expect(result).toEqual([]);
  });

  it('returns partial results (< limit) on last page', async () => {
    const { service } = await buildService();

    const partialEntries = [
      { id: 'u1', username: 'alice', elo: 1800, games_played: 5, questions_answered: 50, correct_answers: 35 },
      { id: 'u2', username: 'bob',   elo: 1750, games_played: 3, questions_answered: 30, correct_answers: 20 },
    ];
    const chain = makeChain({ data: partialEntries });
    (service.client as unknown as Record<string, unknown>).from = jest.fn().mockReturnValue(chain);

    const result = await service.getLeaderboard(10);
    expect(result).toHaveLength(2); // 2 < 10 — partial page
  });

  it('returns cached value on hit, does not query Supabase', async () => {
    const cachedEntries = [{ id: 'u1', username: 'cached', elo: 2000 }];
    const redisStub = buildRedisStub(cachedEntries);
    const { service, fromMock } = await buildService(redisStub);

    const result = await service.getLeaderboard(10);
    expect(result).toBe(cachedEntries);
    expect(fromMock).not.toHaveBeenCalled();
  });
});

// ============================================================================
// PART 4 — getLeaderboardEntryForUser (solo "me" row)
// ============================================================================

describe('SupabaseService — getLeaderboardEntryForUser', () => {
  it('returns null when profile does not exist', async () => {
    const { service } = await buildService();
    jest.spyOn(service, 'getProfile').mockResolvedValue(null);

    const result = await service.getLeaderboardEntryForUser('u-ghost');
    expect(result).toBeNull();
  });

  it('attaches the correct rank to the profile', async () => {
    const { service } = await buildService();
    const profile = { id: 'u1', username: 'tester', elo: 1600 } as any;
    jest.spyOn(service, 'getProfile').mockResolvedValue(profile);
    jest.spyOn(service, 'getSoloRank').mockResolvedValue(3);

    const result = await service.getLeaderboardEntryForUser('u1');
    expect(result!.rank).toBe(3);
  });

  it('falls back to rank 0 when getSoloRank returns null', async () => {
    const { service } = await buildService();
    const profile = { id: 'u2', username: 'newbie', elo: 1000 } as any;
    jest.spyOn(service, 'getProfile').mockResolvedValue(profile);
    jest.spyOn(service, 'getSoloRank').mockResolvedValue(null);

    const result = await service.getLeaderboardEntryForUser('u2');
    expect(result!.rank).toBe(0);
  });

  it('uses knownProfile to skip the getProfile call', async () => {
    const { service } = await buildService();
    const profileSpy = jest.spyOn(service, 'getProfile');
    const knownProfile = { id: 'u3', username: 'known', elo: 1700 } as any;
    jest.spyOn(service, 'getSoloRank').mockResolvedValue(2);

    await service.getLeaderboardEntryForUser('u3', knownProfile);
    expect(profileSpy).not.toHaveBeenCalled();
  });
});

// ============================================================================
// PART 5 — LogoQuiz exclusion: users with 0 games_played
//
// `getLogoQuizLeaderboardEntryForUser` reads profile data either from a
// passed-in knownProfile or from the DB (via .from().select().eq().maybeSingle()).
// When called with no knownProfile, the method reads from the DB chain.
// ============================================================================

describe('SupabaseService — getLogoQuizLeaderboardEntryForUser', () => {
  it('returns null for users with logo_quiz_games_played === 0 (DB path)', async () => {
    const { service } = await buildService();

    // Method reads profile from DB via maybeSingle()
    const chain = makeChain({
      data: { id: 'u1', username: 'newbie', logo_quiz_elo: 1000, logo_quiz_games_played: 0 },
    });
    (service.client as unknown as Record<string, unknown>).from = jest.fn().mockReturnValue(chain);

    const result = await service.getLogoQuizLeaderboardEntryForUser('u1');
    expect(result).toBeNull();
  });

  it('returns entry with rank for users who have at least 1 game played (DB path)', async () => {
    const { service } = await buildService();

    const chain = makeChain({
      data: { id: 'u2', username: 'logo_master', logo_quiz_elo: 1800, logo_quiz_games_played: 5 },
    });
    (service.client as unknown as Record<string, unknown>).from = jest.fn().mockReturnValue(chain);
    jest.spyOn(service, 'getLogoQuizRank').mockResolvedValue(2);

    const result = await service.getLogoQuizLeaderboardEntryForUser('u2');
    expect(result).not.toBeNull();
    expect(result!.rank).toBe(2);
  });

  it('returns null when DB returns a null profile row', async () => {
    const { service } = await buildService();

    const chain = makeChain({ data: null });
    (service.client as unknown as Record<string, unknown>).from = jest.fn().mockReturnValue(chain);

    const result = await service.getLogoQuizLeaderboardEntryForUser('u-ghost');
    expect(result).toBeNull();
  });

  it('uses knownProfile to bypass the DB fetch', async () => {
    const { service } = await buildService();
    const knownProfile = {
      id: 'u4', username: 'known',
      logo_quiz_elo: 1600,
      logo_quiz_games_played: 3,
    } as any;
    jest.spyOn(service, 'getLogoQuizRank').mockResolvedValue(5);
    const fromSpy = jest.spyOn(service.client as any, 'from');

    const result = await service.getLogoQuizLeaderboardEntryForUser('u4', knownProfile);
    expect(fromSpy).not.toHaveBeenCalled();
    expect(result!.rank).toBe(5);
  });
});

// ============================================================================
// PART 6 — Duel win%-ladder rank passthrough (migration 20260810000000):
// eligibility lives in the RPC — NULL means "< min games" and maps to the
// 0 = unranked sentinel; any non-null rank passes through, even at 0 wins.
// ============================================================================

describe('SupabaseService — getDuelLeaderboardEntryForUser win%-ladder rank', () => {
  it('passes the DB rank through for an eligible player even at 0 wins', async () => {
    const { service, rpcMock } = await buildService();
    jest.spyOn(service, 'getProfile').mockResolvedValue({ id: 'u1', username: 'loser' } as any);

    rpcMock
      .mockResolvedValueOnce({ data: [{ wins: 0, losses: 5, games_played: 5 }], error: null })
      .mockResolvedValueOnce({ data: 42, error: null }); // bottom of the ladder, but ranked

    const result = await service.getDuelLeaderboardEntryForUser('u1');
    expect(result).not.toBeNull();
    expect(result!.wins).toBe(0);
    expect(result!.rank).toBe(42);
  });

  it('maps a NULL rank (below the min-games bar) to the 0 = unranked sentinel', async () => {
    const { service, rpcMock } = await buildService();
    jest.spyOn(service, 'getProfile').mockResolvedValue({ id: 'u1', username: 'rookie' } as any);

    rpcMock
      .mockResolvedValueOnce({ data: [{ wins: 1, losses: 1, games_played: 2 }], error: null })
      .mockResolvedValueOnce({ data: null, error: null }); // RPC: ineligible → NULL

    const result = await service.getDuelLeaderboardEntryForUser('u1');
    expect(result).not.toBeNull();
    expect(result!.rank).toBe(0);
  });

  it('returns the DB rank for players with wins > 0', async () => {
    const { service, rpcMock } = await buildService();
    jest.spyOn(service, 'getProfile').mockResolvedValue({ id: 'u2', username: 'winner' } as any);

    rpcMock
      .mockResolvedValueOnce({ data: [{ wins: 7, losses: 2, games_played: 9 }], error: null })
      .mockResolvedValueOnce({ data: 4, error: null });

    const result = await service.getDuelLeaderboardEntryForUser('u2');
    expect(result!.rank).toBe(4);
  });

  it('returns null when user has never played a duel (games_played = 0)', async () => {
    const { service, rpcMock } = await buildService();
    jest.spyOn(service, 'getProfile').mockResolvedValue({ id: 'u3', username: 'new' } as any);

    rpcMock.mockResolvedValueOnce({ data: [{ wins: 0, losses: 0, games_played: 0 }], error: null });

    const result = await service.getDuelLeaderboardEntryForUser('u3');
    expect(result).toBeNull();
  });
});

// ============================================================================
// PART 4 — Leaderboard publication consent (App Store guideline 5.1.2)
//
// App Review rejected the app because scores could reach the PUBLIC leaderboard
// without a prior explicit opt-in. The consent checkbox in the username modal
// was client-side only and bypassable (the Android back button dismisses that
// modal), so the real gate has to live here: every public leaderboard query
// filters on `profiles.leaderboard_consent_at IS NOT NULL`.
//
// These tests pin that filter. Dropping it silently re-publishes unconsented
// profiles — the exact defect that was rejected.
// ============================================================================

describe('SupabaseService — public leaderboards require consent (guideline 5.1.2)', () => {
  it.each([
    ['getLeaderboard', (s: SupabaseService) => s.getLeaderboard(10)],
    ['getLogoQuizLeaderboard', (s: SupabaseService) => s.getLogoQuizLeaderboard(10)],
    [
      'getLogoQuizHardcoreLeaderboard',
      (s: SupabaseService) => s.getLogoQuizHardcoreLeaderboard(10),
    ],
  ])('%s filters on leaderboard_consent_at IS NOT NULL', async (_name, call) => {
    const { service } = await buildService();
    const chain = makeChain({ data: [], count: 0 });
    (service.client as unknown as Record<string, unknown>).from = jest
      .fn()
      .mockReturnValue(chain);

    await call(service);

    expect(chain.not).toHaveBeenCalledWith('leaderboard_consent_at', 'is', null);
  });
});
