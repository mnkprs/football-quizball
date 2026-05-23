/**
 * XpService characterization tests.
 *
 * Covers:
 *   - award: success path returns correct XpAwardResult shape
 *   - award: level-up trigger — leveled_up flag comes from RPC response
 *   - awardForAnswer: correct answer delegates to award() with XP_VALUES.CORRECT_ANSWER
 *   - awardForAnswer: wrong answer delegates to award() with XP_VALUES.WRONG_ANSWER
 *   - awardStreakBonus: streak < 3 returns null (no RPC call)
 *   - awardStreakBonus: streak >= 3 calls award() with correct bonus amount
 *   - awardStreakBonus: streak >= 5 uses higher bonus tier
 *
 * Suspected bugs (skipped):
 *   - award() passes NO idempotency key — retry causes double XP grant
 *   - award() swallows RPC errors silently and returns zeros
 *
 * Mocking strategy:
 *   - SupabaseService.getServiceClient() → mock SupabaseClient with .rpc() stub
 *   - Never mock @supabase/supabase-js directly — always stub at the service boundary
 */

import { XpService } from './xp.service';
import { XP_VALUES } from './xp.constants';
import { makeSupabaseMock } from '../../test/helpers/supabase.mock';
import type { SupabaseService } from '../supabase/supabase.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Canned successful RPC response shape returned by award_xp. */
function makeRpcSuccess(
  overrides: Partial<{
    xp_gained: number;
    total_xp: number;
    level: number;
    leveled_up: boolean;
  }> = {},
) {
  return {
    xp_gained: 10,
    total_xp: 110,
    level: 2,
    leveled_up: false,
    ...overrides,
  };
}

/**
 * Build an XpService with a mocked Supabase service client.
 * Returns the service plus the mock rpc function for assertion.
 */
function buildService(rpcImplementation?: jest.Mock): {
  service: XpService;
  mockRpc: jest.Mock;
} {
  const mockRpc = rpcImplementation ?? jest.fn();

  const mockClient = {
    rpc: mockRpc,
  };

  const supabaseMock = makeSupabaseMock({
    getServiceClient: jest.fn().mockReturnValue(mockClient),
  }) as unknown as SupabaseService;

  const service = new XpService(supabaseMock);
  return { service, mockRpc };
}

// ---------------------------------------------------------------------------
// XpService — award (success path)
// ---------------------------------------------------------------------------

describe('XpService — award', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns correct XpAwardResult on successful RPC call', async () => {
    // Arrange
    const rpcData = makeRpcSuccess({
      xp_gained: 10,
      total_xp: 110,
      level: 2,
      leveled_up: false,
    });
    const { service, mockRpc } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act
    const result = await service.award('user-abc', 'correct_answer', 10, {
      mode: 'classic',
    });

    // Assert
    expect(result.xp_gained).toBe(10);
    expect(result.total_xp).toBe(110);
    expect(result.level).toBe(2);
    expect(result.leveled_up).toBe(false);
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });

  it('fires level-up flag when RPC response has leveled_up = true', async () => {
    // Arrange
    const rpcData = makeRpcSuccess({
      xp_gained: 50,
      total_xp: 300,
      level: 4,
      leveled_up: true,
    });
    const { service } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act
    const result = await service.award('user-abc', 'duel_win', 50);

    // Assert — leveled_up reflects what the RPC returned
    expect(result.leveled_up).toBe(true);
    expect(result.level).toBe(4);
  });

  it('calls award_xp RPC with the correct argument shape', async () => {
    // Arrange
    const rpcData = makeRpcSuccess();
    const { service, mockRpc } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act
    await service.award('user-abc', 'correct_answer', 10, { mode: 'classic' });

    // Assert — verify the current call shape (no idempotency key today)
    expect(mockRpc).toHaveBeenCalledWith('award_xp', {
      p_user_id: 'user-abc',
      p_amount: 10,
      p_source: 'correct_answer',
      p_metadata: { mode: 'classic' },
    });
  });

  it('defaults p_metadata to empty object when metadata is not provided', async () => {
    // Arrange
    const rpcData = makeRpcSuccess();
    const { service, mockRpc } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act
    await service.award('user-abc', 'correct_answer', 10);

    // Assert
    expect(mockRpc).toHaveBeenCalledWith('award_xp', {
      p_user_id: 'user-abc',
      p_amount: 10,
      p_source: 'correct_answer',
      p_metadata: {},
    });
  });

  // -------------------------------------------------------------------------
  // [suspected bug] No idempotency key on award_xp RPC call.
  //
  // Current behavior: two calls with identical semantic arguments produce two
  // identical RPC invocations with no deduplication key. Under HTTP retry or
  // network glitch the same XP event can be granted twice.
  //
  // FIXME(tdd-rollout): xp.service.award needs idempotency key — add a
  // p_idempotency_key field to the RPC args so the database can deduplicate.
  // When fixed: remove .skip, assert only ONE RPC call is made for duplicate
  // events OR both calls carry a matching p_idempotency_key.
  // See docs/testing/tdd-rollout-inventory.md
  // -------------------------------------------------------------------------
  it.skip('does not double-grant XP when award() is called twice for the same event (suspected bug — no idempotency key)', async () => {
    // Arrange
    const rpcData = makeRpcSuccess({ xp_gained: 10, total_xp: 110 });
    const { service, mockRpc } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act — simulate a retry by calling award() twice with identical args
    await service.award('user-abc', 'correct_answer', 10, {
      match_id: 'game-001',
    });
    await service.award('user-abc', 'correct_answer', 10, {
      match_id: 'game-001',
    });

    // Assert — CURRENT (buggy) behavior: two RPC calls, no idempotency key in args
    // FIXME(tdd-rollout): The current call shape is:
    //   rpc('award_xp', { p_user_id, p_amount, p_source, p_metadata })
    // There is NO p_idempotency_key field. Both calls are identical:
    expect(mockRpc).toHaveBeenCalledTimes(2); // documents the double-grant
    expect(mockRpc).toHaveBeenNthCalledWith(1, 'award_xp', {
      p_user_id: 'user-abc',
      p_amount: 10,
      p_source: 'correct_answer',
      p_metadata: { match_id: 'game-001' },
      // p_idempotency_key: '<missing>' — this field does not exist today
    });
    expect(mockRpc).toHaveBeenNthCalledWith(2, 'award_xp', {
      p_user_id: 'user-abc',
      p_amount: 10,
      p_source: 'correct_answer',
      p_metadata: { match_id: 'game-001' },
      // p_idempotency_key: '<missing>' — same call, no dedup possible
    });
    // After fix: assert mockRpc called once, or both calls include p_idempotency_key.
  });

  // -------------------------------------------------------------------------
  // [suspected bug] award() swallows RPC errors silently.
  //
  // Current behavior: on RPC error, award() returns zeros without propagating
  // the error or emitting any telemetry. The caller has no way to know XP was
  // not granted.
  //
  // FIXME(tdd-rollout): xp.service.award silently swallows RPC errors and
  // returns zeros — caller loses XP with no signal. Consider re-throwing or
  // emitting a metric so the caller can handle/log appropriately.
  // See docs/testing/tdd-rollout-inventory.md
  // -------------------------------------------------------------------------
  it.skip('surfaces RPC error to the caller instead of returning silent zeros (suspected bug — error swallowed)', async () => {
    // Arrange
    const { service, mockRpc } = buildService(
      jest
        .fn()
        .mockResolvedValue({ data: null, error: new Error('DB timeout') }),
    );

    // Act
    const result = await service.award('user-abc', 'correct_answer', 10);

    // Assert — CURRENT (buggy) behavior: error swallowed, zeros returned
    // FIXME(tdd-rollout): result should throw or return an error indicator,
    // not silently return zeros. After fix: remove .skip and assert throw or
    // error field on the result.
    expect(result).toEqual({
      xp_gained: 0,
      total_xp: 0,
      level: 1,
      leveled_up: false,
    });
    // The above assertion documents the current silent failure — it is NOT desired behavior.
    // When fixed, this should be: await expect(service.award(...)).rejects.toThrow()
    // or result.error should be defined.
    void mockRpc; // suppress unused warning
  });
});

// ---------------------------------------------------------------------------
// XpService — awardForAnswer
// ---------------------------------------------------------------------------

describe('XpService — awardForAnswer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('calls award() with CORRECT_ANSWER amount when correct = true', async () => {
    // Arrange
    const rpcData = makeRpcSuccess({ xp_gained: XP_VALUES.CORRECT_ANSWER });
    const { service, mockRpc } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act
    await service.awardForAnswer('user-abc', true, 'classic');

    // Assert
    expect(mockRpc).toHaveBeenCalledWith(
      'award_xp',
      expect.objectContaining({
        p_amount: XP_VALUES.CORRECT_ANSWER,
        p_source: 'correct_answer',
        p_metadata: { mode: 'classic' },
      }),
    );
  });

  it('calls award() with WRONG_ANSWER amount when correct = false', async () => {
    // Arrange
    const rpcData = makeRpcSuccess({ xp_gained: XP_VALUES.WRONG_ANSWER });
    const { service, mockRpc } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act
    await service.awardForAnswer('user-abc', false, 'duel');

    // Assert
    expect(mockRpc).toHaveBeenCalledWith(
      'award_xp',
      expect.objectContaining({
        p_amount: XP_VALUES.WRONG_ANSWER,
        p_source: 'wrong_answer',
        p_metadata: { mode: 'duel' },
      }),
    );
  });

  it('returns the XpAwardResult from the underlying award() call', async () => {
    // Arrange
    const rpcData = makeRpcSuccess({
      xp_gained: XP_VALUES.CORRECT_ANSWER,
      total_xp: 120,
    });
    const { service } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act
    const result = await service.awardForAnswer('user-abc', true, 'classic');

    // Assert
    expect(result.xp_gained).toBe(XP_VALUES.CORRECT_ANSWER);
    expect(result.total_xp).toBe(120);
  });
});

// ---------------------------------------------------------------------------
// XpService — awardStreakBonus
// ---------------------------------------------------------------------------

describe('XpService — awardStreakBonus', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns null and does NOT call RPC when streak is below 3', async () => {
    // Arrange
    const { service, mockRpc } = buildService(jest.fn());

    // Act
    const result = await service.awardStreakBonus('user-abc', 2, 'classic');

    // Assert
    expect(result).toBeNull();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('returns null and does NOT call RPC when streak is 0', async () => {
    // Arrange
    const { service, mockRpc } = buildService(jest.fn());

    // Act
    const result = await service.awardStreakBonus('user-abc', 0, 'classic');

    // Assert
    expect(result).toBeNull();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('calls award() with streak_bonus source and 5 XP when streak = 3', async () => {
    // Arrange
    const rpcData = makeRpcSuccess({ xp_gained: 5 });
    const { service, mockRpc } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act
    const result = await service.awardStreakBonus('user-abc', 3, 'classic');

    // Assert
    expect(result).not.toBeNull();
    expect(mockRpc).toHaveBeenCalledWith(
      'award_xp',
      expect.objectContaining({
        p_amount: 5, // STREAK_BONUS[3] = 5
        p_source: 'streak_bonus',
        p_metadata: { streak: 3, mode: 'classic' },
      }),
    );
  });

  it('uses higher bonus tier (10 XP) when streak = 5', async () => {
    // Arrange
    const rpcData = makeRpcSuccess({ xp_gained: 10 });
    const { service, mockRpc } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act
    await service.awardStreakBonus('user-abc', 5, 'duel');

    // Assert
    expect(mockRpc).toHaveBeenCalledWith(
      'award_xp',
      expect.objectContaining({
        p_amount: 10, // STREAK_BONUS[5] = 10
      }),
    );
  });

  it('uses highest matching bonus tier (30 XP) when streak = 15', async () => {
    // Arrange
    const rpcData = makeRpcSuccess({ xp_gained: 30 });
    const { service, mockRpc } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act
    await service.awardStreakBonus('user-abc', 15, 'classic');

    // Assert
    expect(mockRpc).toHaveBeenCalledWith(
      'award_xp',
      expect.objectContaining({
        p_amount: 30, // STREAK_BONUS[15] = 30
      }),
    );
  });

  it('uses 20 XP bonus for streak = 10 (just below 15 threshold)', async () => {
    // Arrange
    const rpcData = makeRpcSuccess({ xp_gained: 20 });
    const { service, mockRpc } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act
    await service.awardStreakBonus('user-abc', 10, 'classic');

    // Assert
    expect(mockRpc).toHaveBeenCalledWith(
      'award_xp',
      expect.objectContaining({
        p_amount: 20, // STREAK_BONUS[10] = 20
      }),
    );
  });

  it('passes streak and mode in metadata', async () => {
    // Arrange
    const rpcData = makeRpcSuccess();
    const { service, mockRpc } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act
    await service.awardStreakBonus('user-abc', 5, 'blitz');

    // Assert
    expect(mockRpc).toHaveBeenCalledWith(
      'award_xp',
      expect.objectContaining({
        p_metadata: { streak: 5, mode: 'blitz' },
      }),
    );
  });
});
