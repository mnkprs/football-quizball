/**
 * SessionStoreService — characterization tests (TDD rollout Wave 1, Step 3).
 *
 * What this spec proves:
 *   1. set() writes a key with a TTL; the value is readable immediately after.
 *   2. get() returns undefined for a key that was never written (not null —
 *      match the actual TS signature: Promise<T | undefined>).
 *   3. del() removes a key so subsequent get() returns undefined.
 *   4. TTL expiry: after the TTL elapses (advanced via fake timers) the key is
 *      gone from the store.
 *
 * Inventory item NOT testable on this surface:
 *   - Lock acquire / contention — acquireLockToken / releaseLockToken live on
 *     RedisService directly; SessionStoreService exposes only get/set/del. The
 *     inventory bullet is an inventory/surface mismatch, not a coverage gap.
 *     Flagged in the Step 3 handoff.
 *
 * Suspected-bug skip:
 *   - Anti-replay / dedup: SessionStoreService has no replay-protection logic.
 *     Flagged as a skip below per the inventory.
 *
 * Mock strategy:
 *   makeRedisMock() — Map-backed stub that honors set/get/del semantics and
 *   TTL deletion via setTimeout. Use jest.useFakeTimers() for TTL assertions
 *   so the test never blocks on real time.
 */

import { SessionStoreService } from './session-store.service';
import type { SetIfNotExistsResult } from './session-store.service';
import { makeRedisMock } from '../../test/helpers/redis.mock';

function buildService(): {
  service: SessionStoreService;
  redis: ReturnType<typeof makeRedisMock>;
} {
  const redis = makeRedisMock();
  const service = new SessionStoreService(redis as never);
  return { service, redis };
}

describe('SessionStoreService', () => {
  describe('set + get roundtrip', () => {
    it('returns the stored value immediately after set', async () => {
      // Arrange
      const { service } = buildService();
      const session = { userId: 'u1', score: 0 };

      // Act
      await service.set('session:game-1', session, 3600);
      const result = await service.get<typeof session>('session:game-1');

      // Assert
      expect(result).toEqual(session);
    });

    it('stores different key-value pairs independently', async () => {
      // Arrange
      const { service } = buildService();

      // Act
      await service.set('session:a', { score: 10 }, 3600);
      await service.set('session:b', { score: 20 }, 3600);

      // Assert
      expect(await service.get<{ score: number }>('session:a')).toEqual({
        score: 10,
      });
      expect(await service.get<{ score: number }>('session:b')).toEqual({
        score: 20,
      });
    });

    it('overwrites the value when set is called again with the same key', async () => {
      // Arrange
      const { service } = buildService();
      await service.set('session:game-2', { score: 5 }, 3600);

      // Act
      await service.set('session:game-2', { score: 42 }, 3600);

      // Assert
      expect(await service.get<{ score: number }>('session:game-2')).toEqual({
        score: 42,
      });
    });
  });

  describe('get — missing key', () => {
    it('returns undefined for a key that was never written', async () => {
      // Arrange
      const { service } = buildService();

      // Act
      const result = await service.get('session:does-not-exist');

      // Assert — SessionStoreService returns T | undefined, NOT null
      expect(result).toBeUndefined();
    });

    it('returns undefined after the key has been deleted', async () => {
      // Arrange
      const { service } = buildService();
      await service.set('session:game-3', { score: 1 }, 3600);

      // Act
      await service.del('session:game-3');
      const result = await service.get('session:game-3');

      // Assert
      expect(result).toBeUndefined();
    });
  });

  describe('del', () => {
    it('removes the key so get returns undefined', async () => {
      // Arrange
      const { service } = buildService();
      await service.set('session:to-delete', { active: true }, 3600);

      // Act
      await service.del('session:to-delete');

      // Assert
      expect(await service.get('session:to-delete')).toBeUndefined();
    });

    it('is idempotent — deleting a non-existent key does not throw', async () => {
      // Arrange
      const { service } = buildService();

      // Act & Assert — must not throw
      await expect(service.del('session:ghost')).resolves.toBeUndefined();
    });
  });

  describe('TTL expiry', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('key is gone after the TTL elapses', async () => {
      // Arrange
      const { service } = buildService();
      await service.set('session:short-lived', { status: 'active' }, 60);

      // Verify it exists before expiry
      expect(await service.get('session:short-lived')).toBeDefined();

      // Act — advance past the 60-second TTL
      jest.advanceTimersByTime(60_000);

      // Assert
      expect(await service.get('session:short-lived')).toBeUndefined();
    });

    it('key is still present just before the TTL elapses', async () => {
      // Arrange
      const { service } = buildService();
      await service.set('session:near-expiry', { status: 'active' }, 120);

      // Act — advance to just before the TTL
      jest.advanceTimersByTime(119_999);

      // Assert
      expect(await service.get('session:near-expiry')).toBeDefined();
    });
  });

  describe('delegates to RedisService', () => {
    it('calls redis.set with the correct key, value, and ttlSeconds', async () => {
      // Arrange
      const { service, redis } = buildService();
      const payload = { userId: 'u2', score: 0 };

      // Act
      await service.set('session:delegate-test', payload, 1800);

      // Assert
      expect(redis.set).toHaveBeenCalledWith(
        'session:delegate-test',
        payload,
        1800,
      );
    });

    it('calls redis.get with the correct key', async () => {
      // Arrange
      const { service, redis } = buildService();

      // Act
      await service.get('session:get-test');

      // Assert
      expect(redis.get).toHaveBeenCalledWith('session:get-test');
    });

    it('calls redis.del with the correct key', async () => {
      // Arrange
      const { service, redis } = buildService();

      // Act
      await service.del('session:del-test');

      // Assert
      expect(redis.del).toHaveBeenCalledWith('session:del-test');
    });
  });

  // ── Anti-replay / dedup via setIfNotExists (NX semantics) ──────────────────

  describe('setIfNotExists — first-write-wins (NX semantics)', () => {
    it('returns written:true and existing:undefined on first write', async () => {
      // Arrange
      const { service } = buildService();

      // Act
      const result: SetIfNotExistsResult<{ score: number }> =
        await service.setIfNotExists('session:dup', { score: 1 }, 3600);

      // Assert
      expect(result).toEqual({ written: true, existing: undefined });
    });

    it('returns written:false and the original value on a replay / second write', async () => {
      // Arrange
      const { service } = buildService();
      await service.setIfNotExists('session:dup', { score: 1 }, 3600);

      // Act — simulates a replayed or retried request
      const result: SetIfNotExistsResult<{ score: number }> =
        await service.setIfNotExists('session:dup', { score: 999 }, 3600);

      // Assert — second write is rejected; existing first-write value returned
      expect(result).toEqual({ written: false, existing: { score: 1 } });
    });

    it('does not overwrite the stored value when the key already exists', async () => {
      // Arrange
      const { service } = buildService();
      await service.setIfNotExists('session:dup', { score: 1 }, 3600);

      // Act
      await service.setIfNotExists('session:dup', { score: 999 }, 3600);

      // Assert — the stored value is still the first write
      const stored = await service.get<{ score: number }>('session:dup');
      expect(stored?.score).toBe(1);
    });

    it('allows a fresh write after the key is deleted', async () => {
      // Arrange
      const { service } = buildService();
      await service.setIfNotExists('session:dup', { score: 1 }, 3600);
      await service.del('session:dup');

      // Act — key is gone so NX should succeed again
      const result = await service.setIfNotExists(
        'session:dup',
        { score: 2 },
        3600,
      );

      // Assert
      expect(result).toEqual({ written: true, existing: undefined });
      expect(await service.get<{ score: number }>('session:dup')).toEqual({
        score: 2,
      });
    });
  });
});
