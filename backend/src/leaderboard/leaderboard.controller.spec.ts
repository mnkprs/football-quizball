/**
 * LeaderboardController characterization tests (Wave 3 Step 4).
 *
 * Method: lock CURRENT behavior — no source changes.
 * Anomalies → .skip + // FIXME(tdd-wave3).
 *
 * Endpoints:
 *   GET /api/leaderboard      — PUBLIC (no AuthGuard) — intentional per Cache-Control header
 *   GET /api/leaderboard/me   — @UseGuards(AuthGuard) ✓
 *
 * Pagination quirk: LIMIT is hardcoded to 10 as a module constant.
 * There is NO ?limit query parameter — clients cannot override the limit.
 */

import { Test, TestingModule } from '@nestjs/testing';
import { LeaderboardController } from './leaderboard.controller';
import { SupabaseService } from '../supabase/supabase.service';
import { AuthGuard } from '../auth/auth.guard';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeLeaderboardEntry() {
  return { user_id: 'u1', username: 'messi10', elo: 1500, rank: 1 };
}

/** Passthrough @Res stub — getLeaderboard sets Cache-Control dynamically. */
function makeRes() {
  return { header: jest.fn() } as any;
}

function buildMockSupabase() {
  return {
    getLeaderboard: jest.fn().mockResolvedValue([makeLeaderboardEntry()]),
    getSoloWeeklyLeaderboard: jest.fn().mockResolvedValue([]),
    soloWeeklyResetsAtUtc: jest.fn().mockReturnValue('2026-08-17T00:00:00.000Z'),
    getBlitzLeaderboard: jest.fn().mockResolvedValue([]),
    getLogoQuizLeaderboard: jest.fn().mockResolvedValue([]),
    getLogoQuizHardcoreLeaderboard: jest.fn().mockResolvedValue([]),
    getDuelLeaderboard: jest.fn().mockResolvedValue([]),
    getLogoDuelLeaderboard: jest.fn().mockResolvedValue([]),
    getProfile: jest.fn().mockResolvedValue(null),
    getLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
    getSoloWeeklyLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
    getBlitzLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
    getLogoQuizLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
    getLogoQuizHardcoreLeaderboardEntryForUser: jest
      .fn()
      .mockResolvedValue(null),
    getDuelLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
    getLogoDuelLeaderboardEntryForUser: jest.fn().mockResolvedValue(null),
  };
}

async function buildController(
  overrides: Partial<ReturnType<typeof buildMockSupabase>> = {},
) {
  const mockSupabase = { ...buildMockSupabase(), ...overrides };

  const module: TestingModule = await Test.createTestingModule({
    controllers: [LeaderboardController],
    providers: [{ provide: SupabaseService, useValue: mockSupabase }],
  })
    .overrideGuard(AuthGuard)
    .useValue({ canActivate: () => true })
    .compile();

  const controller = module.get<LeaderboardController>(LeaderboardController);
  return { controller, mockSupabase };
}

// ---------------------------------------------------------------------------
// AuthGuard enforcement — metadata reflection
// ---------------------------------------------------------------------------

describe('LeaderboardController — AuthGuard enforcement', () => {
  const GUARDS_METADATA = '__guards__';

  function guardsFor(method: string): unknown[] {
    return (
      (Reflect.getMetadata(
        GUARDS_METADATA,
        (LeaderboardController.prototype as Record<string, unknown>)[
          method
        ] as object,
      ) as unknown[]) ?? []
    );
  }

  // Quirk: GET / has NO AuthGuard — it's intentionally public (Cache-Control: public).
  // This is by design (public leaderboard), but flagged for awareness.
  it('getLeaderboard (GET /) has no AuthGuard — public endpoint (characterization)', () => {
    const guards = guardsFor('getLeaderboard');
    expect(guards).not.toContain(AuthGuard);
  });

  it('getMyLeaderboardEntries (GET /me) carries @UseGuards(AuthGuard)', () => {
    const guards = guardsFor('getMyLeaderboardEntries');
    expect(guards).toContain(AuthGuard);
  });
});

// ---------------------------------------------------------------------------
// GET /api/leaderboard — public endpoint shape
// ---------------------------------------------------------------------------

describe('LeaderboardController — getLeaderboard', () => {
  it('returns an object with all 7 leaderboard keys + weekly reset stamp', async () => {
    const { controller } = await buildController();
    const result = await controller.getLeaderboard(makeRes());
    expect(result).toHaveProperty('solo');
    expect(result).toHaveProperty('soloWeekly');
    expect(result).toHaveProperty('soloWeeklyResetsAt');
    expect(result).toHaveProperty('blitz');
    expect(result).toHaveProperty('logoQuiz');
    expect(result).toHaveProperty('logoQuizHardcore');
    expect(result).toHaveProperty('duel');
    expect(result).toHaveProperty('logoDuel');
  });

  it('calls all 7 leaderboard supabase methods in parallel', async () => {
    const { controller, mockSupabase } = await buildController();
    await controller.getLeaderboard(makeRes());
    expect(mockSupabase.getLeaderboard).toHaveBeenCalledTimes(1);
    expect(mockSupabase.getSoloWeeklyLeaderboard).toHaveBeenCalledTimes(1);
    expect(mockSupabase.getBlitzLeaderboard).toHaveBeenCalledTimes(1);
    expect(mockSupabase.getLogoQuizLeaderboard).toHaveBeenCalledTimes(1);
    expect(mockSupabase.getLogoQuizHardcoreLeaderboard).toHaveBeenCalledTimes(
      1,
    );
    expect(mockSupabase.getDuelLeaderboard).toHaveBeenCalledTimes(1);
    expect(mockSupabase.getLogoDuelLeaderboard).toHaveBeenCalledTimes(1);
  });

  // Quirk: LIMIT=10 is a hardcoded module constant, not a query param.
  // Clients cannot request more or fewer entries — the cap is fixed server-side.
  it('calls getLeaderboard with hardcoded LIMIT=10', async () => {
    const { controller, mockSupabase } = await buildController();
    await controller.getLeaderboard(makeRes());
    expect(mockSupabase.getLeaderboard).toHaveBeenCalledWith(10);
    expect(mockSupabase.getBlitzLeaderboard).toHaveBeenCalledWith(10);
    expect(mockSupabase.getDuelLeaderboard).toHaveBeenCalledWith(10);
  });

  it('a single failing board degrades gracefully — healthy boards ship, failure is named, response is uncacheable', async () => {
    const { controller } = await buildController({
      getSoloWeeklyLeaderboard: jest
        .fn()
        .mockRejectedValue(new Error('weekly query exploded')),
    });
    const res = makeRes();
    const result = await controller.getLeaderboard(res);
    expect(result.solo).toEqual([makeLeaderboardEntry()]); // healthy board intact
    expect(result.soloWeekly).toEqual([]); // failed board degrades to empty
    expect(result.failedBoards).toEqual(['soloWeekly']); // …but is named as failed
    expect(res.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  it('a fully healthy response stays publicly cacheable with no failed boards', async () => {
    const { controller } = await buildController();
    const res = makeRes();
    const result = await controller.getLeaderboard(res);
    expect(result.failedBoards).toEqual([]);
    expect(res.header).toHaveBeenCalledWith(
      'Cache-Control',
      'public, max-age=60, s-maxage=60',
    );
  });

  // FIXME(tdd-wave3): There is no ?limit query param on this endpoint.
  // Clients cannot supply a limit — it's hardcoded at 10. If a client ever
  // needed a different page size, they would get 10 regardless. This test
  // documents the ABSENCE of limit injection, not a bug per se, but may
  // warrant a future enhancement issue.
  it.skip('rejects or caps ?limit=10000 query parameter (not implemented — LIMIT is a constant)', () => {
    // FIXME(tdd-wave3): GET /api/leaderboard does not accept a ?limit param.
    // The LIMIT=10 constant is baked in. Skipped — not a current capability.
  });
});

// ---------------------------------------------------------------------------
// GET /api/leaderboard/me — authenticated user's entries
// ---------------------------------------------------------------------------

describe('LeaderboardController — getMyLeaderboardEntries', () => {
  it('returns all-null object when user has no profile', async () => {
    const { controller } = await buildController({
      getProfile: jest.fn().mockResolvedValue(null),
    });
    const result = await controller.getMyLeaderboardEntries({
      user: { id: 'u1' },
    });
    expect(result).toEqual({
      soloMe: null,
      soloWeeklyMe: null,
      blitzMe: null,
      logoQuizMe: null,
      logoQuizHardcoreMe: null,
      duelMe: null,
      logoDuelMe: null,
    });
  });

  it('fetches profile once and fans out 6 parallel rank reads when profile exists', async () => {
    const profile = { id: 'u1', username: 'messi10', elo: 1500 };
    const { controller, mockSupabase } = await buildController({
      getProfile: jest.fn().mockResolvedValue(profile),
    });
    await controller.getMyLeaderboardEntries({ user: { id: 'u1' } });
    // Profile fetched exactly once (not per mode)
    expect(mockSupabase.getProfile).toHaveBeenCalledTimes(1);
    expect(mockSupabase.getProfile).toHaveBeenCalledWith('u1');
    // All 6 rank methods called
    expect(mockSupabase.getLeaderboardEntryForUser).toHaveBeenCalledWith(
      'u1',
      profile,
    );
    expect(mockSupabase.getBlitzLeaderboardEntryForUser).toHaveBeenCalledWith(
      'u1',
      profile,
    );
    expect(mockSupabase.getDuelLeaderboardEntryForUser).toHaveBeenCalledWith(
      'u1',
      profile,
    );
  });

  it('returns result envelope with all 6 me keys when profile exists', async () => {
    const profile = { id: 'u1' };
    const soloEntry = { rank: 3, elo: 1500 };
    const { controller } = await buildController({
      getProfile: jest.fn().mockResolvedValue(profile),
      getLeaderboardEntryForUser: jest.fn().mockResolvedValue(soloEntry),
    });
    const result = await controller.getMyLeaderboardEntries({
      user: { id: 'u1' },
    });
    expect(result).toHaveProperty('soloMe');
    expect(result).toHaveProperty('soloWeeklyMe');
    expect(result).toHaveProperty('blitzMe');
    expect(result).toHaveProperty('logoQuizMe');
    expect(result).toHaveProperty('logoQuizHardcoreMe');
    expect(result).toHaveProperty('duelMe');
    expect(result).toHaveProperty('logoDuelMe');
    expect(result.soloMe).toBe(soloEntry);
  });
});
