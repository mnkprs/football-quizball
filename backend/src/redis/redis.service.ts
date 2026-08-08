import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { randomUUID } from 'crypto';
import { instrumentRedisSendCommand } from '../common/observability/redis-instrumentation';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  readonly client: Redis;

  constructor(private readonly configService: ConfigService) {
    const url =
      this.configService.get<string>('REDIS_URL') ?? 'redis://localhost:6379';
    // No lazyConnect — eager connect at startup so TLS handshake (Upstash) happens once,
    // not on the first real request. maxRetriesPerRequest: null lets ioredis retry indefinitely
    // on connection errors rather than failing commands immediately.
    // family: 0 = dual-stack DNS lookup (passed through to Node's net/tls
    // connect, where 0 means "resolve A and AAAA and take what exists").
    // Railway's private network is IPv6-only — *.railway.internal hostnames
    // publish AAAA records ONLY, so an IPv4 (family: 4) lookup dies with
    // ENOTFOUND before a single packet is sent. Safe for Upstash/localhost:
    // IPv4-only hosts still resolve fine under dual-stack. Pinned explicitly
    // (instead of trusting the ioredis default, which is 0 as of v5.10 but
    // was 4 for years) so a dependency downgrade can never silently break
    // private-network connectivity.
    this.client = new Redis(url, { maxRetriesPerRequest: null, family: 0 });
    // W1.2 — count every command. Patched before any consumer grabs
    // `client`, so the throttler storage (which reuses this instance) is
    // counted too.
    instrumentRedisSendCommand(this.client);
    this.client.on('error', (err) =>
      this.logger.error(`Redis error: ${err.message}`),
    );
    this.client.on('connect', () => this.logger.debug('Redis connected'));
  }

  async onModuleInit() {
    try {
      await this.client.ping();
      this.logger.debug('Redis ping OK');
    } catch (err) {
      this.logger.error(`Redis ping failed: ${(err as Error).message}`);
    }
  }

  async onModuleDestroy() {
    await this.client.quit();
  }

  async get<T>(key: string): Promise<T | undefined> {
    const raw = await this.client.get(key);
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return raw as unknown as T;
    }
  }

  async set<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    const serialized = JSON.stringify(value);
    if (ttlSeconds !== undefined) {
      await this.client.set(key, serialized, 'EX', ttlSeconds);
    } else {
      await this.client.set(key, serialized);
    }
  }

  async del(key: string): Promise<void> {
    await this.client.del(key);
  }

  /**
   * Atomic read-and-delete: exactly one concurrent caller can win the value.
   * Use instead of get()+del() wherever the value is a one-shot claim (a
   * reserved power charge, a per-answer marker) — the two-command version has
   * a full round-trip window in which N racing callers all read the same
   * value and all act on it.
   *
   * Implemented with a Lua CAS rather than GETDEL so it also works on Redis
   * < 6.2; both are a single round trip.
   */
  async getDel<T>(key: string): Promise<T | undefined> {
    const raw = (await this.client.eval(
      "local v = redis.call('GET', KEYS[1]); if v then redis.call('DEL', KEYS[1]) end; return v",
      1,
      key,
    )) as string | null;
    if (raw === null || raw === undefined) return undefined;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return raw as unknown as T;
    }
  }

  async has(key: string): Promise<boolean> {
    return (await this.client.exists(key)) > 0;
  }

  async flush(): Promise<void> {
    await this.client.flushdb();
  }

  /**
   * Writes `value` to `key` only if the key does not already exist (Redis SET NX EX).
   * Returns `true` if the key was written, `false` if it was already present.
   *
   * Use this for first-write-wins / dedup semantics. If you need the existing
   * value when the write is rejected, call `get()` after receiving `false`.
   *
   * Note: the write and the subsequent read are two separate commands, so
   * there is a narrow TOCTOU window where the key could expire between them.
   * For session first-write-wins scenarios this is acceptable.
   */
  async setNX<T>(key: string, value: T, ttlSeconds: number): Promise<boolean> {
    const serialized = JSON.stringify(value);
    const result = await this.client.set(
      key,
      serialized,
      'EX',
      ttlSeconds,
      'NX',
    );
    return result === 'OK';
  }

  /**
   * @deprecated Unfenced — the stored '1' carries no ownership, so the paired
   * releaseLock() can delete a lock a DIFFERENT process re-acquired after this
   * holder's TTL expired (the holder overruns, the key expires, someone else
   * takes it, the original finally-block DELs the new holder's lock). Use
   * acquireLockToken/releaseLockToken for any lock that gets released. Only
   * remaining legitimate uses: never-released dedup keys, and joinQueue's
   * matchmaking lock (being replaced wholesale by a pg_advisory_xact_lock RPC).
   */
  async acquireLock(lockKey: string, ttlSeconds: number): Promise<boolean> {
    const result = await this.client.set(lockKey, '1', 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }

  /** @deprecated Bare DEL — releases ANY holder's lock, not just this one's.
   *  Use releaseLockToken, which only deletes when the token still matches. */
  async releaseLock(lockKey: string): Promise<void> {
    await this.client.del(lockKey);
  }

  /**
   * Fenced lock acquire (SET NX EX with a random owner token). Returns the
   * token on success, null when the lock is already held. The token is proof
   * of ownership: releaseLockToken refuses to delete the key unless it still
   * holds this exact value, so an overrunning holder can never release the
   * lock out from under whoever re-acquired it after the TTL expired.
   */
  async acquireLockToken(
    lockKey: string,
    ttlSeconds: number,
  ): Promise<string | null> {
    const token = randomUUID();
    const result = await this.client.set(lockKey, token, 'EX', ttlSeconds, 'NX');
    return result === 'OK' ? token : null;
  }

  /**
   * Fenced lock release: compare-and-delete in one Lua round trip (same
   * pattern as getDel above). Deletes the key only while it still holds the
   * caller's token — a foreign token (someone re-acquired after our TTL
   * lapsed) is left untouched. Returns whether this call deleted the key.
   */
  async releaseLockToken(lockKey: string, token: string): Promise<boolean> {
    const released = (await this.client.eval(
      "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end; return 0",
      1,
      lockKey,
      token,
    )) as number;
    return released === 1;
  }

  // ── Hash helpers ────────────────────────────────────────────────────────────
  // Field-granular storage for records that several concurrent writers append
  // to (e.g. the per-question power markers). A JSON blob under a plain key
  // forces read-modify-write, where two racers each read the same snapshot and
  // the second SET silently drops the first one's field — per-field commands
  // make every write atomic on the server.

  /** HSETNX + EXPIRE in one Lua round trip: first writer of the field wins.
   *  TTL is refreshed on every attempt, matching the old whole-blob SET
   *  semantics where any write renewed the marker's lifetime. */
  async hSetNX<T>(
    key: string,
    field: string,
    value: T,
    ttlSeconds: number,
  ): Promise<boolean> {
    const won = (await this.client.eval(
      "local ok = redis.call('HSETNX', KEYS[1], ARGV[1], ARGV[2]); redis.call('EXPIRE', KEYS[1], ARGV[3]); return ok",
      1,
      key,
      field,
      JSON.stringify(value),
      ttlSeconds,
    )) as number;
    return won === 1;
  }

  async hGet<T>(key: string, field: string): Promise<T | undefined> {
    const raw = await this.client.hget(key, field);
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return raw as unknown as T;
    }
  }

  async hDel(key: string, field: string): Promise<void> {
    await this.client.hdel(key, field);
  }

  /**
   * Atomic read-and-delete of a whole hash — the hash analog of getDel:
   * exactly one concurrent caller can win the fields. Returns undefined when
   * the key is missing/empty. Values are returned raw (JSON strings).
   */
  async hGetAllDel(key: string): Promise<Record<string, string> | undefined> {
    const flat = (await this.client.eval(
      "local v = redis.call('HGETALL', KEYS[1]); if #v > 0 then redis.call('DEL', KEYS[1]) end; return v",
      1,
      key,
    )) as string[];
    if (!flat || flat.length === 0) return undefined;
    const out: Record<string, string> = {};
    for (let i = 0; i < flat.length; i += 2) {
      out[flat[i]] = flat[i + 1];
    }
    return out;
  }
}
