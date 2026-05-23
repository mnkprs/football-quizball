import { Injectable } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';

/** Result type returned by {@link SessionStoreService.setIfNotExists}. */
export interface SetIfNotExistsResult<T> {
  /** `true` when the key was written (it was absent); `false` when it already existed. */
  written: boolean;
  /**
   * The value that was already stored when `written` is `false`.
   * `undefined` when `written` is `true` (nothing was there before).
   *
   * Note: populated via a follow-up `GET` after the NX check, so there is a
   * narrow TOCTOU window if the key expires between the two commands.
   */
  existing: T | undefined;
}

@Injectable()
export class SessionStoreService {
  constructor(private readonly redisService: RedisService) {}

  get<T>(key: string): Promise<T | undefined> {
    return this.redisService.get<T>(key);
  }

  set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    return this.redisService.set(key, value, ttlSeconds);
  }

  /**
   * Writes `value` to `key` only if the key does not already exist.
   * Uses Redis `SET key value NX EX <ttl>` semantics (first-write-wins).
   *
   * Returns `{ written: true, existing: undefined }` when the key was absent
   * and has now been stored, or `{ written: false, existing: <currentValue> }`
   * when the key was already present (the write is a no-op).
   *
   * Use this for dedup / anti-replay scenarios where a replayed request must
   * not overwrite the authoritative first write.
   */
  async setIfNotExists<T>(
    key: string,
    value: T,
    ttlSeconds: number,
  ): Promise<SetIfNotExistsResult<T>> {
    const written = await this.redisService.setNX(key, value, ttlSeconds);
    if (written) {
      return { written: true, existing: undefined };
    }
    const existing = await this.redisService.get<T>(key);
    return { written: false, existing };
  }

  del(key: string): Promise<void> {
    return this.redisService.del(key);
  }
}
