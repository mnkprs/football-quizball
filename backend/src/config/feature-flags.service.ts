import { Injectable } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { RedisService } from '../redis/redis.service';

/**
 * Remote kill-switch and mode-availability flags for shipped native builds.
 * Default = everything enabled. Flip a value by upserting
 * `app_settings.feature_flags`; partial overrides are deep-merged with
 * defaults so a stored `{"powers":{"duel":true}}` leaves the rest intact.
 *
 * Extracted from ConfigController (which still serves them to clients) so the
 * SERVER can gate on a flag too. Client-side gating alone is decoration: a
 * modded client would simply call the endpoint anyway.
 */
export interface FeatureFlags {
  modes: {
    battleRoyale: boolean;
    duel: boolean;
    solo: boolean;
    blitz: boolean;
    mayhem: boolean;
    logoQuiz: boolean;
    twoPlayer: boolean;
    daily: boolean;
  };
  maintenance: {
    enabled: boolean;
    message: string;
  };
  purchases: {
    enabled: boolean;
  };
  /**
   * Powers rollout. `normal` gates solo NORMAL (the ±Score mode, where powers
   * are the core loop — Monetization v3) and normal logo quiz (unrated since
   * 2026-12); `ranked` is the legacy ELO-surface flag; `duel` gates duel
   * powers and ships dark. The normal/ranked gates are read by the client
   * only; the server enforces just the per-mode allowlist and hardcore 403.
   */
  powers: {
    normal: boolean;
    ranked: boolean;
    duel: boolean;
  };
}

export const DEFAULT_FEATURE_FLAGS: FeatureFlags = {
  modes: {
    battleRoyale: true,
    duel: true,
    solo: true,
    blitz: true,
    mayhem: true,
    logoQuiz: true,
    twoPlayer: true,
    daily: true,
  },
  maintenance: {
    enabled: false,
    message: '',
  },
  purchases: {
    enabled: true,
  },
  powers: {
    normal: true,
    ranked: false,
    duel: false,
  },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function mergeFeatureFlags(override: unknown): FeatureFlags {
  if (!isPlainObject(override)) return DEFAULT_FEATURE_FLAGS;
  const modes = isPlainObject(override['modes']) ? override['modes'] : {};
  const maintenance = isPlainObject(override['maintenance'])
    ? override['maintenance']
    : {};
  const purchases = isPlainObject(override['purchases'])
    ? override['purchases']
    : {};
  const powers = isPlainObject(override['powers']) ? override['powers'] : {};
  return {
    modes: {
      ...DEFAULT_FEATURE_FLAGS.modes,
      ...modes,
    } as FeatureFlags['modes'],
    maintenance: {
      ...DEFAULT_FEATURE_FLAGS.maintenance,
      ...maintenance,
    } as FeatureFlags['maintenance'],
    purchases: {
      ...DEFAULT_FEATURE_FLAGS.purchases,
      ...purchases,
    } as FeatureFlags['purchases'],
    powers: {
      ...DEFAULT_FEATURE_FLAGS.powers,
      ...powers,
    } as FeatureFlags['powers'],
  };
}

@Injectable()
export class FeatureFlagsService {
  /** Matches the client-facing Cache-Control on GET /api/config/feature-flags,
   *  so a flip propagates to server and clients on the same 5-minute horizon.
   *  Force-refresh with `redis-cli del config:feature_flags`. */
  private static readonly TTL_SECONDS = 300;

  constructor(
    private readonly supabase: SupabaseService,
    private readonly redis: RedisService,
  ) {}

  async getFlags(): Promise<FeatureFlags> {
    const cacheKey = 'config:feature_flags';
    const cached = await this.redis.get<FeatureFlags>(cacheKey);
    if (cached !== undefined) return cached;
    const raw = await this.supabase.getSetting('feature_flags');
    let value = DEFAULT_FEATURE_FLAGS;
    if (raw) {
      try {
        value = mergeFeatureFlags(JSON.parse(raw));
      } catch {
        /* fall back to defaults on bad JSON */
      }
    }
    await this.redis.set(cacheKey, value, FeatureFlagsService.TTL_SECONDS);
    return value;
  }

  /** Convenience gate for a single powers flag. */
  async powersEnabled(surface: keyof FeatureFlags['powers']): Promise<boolean> {
    return (await this.getFlags()).powers[surface] === true;
  }
}
