import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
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
    this.client = new Redis(url, { maxRetriesPerRequest: null });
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
   * Acquires a distributed lock using SET NX EX.
   * Returns true if the lock was acquired, false if already held.
   */
  async acquireLock(lockKey: string, ttlSeconds: number): Promise<boolean> {
    const result = await this.client.set(lockKey, '1', 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }

  async releaseLock(lockKey: string): Promise<void> {
    await this.client.del(lockKey);
  }
}
