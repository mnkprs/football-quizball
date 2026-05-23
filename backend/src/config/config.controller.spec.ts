/**
 * ConfigController characterization tests.
 *
 * Three endpoints — all public (no auth required):
 *   GET /api/config/ads          → AdConfig shape
 *   GET /api/config/version      → VersionConfig shape
 *   GET /api/config/feature-flags → FeatureFlags shape
 *
 * Key acceptance criteria (Wave 3 Step 5):
 *   1. Response shape is stable — explicit .toHaveProperty() for every field
 *      clients depend on.
 *   2. Auth-optional — works with AND without bearer token (public endpoint).
 *   3. Redis cache hit path: no Supabase round-trip.
 *   4. Redis miss path: reads from Supabase, populates cache.
 *   5. Bad JSON in Supabase falls back to defaults.
 *
 * Mocking strategy:
 *   - SupabaseService: stub with getSetting() as jest.fn()
 *   - RedisService: stub with get() and set() as jest.fn()
 *   - Controller is instantiated directly (no NestJS module) to match the
 *     admin.controller.spec.ts pattern used in this project.
 */

import { ConfigController } from './config.controller';
import { AuthGuard } from '../auth/auth.guard';

// ---------------------------------------------------------------------------
// Stub factories
// ---------------------------------------------------------------------------

function makeRedis(
  overrides: Partial<{ get: jest.Mock; set: jest.Mock; del: jest.Mock }> = {},
) {
  return {
    get: jest.fn().mockResolvedValue(undefined), // cache miss by default
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function makeSupabase(overrides: Partial<{ getSetting: jest.Mock }> = {}) {
  return {
    getSetting: jest.fn().mockResolvedValue(null), // no override by default → defaults
    ...overrides,
  };
}

function makeController(
  redisOverrides?: Parameters<typeof makeRedis>[0],
  supabaseOverrides?: Parameters<typeof makeSupabase>[0],
): ConfigController {
  return new ConfigController(
    makeSupabase(supabaseOverrides) as any,
    makeRedis(redisOverrides) as any,
  );
}

// ---------------------------------------------------------------------------
// GET /api/config/ads — response shape
// ---------------------------------------------------------------------------

describe('ConfigController — GET /api/config/ads', () => {
  it('returns AdConfig with all required top-level fields', async () => {
    const ctrl = makeController();
    const result = await ctrl.getAdConfig();

    expect(result).toHaveProperty('answerReveal');
    expect(result).toHaveProperty('endGame');
    expect(result).toHaveProperty('rewardedVideo');
    expect(result).toHaveProperty('firstSessionAdsDisabled');
  });

  it('answerReveal has everyNthQuestion field', async () => {
    const ctrl = makeController();
    const result = await ctrl.getAdConfig();

    expect(result.answerReveal).toHaveProperty('everyNthQuestion');
    expect(typeof result.answerReveal.everyNthQuestion).toBe('number');
  });

  it('endGame has enabled field', async () => {
    const ctrl = makeController();
    const result = await ctrl.getAdConfig();

    expect(result.endGame).toHaveProperty('enabled');
    expect(typeof result.endGame.enabled).toBe('boolean');
  });

  it('rewardedVideo has enabled field', async () => {
    const ctrl = makeController();
    const result = await ctrl.getAdConfig();

    expect(result.rewardedVideo).toHaveProperty('enabled');
    expect(typeof result.rewardedVideo.enabled).toBe('boolean');
  });

  it('firstSessionAdsDisabled is a boolean', async () => {
    const ctrl = makeController();
    const result = await ctrl.getAdConfig();

    expect(typeof result.firstSessionAdsDisabled).toBe('boolean');
  });

  it('returns defaults when Supabase has no override', async () => {
    const ctrl = makeController();
    const result = await ctrl.getAdConfig();

    expect(result.answerReveal.everyNthQuestion).toBe(3);
    expect(result.endGame.enabled).toBe(true);
    expect(result.rewardedVideo.enabled).toBe(false);
    expect(result.firstSessionAdsDisabled).toBe(true);
  });

  it('returns cached value without hitting Supabase when Redis has data', async () => {
    const cachedAd = {
      answerReveal: { everyNthQuestion: 5 },
      endGame: { enabled: false },
      rewardedVideo: { enabled: true },
      firstSessionAdsDisabled: false,
    };
    const supabase = makeSupabase();
    const redis = makeRedis({ get: jest.fn().mockResolvedValue(cachedAd) });
    const ctrl = new ConfigController(supabase as any, redis as any);

    const result = await ctrl.getAdConfig();

    expect(result).toEqual(cachedAd);
    expect(supabase.getSetting).not.toHaveBeenCalled();
  });

  it('merges Supabase override with defaults (partial override)', async () => {
    const supabase = makeSupabase({
      getSetting: jest
        .fn()
        .mockResolvedValue(
          JSON.stringify({ answerReveal: { everyNthQuestion: 10 } }),
        ),
    });
    const ctrl = new ConfigController(supabase as any, makeRedis() as any);

    const result = await ctrl.getAdConfig();

    expect(result.answerReveal.everyNthQuestion).toBe(10);
    // Other fields keep defaults
    expect(result.endGame.enabled).toBe(true);
  });

  it('falls back to defaults when Supabase returns invalid JSON', async () => {
    const supabase = makeSupabase({
      getSetting: jest.fn().mockResolvedValue('not-valid-json{{{'),
    });
    const ctrl = new ConfigController(supabase as any, makeRedis() as any);

    const result = await ctrl.getAdConfig();

    // Must not throw — falls back to defaults
    expect(result.answerReveal.everyNthQuestion).toBe(3);
  });

  it('populates Redis cache after Supabase read', async () => {
    const redis = makeRedis();
    const ctrl = new ConfigController(makeSupabase() as any, redis as any);

    await ctrl.getAdConfig();

    expect(redis.set).toHaveBeenCalledWith(
      'config:ad_config',
      expect.anything(),
      300,
    );
  });
});

// ---------------------------------------------------------------------------
// GET /api/config/version — response shape
// ---------------------------------------------------------------------------

describe('ConfigController — GET /api/config/version', () => {
  it('returns VersionConfig with all required fields', async () => {
    const ctrl = makeController();
    const result = await ctrl.getVersionConfig();

    expect(result).toHaveProperty('minVersion');
    expect(result).toHaveProperty('latestVersion');
    expect(result).toHaveProperty('updateUrl');
    expect(result.updateUrl).toHaveProperty('ios');
    expect(result.updateUrl).toHaveProperty('android');
  });

  it('minVersion and latestVersion are strings', async () => {
    const ctrl = makeController();
    const result = await ctrl.getVersionConfig();

    expect(typeof result.minVersion).toBe('string');
    expect(typeof result.latestVersion).toBe('string');
  });

  it('updateUrl.ios is a string URL', async () => {
    const ctrl = makeController();
    const result = await ctrl.getVersionConfig();

    expect(typeof result.updateUrl.ios).toBe('string');
    expect(result.updateUrl.ios).toMatch(/^https:\/\//);
  });

  it('updateUrl.android is a string URL', async () => {
    const ctrl = makeController();
    const result = await ctrl.getVersionConfig();

    expect(typeof result.updateUrl.android).toBe('string');
    expect(result.updateUrl.android).toMatch(/^https:\/\//);
  });

  it('returns defaults when no Supabase override', async () => {
    const ctrl = makeController();
    const result = await ctrl.getVersionConfig();

    expect(result.minVersion).toBe('0.0.0');
    expect(result.latestVersion).toBe('0.0.0');
  });

  it('returns cached version config without Supabase call', async () => {
    const cached = {
      minVersion: '1.0.0',
      latestVersion: '2.0.0',
      updateUrl: {
        ios: 'https://ios.example.com',
        android: 'https://android.example.com',
      },
    };
    const supabase = makeSupabase();
    const redis = makeRedis({ get: jest.fn().mockResolvedValue(cached) });
    const ctrl = new ConfigController(supabase as any, redis as any);

    const result = await ctrl.getVersionConfig();

    expect(result).toEqual(cached);
    expect(supabase.getSetting).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// GET /api/config/feature-flags — response shape
// ---------------------------------------------------------------------------

describe('ConfigController — GET /api/config/feature-flags', () => {
  it('returns FeatureFlags with modes, maintenance, and purchases', async () => {
    const ctrl = makeController();
    const result = await ctrl.getFeatureFlags();

    expect(result).toHaveProperty('modes');
    expect(result).toHaveProperty('maintenance');
    expect(result).toHaveProperty('purchases');
  });

  it('modes has all 8 game mode flags', async () => {
    const ctrl = makeController();
    const { modes } = await ctrl.getFeatureFlags();

    expect(modes).toHaveProperty('battleRoyale');
    expect(modes).toHaveProperty('duel');
    expect(modes).toHaveProperty('solo');
    expect(modes).toHaveProperty('blitz');
    expect(modes).toHaveProperty('mayhem');
    expect(modes).toHaveProperty('logoQuiz');
    expect(modes).toHaveProperty('twoPlayer');
    expect(modes).toHaveProperty('daily');
  });

  it('all mode flags are booleans', async () => {
    const ctrl = makeController();
    const { modes } = await ctrl.getFeatureFlags();

    for (const [key, val] of Object.entries(modes)) {
      (expect(typeof val).toBe('boolean'), `${key} should be a boolean`);
    }
  });

  it('maintenance has enabled and message fields', async () => {
    const ctrl = makeController();
    const { maintenance } = await ctrl.getFeatureFlags();

    expect(maintenance).toHaveProperty('enabled');
    expect(maintenance).toHaveProperty('message');
    expect(typeof maintenance.enabled).toBe('boolean');
    expect(typeof maintenance.message).toBe('string');
  });

  it('purchases has enabled field', async () => {
    const ctrl = makeController();
    const { purchases } = await ctrl.getFeatureFlags();

    expect(purchases).toHaveProperty('enabled');
    expect(typeof purchases.enabled).toBe('boolean');
  });

  it('all modes enabled and maintenance disabled by default', async () => {
    const ctrl = makeController();
    const result = await ctrl.getFeatureFlags();

    expect(result.modes.battleRoyale).toBe(true);
    expect(result.modes.duel).toBe(true);
    expect(result.modes.solo).toBe(true);
    expect(result.modes.blitz).toBe(true);
    expect(result.modes.mayhem).toBe(true);
    expect(result.modes.logoQuiz).toBe(true);
    expect(result.modes.twoPlayer).toBe(true);
    expect(result.modes.daily).toBe(true);
    expect(result.maintenance.enabled).toBe(false);
    expect(result.purchases.enabled).toBe(true);
  });

  it('deep-merges partial modes override from Supabase', async () => {
    const supabase = makeSupabase({
      getSetting: jest
        .fn()
        .mockResolvedValue(JSON.stringify({ modes: { battleRoyale: false } })),
    });
    const ctrl = new ConfigController(supabase as any, makeRedis() as any);

    const result = await ctrl.getFeatureFlags();

    expect(result.modes.battleRoyale).toBe(false);
    // Other modes keep defaults
    expect(result.modes.duel).toBe(true);
    expect(result.modes.solo).toBe(true);
  });

  it('returns defaults when Supabase returns non-object override', async () => {
    const supabase = makeSupabase({
      getSetting: jest.fn().mockResolvedValue(JSON.stringify('invalid-string')),
    });
    const ctrl = new ConfigController(supabase as any, makeRedis() as any);

    const result = await ctrl.getFeatureFlags();

    // Non-object override → mergeFeatureFlags returns defaults
    expect(result.modes.battleRoyale).toBe(true);
    expect(result.maintenance.enabled).toBe(false);
  });

  it('returns cached feature flags without Supabase call', async () => {
    const cached = {
      modes: {
        battleRoyale: false,
        duel: true,
        solo: true,
        blitz: true,
        mayhem: true,
        logoQuiz: true,
        twoPlayer: true,
        daily: true,
      },
      maintenance: { enabled: true, message: 'Down for maintenance' },
      purchases: { enabled: false },
    };
    const supabase = makeSupabase();
    const redis = makeRedis({ get: jest.fn().mockResolvedValue(cached) });
    const ctrl = new ConfigController(supabase as any, redis as any);

    const result = await ctrl.getFeatureFlags();

    expect(result).toEqual(cached);
    expect(supabase.getSetting).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Auth-optional verification
// The config endpoints must NOT carry AuthGuard — they are public.
// Clients call them on cold start before logging in.
// ---------------------------------------------------------------------------

describe('ConfigController — auth-optional (public endpoints)', () => {
  const GUARDS_METADATA = '__guards__';

  function guardsOnMethod(methodName: keyof ConfigController): unknown[] {
    return (
      (Reflect.getMetadata(
        GUARDS_METADATA,
        ConfigController.prototype[methodName] as object,
      ) as unknown[]) ?? []
    );
  }

  it('getAdConfig does NOT carry @UseGuards(AuthGuard)', () => {
    expect(guardsOnMethod('getAdConfig')).not.toContain(AuthGuard);
  });

  it('getVersionConfig does NOT carry @UseGuards(AuthGuard)', () => {
    expect(guardsOnMethod('getVersionConfig')).not.toContain(AuthGuard);
  });

  it('getFeatureFlags does NOT carry @UseGuards(AuthGuard)', () => {
    expect(guardsOnMethod('getFeatureFlags')).not.toContain(AuthGuard);
  });
});
