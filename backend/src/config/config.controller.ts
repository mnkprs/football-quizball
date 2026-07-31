import { Controller, Get, Header } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { RedisService } from '../redis/redis.service';
import {
  FeatureFlagsService,
  type FeatureFlags,
} from './feature-flags.service';

interface AdConfig {
  answerReveal: { everyNthQuestion: number };
  endGame: { enabled: boolean };
  rewardedVideo: { enabled: boolean };
  firstSessionAdsDisabled: boolean;
  minIntervalMs: number;
  maxAdsPerSession: number;
  preloadOnGameStart: boolean;
}

const DEFAULT_AD_CONFIG: AdConfig = {
  answerReveal: { everyNthQuestion: 3 },
  endGame: { enabled: true },
  rewardedVideo: { enabled: false },
  firstSessionAdsDisabled: true,
  minIntervalMs: 30000,
  maxAdsPerSession: 4,
  preloadOnGameStart: true,
};

interface VersionConfig {
  minVersion: string;
  latestVersion: string;
  updateUrl: {
    ios: string;
    android: string;
  };
}

const DEFAULT_VERSION_CONFIG: VersionConfig = {
  minVersion: '0.0.0',
  latestVersion: '0.0.0',
  updateUrl: {
    ios: 'https://apps.apple.com/app/stepovr/id_PLACEHOLDER',
    android: 'https://play.google.com/store/apps/details?id=com.stepovr.app',
  },
};

@Controller('api/config')
export class ConfigController {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly redis: RedisService,
    private readonly featureFlags: FeatureFlagsService,
  ) {}

  // Config endpoints are hit on every cold app start (~100k/day in prod).
  // Each hit was a `select … from app_settings` round-trip against Supabase,
  // which is pure waste for values that change at most a few times per week.
  // 5-min Redis TTL + 5-min HTTP cache header collapses both server-side and
  // client-side load. To force-refresh after a settings change, run
  // `redis-cli del config:ad_config` (or restart the cluster — TTL caps it).
  private static readonly SETTING_TTL_SECONDS = 300;

  private async getCachedSetting<T>(
    key: string,
    fallback: T,
    parse: (raw: string) => T,
  ): Promise<T> {
    const cacheKey = `config:${key}`;
    const cached = await this.redis.get<T>(cacheKey);
    if (cached !== undefined) return cached;
    const raw = await this.supabase.getSetting(key);
    let value = fallback;
    if (raw) {
      try {
        value = parse(raw);
      } catch {
        /* fall back to default on bad JSON */
      }
    }
    await this.redis.set(cacheKey, value, ConfigController.SETTING_TTL_SECONDS);
    return value;
  }

  @Get('ads')
  @Header('Cache-Control', 'public, max-age=300')
  async getAdConfig(): Promise<AdConfig> {
    return this.getCachedSetting<AdConfig>(
      'ad_config',
      DEFAULT_AD_CONFIG,
      (raw) => ({
        ...DEFAULT_AD_CONFIG,
        ...(JSON.parse(raw) as Partial<AdConfig>),
      }),
    );
  }

  @Get('version')
  @Header('Cache-Control', 'public, max-age=300')
  async getVersionConfig(): Promise<VersionConfig> {
    return this.getCachedSetting<VersionConfig>(
      'version_config',
      DEFAULT_VERSION_CONFIG,
      (raw) => ({
        ...DEFAULT_VERSION_CONFIG,
        ...(JSON.parse(raw) as Partial<VersionConfig>),
      }),
    );
  }

  // Flags live in FeatureFlagsService so the SERVER can gate on them too
  // (client-side gating alone is decoration). Same Redis key + TTL, so this
  // endpoint's behaviour is unchanged.
  @Get('feature-flags')
  @Header('Cache-Control', 'public, max-age=300')
  async getFeatureFlags(): Promise<FeatureFlags> {
    return this.featureFlags.getFlags();
  }
}
