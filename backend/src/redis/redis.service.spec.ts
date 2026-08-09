/**
 * RedisService — fenced-lock + hash-helper contracts (W0.6/W0.7).
 *
 * The load-bearing invariant: releaseLockToken must NEVER delete a lock it
 * does not own. The legacy releaseLock (bare DEL, since deleted) let an overrunning holder
 * delete whoever re-acquired the key after its TTL lapsed — with cron jobs on
 * every cluster worker that re-opens exactly the duplicate-run window the
 * lock exists to close.
 *
 * ioredis is replaced by an in-memory fake that mirrors the command semantics
 * the service relies on (SET NX EX, the Lua compare-and-delete / HSETNX+EXPIRE
 * / HGETALL+DEL scripts, HGET/HDEL), so the tests exercise the real service
 * code paths without a live Redis.
 */

const stringStore = new Map<string, string>();
const hashStore = new Map<string, Map<string, string>>();

class FakeRedis {
  on(): this {
    return this;
  }

  async set(
    key: string,
    value: string,
    ..._args: Array<string | number>
  ): Promise<string | null> {
    const nx = _args.includes('NX');
    if (nx && stringStore.has(key)) return null;
    stringStore.set(key, value);
    return 'OK';
  }

  async get(key: string): Promise<string | null> {
    return stringStore.get(key) ?? null;
  }

  async del(key: string): Promise<number> {
    const existed = stringStore.delete(key) || hashStore.delete(key);
    return existed ? 1 : 0;
  }

  async hget(key: string, field: string): Promise<string | null> {
    return hashStore.get(key)?.get(field) ?? null;
  }

  async hdel(key: string, field: string): Promise<number> {
    return hashStore.get(key)?.delete(field) ? 1 : 0;
  }

  async exists(key: string): Promise<number> {
    return stringStore.has(key) || hashStore.has(key) ? 1 : 0;
  }

  // Dispatch on the script body — each helper's Lua has a distinctive call.
  async eval(
    script: string,
    _numKeys: number,
    key: string,
    ...args: Array<string | number>
  ): Promise<unknown> {
    if (script.includes('HSETNX')) {
      const [field, value] = args as [string, string];
      const map = hashStore.get(key) ?? new Map<string, string>();
      if (map.has(field)) {
        hashStore.set(key, map);
        return 0;
      }
      map.set(field, value);
      hashStore.set(key, map);
      return 1;
    }
    if (script.includes('HGETALL')) {
      const map = hashStore.get(key);
      if (!map || map.size === 0) return [];
      hashStore.delete(key);
      return [...map.entries()].flat();
    }
    if (script.includes('ARGV[1] then')) {
      // compare-and-delete (releaseLockToken)
      if (stringStore.get(key) === args[0]) {
        stringStore.delete(key);
        return 1;
      }
      return 0;
    }
    // getDel
    const v = stringStore.get(key) ?? null;
    if (v !== null) stringStore.delete(key);
    return v;
  }

  async ping(): Promise<string> {
    return 'PONG';
  }

  async quit(): Promise<void> {}
}

jest.mock('ioredis', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => new FakeRedis()),
}));

import Redis from 'ioredis';
import { RedisService } from './redis.service';

describe('RedisService — connection options', () => {
  it('pins dual-stack DNS lookup and unbounded command retries', () => {
    (Redis as unknown as jest.Mock).mockClear();
    new RedisService({ get: jest.fn() } as any);

    const [, options] = (Redis as unknown as jest.Mock).mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    // family: 0 — Railway's private network is IPv6-only (AAAA records only);
    // an IPv4 lookup ENOTFOUNDs. maxRetriesPerRequest: null — commands wait
    // out reconnects instead of failing immediately.
    expect(options).toMatchObject({ family: 0, maxRetriesPerRequest: null });
  });
});

describe('RedisService — fenced locks', () => {
  let service: RedisService;

  beforeEach(() => {
    stringStore.clear();
    hashStore.clear();
    service = new RedisService({ get: jest.fn() } as any);
  });

  it('acquireLockToken returns a token to exactly one concurrent acquirer', async () => {
    const first = await service.acquireLockToken('lock:x', 30);
    const second = await service.acquireLockToken('lock:x', 30);

    expect(first).toEqual(expect.any(String));
    expect(second).toBeNull();
  });

  it('releaseLockToken releases with the owning token', async () => {
    const token = await service.acquireLockToken('lock:x', 30);

    expect(await service.releaseLockToken('lock:x', token!)).toBe(true);
    // Freed — the next acquire wins again.
    expect(await service.acquireLockToken('lock:x', 30)).toEqual(
      expect.any(String),
    );
  });

  it('releaseLockToken does NOT delete a foreign token (post-expiry re-acquire)', async () => {
    const staleToken = await service.acquireLockToken('lock:x', 30);
    // Simulate the holder's TTL expiring and another worker re-acquiring.
    stringStore.delete('lock:x');
    const currentToken = await service.acquireLockToken('lock:x', 30);

    // The stale holder's finally-block release must be a no-op…
    expect(await service.releaseLockToken('lock:x', staleToken!)).toBe(false);
    // …leaving the current holder's lock in place.
    expect(stringStore.get('lock:x')).toBe(currentToken);
  });

  it('every acquire mints a fresh token (no cross-holder collisions)', async () => {
    const a = await service.acquireLockToken('lock:a', 30);
    const b = await service.acquireLockToken('lock:b', 30);
    expect(a).not.toEqual(b);
  });
});

describe('RedisService — hash helpers', () => {
  let service: RedisService;

  beforeEach(() => {
    stringStore.clear();
    hashStore.clear();
    service = new RedisService({ get: jest.fn() } as any);
  });

  it('hSetNX lets only the first writer of a field win', async () => {
    const first = await service.hSetNX('h', 'fx', { a: 1 }, 60);
    const second = await service.hSetNX('h', 'fx', { a: 2 }, 60);

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(await service.hGet('h', 'fx')).toEqual({ a: 1 }); // winner's value
  });

  it('hSetNX on distinct fields never clobbers a sibling field', async () => {
    await service.hSetNX('h', 'p:fifty_fifty', true, 60);
    await service.hSetNX('h', 'p:letter_reveal', true, 60);

    expect(await service.hGet('h', 'p:fifty_fifty')).toBe(true);
    expect(await service.hGet('h', 'p:letter_reveal')).toBe(true);
  });

  it('hGetAllDel pops the whole hash exactly once', async () => {
    await service.hSetNX('h', 'p:fifty_fifty', true, 60);

    expect(await service.hGetAllDel('h')).toEqual({
      'p:fifty_fifty': 'true',
    });
    expect(await service.hGetAllDel('h')).toBeUndefined();
  });

  it('hDel frees a field for a later hSetNX (claim rollback path)', async () => {
    await service.hSetNX('h', 'fx', { a: 1 }, 60);
    await service.hDel('h', 'fx');

    expect(await service.hSetNX('h', 'fx', { a: 2 }, 60)).toBe(true);
  });
});
