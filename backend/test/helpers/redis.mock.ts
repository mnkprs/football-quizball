import type { RedisService } from '../../src/redis/redis.service';

/**
 * In-memory `Map`-backed stub of `RedisService`. Mirrors the public surface
 * (get / set / del / has / flush / setNX / acquireLockToken /
 * releaseLockToken) so specs can exercise cache-aware code paths without a
 * Redis instance.
 *
 * TTL is honored on a best-effort basis — a `setTimeout` deletes the key
 * after the TTL expires. Specs that need to assert TTL behavior should use
 * `jest.useFakeTimers()` and advance time explicitly.
 */
export function makeRedisMock(
  overrides: Partial<jest.Mocked<RedisService>> = {},
): jest.Mocked<Partial<RedisService>> {
  const store = new Map<string, unknown>();
  const locks = new Map<string, string>();
  let lockSeq = 0;

  const base = {
    onModuleInit: jest.fn().mockResolvedValue(undefined),
    onModuleDestroy: jest.fn().mockResolvedValue(undefined),
    get: jest.fn(async <T>(key: string): Promise<T | undefined> => {
      return store.get(key) as T | undefined;
    }),
    set: jest.fn(
      async <T>(key: string, value: T, ttlSeconds?: number): Promise<void> => {
        store.set(key, value);
        if (ttlSeconds !== undefined) {
          setTimeout(() => store.delete(key), ttlSeconds * 1000).unref?.();
        }
      },
    ),
    del: jest.fn(async (key: string): Promise<void> => {
      store.delete(key);
    }),
    has: jest.fn(async (key: string): Promise<boolean> => store.has(key)),
    flush: jest.fn(async (): Promise<void> => {
      store.clear();
      locks.clear();
    }),
    setNX: jest.fn(
      async <T>(
        key: string,
        value: T,
        ttlSeconds: number,
      ): Promise<boolean> => {
        if (store.has(key)) return false;
        store.set(key, value);
        if (ttlSeconds !== undefined) {
          setTimeout(() => store.delete(key), ttlSeconds * 1000).unref?.();
        }
        return true;
      },
    ),
    acquireLockToken: jest.fn(
      async (lockKey: string): Promise<string | null> => {
        if (locks.has(lockKey)) return null;
        const token = `mock-lock-token-${++lockSeq}`;
        locks.set(lockKey, token);
        return token;
      },
    ),
    releaseLockToken: jest.fn(
      async (lockKey: string, token: string): Promise<boolean> => {
        if (locks.get(lockKey) !== token) return false;
        locks.delete(lockKey);
        return true;
      },
    ),
  } as unknown as jest.Mocked<Partial<RedisService>>;

  return Object.assign(base, overrides);
}
