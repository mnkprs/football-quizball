/**
 * Leaderboard service-level unit tests.
 *
 * NOTE: There is no separate LeaderboardService class. The leaderboard logic
 * lives in SupabaseService. This spec exercises those methods as the
 * leaderboard unit — it is placed here (next to the controller) to satisfy
 * the coverage plan path while keeping the subject clear.
 *
 * Design constraints surfaced by this audit:
 *   - Solo/logoQuiz/logoQuizHardcore leaderboards sort Postgres-side via
 *     ORDER BY {elo} DESC, id ASC — the id tie-break is deterministic and is
 *     mirrored by every personal-rank count (rank-parity invariant, 2026-08).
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
    setNX: jest.fn().mockResolvedValue(true),
    acquireLockToken: jest.fn().mockResolvedValue('stub-lock-token'),
    releaseLockToken: jest.fn().mockResolvedValue(true),
  };
}

/**
 * Key-aware in-memory redis stub for the stale-while-error contract tests —
 * the board cache reads/writes FOUR keys per board (fresh, lkg, refresh lock,
 * fail marker), so a single-value stub can't express "fresh miss but LKG hit".
 * TTLs are accepted and ignored; tests simulate expiry via `store.delete()`.
 */
function buildRedisMapStub(initial: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial));
  return {
    store,
    get: jest.fn(async (key: string) =>
      store.has(key) ? store.get(key) : undefined,
    ),
    set: jest.fn(async (key: string, value: unknown, _ttl?: number) => {
      store.set(key, value);
    }),
    del: jest.fn(async (key: string) => {
      store.delete(key);
    }),
    setNX: jest.fn(async (key: string, value: unknown, _ttl: number) => {
      if (store.has(key)) return false;
      store.set(key, value);
      return true;
    }),
    acquireLockToken: jest.fn(async (key: string, _ttl: number) => {
      if (store.has(key)) return null;
      const token = `tok-${Math.random().toString(36).slice(2)}`;
      store.set(key, token);
      return token;
    }),
    releaseLockToken: jest.fn(async (key: string, token: string) => {
      if (store.get(key) !== token) return false;
      store.delete(key);
      return true;
    }),
  };
}

type RedisStub =
  | ReturnType<typeof buildRedisStub>
  | ReturnType<typeof buildRedisMapStub>;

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
    // — the guideline 5.1.2 publication gate. Rank counts additionally use
    // `.or(...)` for the tie-aware "players ahead of me" condition.
    not:         jest.fn(),
    or:          jest.fn(),
    maybeSingle: jest.fn().mockResolvedValue(resolvedValue),
    then:        jest.fn((onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
                   p.then(onFulfilled, onRejected)),
  };
  // Each chain method returns the same chain (fluent API)
  for (const key of ['select', 'order', 'limit', 'gt', 'eq', 'not', 'or']) {
    chain[key].mockReturnValue(chain);
  }
  return chain as FakeChain;
}

// ---------------------------------------------------------------------------
// Service builder
// ---------------------------------------------------------------------------

async function buildService(redisStub: RedisStub = buildRedisStub()) {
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
// PART 2 — Tiebreak characterization (deterministic Postgres-side tiebreak)
// ============================================================================

describe('SupabaseService — tiebreak characterization (deterministic id ASC)', () => {
  /**
   * The board sorts ORDER BY elo DESC, id ASC — identical-ELO players get a
   * stable, deterministic order, and the personal-rank counts mirror the
   * same tie-break (rank-parity invariant). If this ordering changes, change
   * the rank-count `.or(...)` conditions with it.
   */
  it('orders by elo DESC with the deterministic id ASC secondary key', async () => {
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

    expect(capturedOrderCalls).toEqual([
      ['elo', { ascending: false }],
      ['id', { ascending: true }],
    ]);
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

// ============================================================================
// PART 8 — Stale-while-error + request coalescing (PR #365 finding 2, half 2)
//
// Contract encoded here:
//   fresh hit                       → no DB call
//   miss + refresh lock won         → ONE DB call, fresh AND lkg tiers written
//   miss + lock lost + LKG present  → LKG served, no DB call
//   miss + lock lost + no LKG       → query anyway (cold-start correctness)
//   query error                     → throw + fail marker set + NOTHING cached
//   backoff (marker) + LKG          → LKG served, no DB call
//   backoff (marker) + no LKG       → remembered failure rethrown, no DB call
//   marker expired                  → retry allowed
//   concurrent failures             → error logged once (NX marker = dedupe)
// ============================================================================

// Key scheme under test (getLeaderboard, limit 10):
const FRESH_KEY = 'leaderboard:solo:10';
const LKG_KEY = 'leaderboard:lkg:solo:10';
const LOCK_KEY = 'leaderboard:refresh:solo:10';
const FAIL_KEY = 'leaderboard:fail:solo:10';

function spyOnLoggerError(service: SupabaseService) {
  const logger = (service as unknown as { logger: { error: () => void } })
    .logger;
  return jest.spyOn(logger, 'error').mockImplementation(() => undefined);
}

describe('SupabaseService — leaderboard stale-while-error + coalescing (direct select)', () => {
  it('serves a fresh hit without touching the DB or the refresh lock', async () => {
    const entries = [{ id: 'u1', username: 'alice', elo: 1800 }];
    const redis = buildRedisMapStub({ [FRESH_KEY]: entries });
    const { service, fromMock } = await buildService(redis);

    const result = await service.getLeaderboard(10);

    expect(result).toBe(entries);
    expect(fromMock).not.toHaveBeenCalled();
    expect(redis.acquireLockToken).not.toHaveBeenCalled();
  });

  it('on a miss the lock winner queries once and writes BOTH cache tiers, then releases its token', async () => {
    const rows = [{ id: 'u1', username: 'alice', elo: 1800 }];
    const redis = buildRedisMapStub();
    const { service } = await buildService(redis);
    const fromMock = jest.fn().mockReturnValue(makeChain({ data: rows }));
    (service.client as unknown as Record<string, unknown>).from = fromMock;

    const result = await service.getLeaderboard(10);

    expect(result).toEqual(rows);
    expect(fromMock).toHaveBeenCalledTimes(1);
    expect(redis.acquireLockToken).toHaveBeenCalledWith(LOCK_KEY, 10);
    expect(redis.set).toHaveBeenCalledWith(FRESH_KEY, rows, 60);
    expect(redis.set).toHaveBeenCalledWith(LKG_KEY, rows, 24 * 60 * 60);
    // Fenced release: the exact token that was acquired, and the lock is gone.
    const token = (await redis.acquireLockToken.mock.results[0]
      .value) as string;
    expect(redis.releaseLockToken).toHaveBeenCalledWith(LOCK_KEY, token);
    expect(redis.store.has(LOCK_KEY)).toBe(false);
  });

  it('a lock loser serves the last-known-good value without a DB call and leaves the foreign lock alone', async () => {
    const lkgRows = [{ id: 'u9', username: 'stale-but-real', elo: 1500 }];
    const redis = buildRedisMapStub({
      [LOCK_KEY]: 'someone-elses-token',
      [LKG_KEY]: lkgRows,
    });
    const { service, fromMock } = await buildService(redis);

    const result = await service.getLeaderboard(10);

    expect(result).toBe(lkgRows);
    expect(fromMock).not.toHaveBeenCalled();
    expect(redis.releaseLockToken).not.toHaveBeenCalled();
    expect(redis.store.get(LOCK_KEY)).toBe('someone-elses-token');
  });

  it('a lock loser with NO last-known-good value queries anyway (cold-start correctness beats coalescing)', async () => {
    const rows = [{ id: 'u1', username: 'alice', elo: 1800 }];
    const redis = buildRedisMapStub({ [LOCK_KEY]: 'someone-elses-token' });
    const { service } = await buildService(redis);
    const fromMock = jest.fn().mockReturnValue(makeChain({ data: rows }));
    (service.client as unknown as Record<string, unknown>).from = fromMock;

    const result = await service.getLeaderboard(10);

    expect(result).toEqual(rows);
    expect(fromMock).toHaveBeenCalledTimes(1);
    // The successful fallthrough still repairs both tiers…
    expect(redis.store.get(FRESH_KEY)).toEqual(rows);
    expect(redis.store.get(LKG_KEY)).toEqual(rows);
    // …and never releases a lock it does not own.
    expect(redis.store.get(LOCK_KEY)).toBe('someone-elses-token');
  });

  it('a query error throws, arms the failure marker, caches NOTHING as fresh, logs once, and still releases the lock', async () => {
    const redis = buildRedisMapStub();
    const { service } = await buildService(redis);
    const fromMock = jest
      .fn()
      .mockReturnValue(
        makeChain({ data: null, error: { message: 'consent column missing' } }),
      );
    (service.client as unknown as Record<string, unknown>).from = fromMock;
    const loggerSpy = spyOnLoggerError(service);

    await expect(service.getLeaderboard(10)).rejects.toThrow(
      'getLeaderboard failed: consent column missing',
    );

    expect(redis.store.get(FAIL_KEY)).toBe(
      'getLeaderboard failed: consent column missing',
    );
    // Never-cache-an-error invariant: no fresh entry, no LKG overwrite.
    expect(redis.store.has(FRESH_KEY)).toBe(false);
    expect(redis.store.has(LKG_KEY)).toBe(false);
    expect(loggerSpy).toHaveBeenCalledTimes(1);
    expect(redis.store.has(LOCK_KEY)).toBe(false); // released despite the throw
  });

  it('during backoff a caller is served the LKG value without a DB call or lock traffic', async () => {
    const lkgRows = [{ id: 'u9', username: 'stale-but-real', elo: 1500 }];
    const redis = buildRedisMapStub({
      [FAIL_KEY]: 'getLeaderboard failed: boom',
      [LKG_KEY]: lkgRows,
    });
    const { service, fromMock } = await buildService(redis);

    const result = await service.getLeaderboard(10);

    expect(result).toBe(lkgRows);
    expect(fromMock).not.toHaveBeenCalled();
    expect(redis.acquireLockToken).not.toHaveBeenCalled();
  });

  it('during backoff with NO LKG the remembered failure is rethrown without a DB call', async () => {
    const redis = buildRedisMapStub({
      [FAIL_KEY]: 'getLeaderboard failed: boom',
    });
    const { service, fromMock } = await buildService(redis);

    await expect(service.getLeaderboard(10)).rejects.toThrow(
      'getLeaderboard failed: boom',
    );
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('after the failure marker expires the query is retried', async () => {
    const rows = [{ id: 'u1', username: 'alice', elo: 1800 }];
    const redis = buildRedisMapStub({
      [FAIL_KEY]: 'getLeaderboard failed: boom',
    });
    const { service } = await buildService(redis);
    const fromMock = jest.fn().mockReturnValue(makeChain({ data: rows }));
    (service.client as unknown as Record<string, unknown>).from = fromMock;

    await expect(service.getLeaderboard(10)).rejects.toThrow(); // still in backoff
    expect(fromMock).not.toHaveBeenCalled();

    redis.store.delete(FAIL_KEY); // TTL expiry

    const result = await service.getLeaderboard(10);
    expect(result).toEqual(rows);
    expect(fromMock).toHaveBeenCalledTimes(1);
  });

  it('concurrent failing callers produce exactly ONE error log (the NX marker write is the dedupe)', async () => {
    const redis = buildRedisMapStub();
    const { service } = await buildService(redis);
    // Fresh chain per call — both racers get their own failing query.
    const fromMock = jest.fn(() =>
      makeChain({ data: null, error: { message: 'db down' } }),
    );
    (service.client as unknown as Record<string, unknown>).from = fromMock;
    const loggerSpy = spyOnLoggerError(service);

    const settled = await Promise.allSettled([
      service.getLeaderboard(10),
      service.getLeaderboard(10),
    ]);

    expect(settled.map((s) => s.status)).toEqual(['rejected', 'rejected']);
    expect(redis.setNX).toHaveBeenCalledTimes(2); // both tried to arm the marker
    expect(loggerSpy).toHaveBeenCalledTimes(1); // only the first writer logged
  });
});

describe('SupabaseService — leaderboard stale-while-error (RPC board: getDuelLeaderboard)', () => {
  const DUEL_FRESH = 'leaderboard:duel:10';
  const DUEL_LKG = 'leaderboard:lkg:duel:10';
  const DUEL_FAIL = 'leaderboard:fail:duel:10';

  it('on a miss the lock winner runs the RPC once and writes both tiers under the duel keys', async () => {
    const rows = [{ user_id: 'u1', username: 'winner', wins: 9, losses: 1 }];
    const redis = buildRedisMapStub();
    const { service, rpcMock } = await buildService(redis);
    rpcMock.mockResolvedValue({ data: rows, error: null });

    const result = await service.getDuelLeaderboard(10);

    expect(result).toEqual(rows);
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock).toHaveBeenCalledWith('get_duel_leaderboard', {
      p_limit: 10,
    });
    expect(redis.store.get(DUEL_FRESH)).toEqual(rows);
    expect(redis.store.get(DUEL_LKG)).toEqual(rows);
  });

  it('an RPC error throws instead of caching a silent empty board, and arms the failure marker', async () => {
    const redis = buildRedisMapStub();
    const { service, rpcMock } = await buildService(redis);
    rpcMock.mockResolvedValue({ data: null, error: { message: 'rpc missing' } });
    spyOnLoggerError(service);

    await expect(service.getDuelLeaderboard(10)).rejects.toThrow(
      'getDuelLeaderboard failed: rpc missing',
    );

    expect(redis.store.get(DUEL_FAIL)).toBe(
      'getDuelLeaderboard failed: rpc missing',
    );
    // The old behavior cached `data ?? []` — a bogus empty board. Pin its death.
    expect(redis.store.has(DUEL_FRESH)).toBe(false);
    expect(redis.store.has(DUEL_LKG)).toBe(false);
  });

  it('during backoff the LKG board is served without an RPC call', async () => {
    const lkgRows = [{ user_id: 'u9', username: 'stale', wins: 3, losses: 3 }];
    const redis = buildRedisMapStub({
      [DUEL_FAIL]: 'getDuelLeaderboard failed: rpc missing',
      [DUEL_LKG]: lkgRows,
    });
    const { service, rpcMock } = await buildService(redis);

    const result = await service.getDuelLeaderboard(10);

    expect(result).toBe(lkgRows);
    expect(rpcMock).not.toHaveBeenCalled();
  });
});
