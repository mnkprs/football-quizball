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

    // Assert — verify the call shape including idempotency key
    expect(mockRpc).toHaveBeenCalledWith('award_xp', {
      p_user_id: 'user-abc',
      p_amount: 10,
      p_source: 'correct_answer',
      p_metadata: { mode: 'classic' },
      p_idempotency_key: expect.any(String),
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
      p_idempotency_key: expect.any(String),
    });
  });

  // closes #203
  it('passes a stable p_idempotency_key derived from match identity so the DB can deduplicate retries', async () => {
    // Arrange
    const rpcData = makeRpcSuccess({ xp_gained: 10, total_xp: 110 });
    const { service, mockRpc } = buildService(
      jest.fn().mockResolvedValue({ data: rpcData, error: null }),
    );

    // Act — simulate a retry by calling award() twice with identical match-scoped args
    await service.award('user-abc', 'correct_answer', 10, {
      match_id: 'game-001',
    });
    await service.award('user-abc', 'correct_answer', 10, {
      match_id: 'game-001',
    });

    // Assert — both calls carry the same deterministic key derived from
    // userId:match_id:source so the award_xp DB function can deduplicate them.
    const expectedKey = 'user-abc:game-001:correct_answer';
    expect(mockRpc).toHaveBeenCalledTimes(2);
    expect(mockRpc).toHaveBeenNthCalledWith(1, 'award_xp', {
      p_user_id: 'user-abc',
      p_amount: 10,
      p_source: 'correct_answer',
      p_metadata: { match_id: 'game-001' },
      p_idempotency_key: expectedKey,
    });
    expect(mockRpc).toHaveBeenNthCalledWith(2, 'award_xp', {
      p_user_id: 'user-abc',
      p_amount: 10,
      p_source: 'correct_answer',
      p_metadata: { match_id: 'game-001' },
      p_idempotency_key: expectedKey,
    });
  });

  // closes #204
  it('throws InternalServerErrorException when the award_xp RPC returns an error', async () => {
    // Arrange
    const { service } = buildService(
      jest
        .fn()
        .mockResolvedValue({ data: null, error: new Error('DB timeout') }),
    );

    // Act + Assert — error must surface to the caller, not silently return zeros
    await expect(
      service.award('user-abc', 'correct_answer', 10),
    ).rejects.toThrow('Failed to award XP');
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
