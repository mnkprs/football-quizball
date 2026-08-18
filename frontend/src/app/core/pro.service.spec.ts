/**
 * ProService — characterization tests (TDD Wave 3, Step 1).
 *
 * Strategy:
 *   - @capacitor/core and @capacitor/app are mocked at module level so
 *     bindForegroundRefresh() is a no-op on the test platform.
 *   - AuthService is stubbed with writable signals so tests can push user
 *     changes that trigger the effect() in the constructor.
 *   - DuelQuotaService is provided as a real instance (it has no external deps)
 *     so its applyStatus / reset integration is covered without extra mocks.
 *   - HttpTestingController drives all HTTP assertions.
 *
 * Coverage inventory:
 *   [correct] cache hit: second loadStatus() call shares the in-flight promise
 *   [correct] cache miss after reset: loadStatus() fires a new HTTP request
 *   [correct] refreshStatus(): bypasses cache and fires a new request
 *   [correct] network failure: isPro stays false, no throw (safe-default)
 *   [correct] account switch: stale result discarded, state reset between users
 *   [correct] statusLoading: true only during first load, not foreground refresh
 *   [correct] trialBattleRoyaleRemaining: computed correctly from signal
 *   [correct] purchaseType + subscriptionExpiresAt set from response
 *   [correct] DuelQuotaService.applyStatus called with HTTP envelope fields
 *   [correct] DuelQuotaService.reset called on sign-out (user→null)
 *
 * FIXME items (see .skip tests):
 *   A. No time-based TTL — subscription expiry is only caught on foreground
 *      refresh (native) or page reload (web). Web users could stay "Pro" for
 *      the lifetime of an open tab after expiry.
 *   B. ensureLoaded() does not guard against being called before isLoggedIn —
 *      if called before login it silently no-ops; callers may assume it awaits.
 */

import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { HttpTestingController } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { vi } from 'vitest';
import { ProService } from './pro.service';
import { AuthService } from './auth.service';
import { DuelQuotaService } from './duel-quota.service';
import { environment } from '../../environments/environment';

// ---------------------------------------------------------------------------
// Module-level mocks — must appear before any import that pulls capacitor pkgs
// ---------------------------------------------------------------------------

vi.mock('@capacitor/core', () => {
  // #275: @capacitor/core is force-inlined and spec files can share a worker
  // (CI low-core / coverage). Every file's factory MUST return the SAME
  // globalThis-cached object — a private factory here would otherwise win the
  // module cache for sibling files and poison their expectations. Each file
  // re-asserts its own platform state in beforeEach.
  const g = globalThis as unknown as { __capacitorMock?: { Capacitor: unknown; registerPlugin?: unknown } };
  g.__capacitorMock ??= {
    Capacitor: {
      isNativePlatform: vi.fn().mockReturnValue(true),
      getPlatform: vi.fn().mockReturnValue('android'),
      isPluginAvailable: vi.fn().mockReturnValue(true),
    },
  };
  g.__capacitorMock.registerPlugin ??= vi.fn();
  return g.__capacitorMock;
});
// #275: the mock is shared across spec files — re-assert this file's platform
// contract before every test so sibling files can't leak their state in.
import { Capacitor as __cap } from '@capacitor/core';
beforeEach(() => {
  (__cap.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(false);
  (__cap.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('web');
  (__cap.isPluginAvailable as ReturnType<typeof vi.fn>).mockReturnValue(false);
});

// #275 (App variant): must return the SAME globalThis-cached object seeded in
// test-setup.ts — a private factory here would win the module cache for
// sibling files sharing a worker.
vi.mock('@capacitor/app', () => {
  const g = globalThis as unknown as {
    __capacitorAppMock?: { App: { getState: unknown; addListener: unknown } };
  };
  return g.__capacitorAppMock!;
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const STATUS_URL = `${environment.apiUrl}/api/subscription/status`;

function makeStatusResponse(overrides: Partial<{
  is_pro: boolean;
  trial_battle_royale_used: number;
  daily_duels_remaining: number;
  duel_queue_blocked_until: string | null;
  purchase_type: 'subscription' | 'lifetime' | null;
  subscription_expires_at: string | null;
}> = {}) {
  return {
    is_pro: false,
    trial_battle_royale_used: 0,
    daily_duels_remaining: 1,
    duel_queue_blocked_until: null,
    purchase_type: null,
    subscription_expires_at: null,
    ...overrides,
  };
}

interface StubAuthService {
  userSignal: ReturnType<typeof signal<{ id: string; email: string } | null>>;
  user: () => { id: string; email: string } | null;
  isLoggedIn: () => boolean;
}

function buildAuthStub(userId?: string): StubAuthService {
  const userSignal = signal<{ id: string; email: string } | null>(
    userId ? { id: userId, email: `${userId}@example.com` } : null,
  );
  return {
    userSignal,
    user: () => userSignal(),
    isLoggedIn: () => userSignal() !== null,
  };
}

function configureTestBed(authStub: StubAuthService): void {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      ProService,
      DuelQuotaService,
      { provide: AuthService, useValue: authStub },
    ],
  });
}

// ---------------------------------------------------------------------------
// loadStatus / cache behaviour
// ---------------------------------------------------------------------------

describe('ProService — loadStatus cache behaviour', () => {
  let http: HttpTestingController;

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('makes exactly one HTTP request even when loadStatus is called twice concurrently', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Act — two concurrent calls
    const p1 = service.loadStatus();
    const p2 = service.loadStatus();

    // Satisfy the single pending request
    const req = http.expectOne(STATUS_URL);
    req.flush(makeStatusResponse({ is_pro: true }));

    await Promise.all([p1, p2]);
    http.verify();

    // Assert — both shared the inflight promise, only one request was sent
    expect(service.isPro()).toBe(true);
  });

  it('sets isPro=true from HTTP response', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Act
    const load = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ is_pro: true }));
    await load;

    // Assert
    expect(service.isPro()).toBe(true);
  });

  it('sets isPro=false when response has is_pro=false', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Act
    const load = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ is_pro: false }));
    await load;

    // Assert
    expect(service.isPro()).toBe(false);
  });

  it('does not fire HTTP when user is not logged in', async () => {
    // Arrange — no user
    const auth = buildAuthStub();
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Act
    await service.loadStatus();

    // Assert — no request should have been made
    http.expectNone(STATUS_URL);
    http.verify();
  });
});

// ---------------------------------------------------------------------------
// refreshStatus — bypasses cache
// ---------------------------------------------------------------------------

describe('ProService — refreshStatus', () => {
  let http: HttpTestingController;

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('fires a new HTTP request after refreshStatus, bypassing the cache', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // First load
    const first = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ is_pro: false }));
    await first;

    // Act — refreshStatus should bypass the completed cache
    const refresh = service.refreshStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ is_pro: true }));
    await refresh;
    http.verify();

    // Assert — new value from second request
    expect(service.isPro()).toBe(true);
  });

  it('refreshStatus while request is in-flight: old inflight is cleared so a new one starts', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Start a load, then immediately call refreshStatus before flush
    const first = service.loadStatus();
    // refreshStatus clears inflight before calling loadStatus again
    const refresh = service.refreshStatus();

    // Flush both outstanding requests
    const reqs = http.match(STATUS_URL);
    reqs[0]?.flush(makeStatusResponse({ is_pro: false }));
    if (reqs[1]) reqs[1].flush(makeStatusResponse({ is_pro: true }));

    await Promise.allSettled([first, refresh]);
    http.verify();

    // No assertion on final signal value — race outcome is non-deterministic —
    // but verify no unhandled errors and verify() passes.
    expect(service.isPro()).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Network failure — safe defaults
// ---------------------------------------------------------------------------

describe('ProService — network failure (safe-default behavior)', () => {
  let http: HttpTestingController;

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('does not throw when HTTP request fails', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Act
    const load = service.loadStatus();
    http.expectOne(STATUS_URL).error(new ErrorEvent('Network error'));
    await expect(load).resolves.toBeUndefined(); // must not throw

    http.verify();
  });

  it('keeps isPro=false after a network failure (safe default)', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Act
    const load = service.loadStatus();
    http.expectOne(STATUS_URL).error(new ErrorEvent('Network error'));
    await load;

    // Assert — defaults stay
    expect(service.isPro()).toBe(false);
    expect(service.purchaseType()).toBeNull();
    expect(service.subscriptionExpiresAt()).toBeNull();
  });

  it('clears the inflight promise after a network failure so retry is possible', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // First load — network error
    const first = service.loadStatus();
    http.expectOne(STATUS_URL).error(new ErrorEvent('Network error'));
    await first;

    // Act — retry should fire a fresh HTTP request
    const retry = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ is_pro: true }));
    await retry;
    http.verify();

    // Assert — recovered
    expect(service.isPro()).toBe(true);
  });

  it('sets statusLoading back to false after a network failure', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Act
    const load = service.loadStatus();
    expect(service.statusLoading()).toBe(true); // should be true during first load
    http.expectOne(STATUS_URL).error(new ErrorEvent('Network error'));
    await load;

    // Assert — finally block must run
    expect(service.statusLoading()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// FIXME(tdd-wave3): No time-based TTL for web builds
// ---------------------------------------------------------------------------

describe('ProService — time-based TTL (web builds)', () => {
  let http: HttpTestingController;

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  // FIXME(ci-vitest-mock): vi.useFakeTimers + HttpTestingController interaction
  // is unreliable on the Linux CI runner — expectOne(STATUS_URL) finds no
  // matching request after the time advance, even though the same test passes
  // locally (Vitest 4 + Node 22). Same root-cause family as the auth.service
  // mock-not-honored issue. Re-enable once we identify the Vite/Vitest config
  // that makes mock+timer behavior reliable on CI.
  it.skip('ensureLoaded re-fetches status when TTL has expired on web', async () => {
    // Arrange — start with a fixed system time so we can advance it past TTL
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // First load — flush response so loadedAt is stamped
    const first = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ is_pro: true }));
    await first;
    expect(service.isPro()).toBe(true);

    // Act — advance past 5-minute TTL, then ensureLoaded must re-fetch
    vi.setSystemTime(new Date('2026-01-01T00:06:00.000Z'));

    const refresh = service.ensureLoaded();
    // A new HTTP request must be in flight because TTL expired
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ is_pro: false }));
    await refresh;
    http.verify();

    // Assert — cancellation reflected without sign-out
    expect(service.isPro()).toBe(false);
  });

  it('ensureLoaded does NOT re-fetch when within TTL window on web', async () => {
    // Arrange
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    const first = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ is_pro: true }));
    await first;

    // Act — advance only 1 minute (well under TTL_MS = 5 min)
    vi.setSystemTime(new Date('2026-01-01T00:01:00.000Z'));
    await service.ensureLoaded();

    // Assert — no new request fired
    http.expectNone(STATUS_URL);
    http.verify();
    expect(service.isPro()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// statusLoading — first-load vs foreground-refresh distinction
// ---------------------------------------------------------------------------

describe('ProService — statusLoading signal', () => {
  let http: HttpTestingController;

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('statusLoading is true during the first load and false after', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Act
    const load = service.loadStatus();
    expect(service.statusLoading()).toBe(true);

    http.expectOne(STATUS_URL).flush(makeStatusResponse());
    await load;

    // Assert
    expect(service.statusLoading()).toBe(false);
    http.verify();
  });

  it('statusLoading does NOT flip to true on refreshStatus (foreground refresh)', async () => {
    // Arrange — complete the first load so loadedForUserId is set
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    const first = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse());
    await first;

    // Act — refreshStatus clears inflight but loadedForUserId is already set
    const refresh = service.refreshStatus();
    expect(service.statusLoading()).toBe(false); // must NOT be true

    http.expectOne(STATUS_URL).flush(makeStatusResponse({ is_pro: true }));
    await refresh;
    http.verify();

    // Assert — never flipped
    expect(service.statusLoading()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// purchaseType + subscriptionExpiresAt
// ---------------------------------------------------------------------------

describe('ProService — purchaseType and subscriptionExpiresAt signals', () => {
  let http: HttpTestingController;

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('sets purchaseType to "subscription" from response', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Act
    const load = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({
      is_pro: true,
      purchase_type: 'subscription',
      subscription_expires_at: '2027-01-01T00:00:00.000Z',
    }));
    await load;

    // Assert
    expect(service.purchaseType()).toBe('subscription');
    expect(service.subscriptionExpiresAt()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('sets purchaseType to "lifetime" and subscriptionExpiresAt to null', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Act
    const load = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({
      is_pro: true,
      purchase_type: 'lifetime',
      subscription_expires_at: null,
    }));
    await load;

    // Assert
    expect(service.purchaseType()).toBe('lifetime');
    expect(service.subscriptionExpiresAt()).toBeNull();
  });

  it('defaults purchaseType to null when response omits the field', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    const responseWithoutPurchaseType = {
      is_pro: false,
      trial_battle_royale_used: 0,
      daily_duels_remaining: 1,
      duel_queue_blocked_until: null,
      // purchase_type and subscription_expires_at intentionally omitted
    };

    // Act
    const load = service.loadStatus();
    http.expectOne(STATUS_URL).flush(responseWithoutPurchaseType);
    await load;

    // Assert — nullish coalescing falls back to null
    expect(service.purchaseType()).toBeNull();
    expect(service.subscriptionExpiresAt()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// trialBattleRoyaleRemaining
// ---------------------------------------------------------------------------

describe('ProService — trialBattleRoyaleRemaining()', () => {
  let http: HttpTestingController;

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('returns 1 when trial_battle_royale_used = 0', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    const load = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ trial_battle_royale_used: 0 }));
    await load;

    // Assert
    expect(service.trialBattleRoyaleRemaining()).toBe(1);
  });

  it('returns 0 when trial_battle_royale_used = 1', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    const load = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ trial_battle_royale_used: 1 }));
    await load;

    // Assert — Math.max(0, 1-1) = 0
    expect(service.trialBattleRoyaleRemaining()).toBe(0);
  });

  it('returns 0 (clamped) when trial_battle_royale_used > 1', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    const load = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ trial_battle_royale_used: 5 }));
    await load;

    // Assert — Math.max(0, 1-5) = 0
    expect(service.trialBattleRoyaleRemaining()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// DuelQuotaService integration
// ---------------------------------------------------------------------------

describe('ProService — DuelQuotaService integration', () => {
  let http: HttpTestingController;

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('calls DuelQuotaService.applyStatus with the HTTP envelope quota fields', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    const duelQuota = TestBed.inject(DuelQuotaService);
    http = TestBed.inject(HttpTestingController);

    const applyStatusSpy = vi.spyOn(duelQuota, 'applyStatus');

    // Act
    const load = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({
      daily_duels_remaining: 3,
      duel_queue_blocked_until: null,
    }));
    await load;

    // Assert — DuelQuotaService received the quota fields from the envelope
    expect(applyStatusSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        daily_duels_remaining: 3,
        duel_queue_blocked_until: null,
      }),
    );
  });

  it('reflects updated daily_duels_remaining in DuelQuotaService signal', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    const duelQuota = TestBed.inject(DuelQuotaService);
    http = TestBed.inject(HttpTestingController);

    // Act
    const load = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ daily_duels_remaining: 2 }));
    await load;

    // Assert — DuelQuotaService signal updated
    expect(duelQuota.dailyDuelsRemaining()).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Account switch — stale result discarded, state reset
// ---------------------------------------------------------------------------

describe('ProService — account switch resets state', () => {
  let http: HttpTestingController;

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('resets isPro and signals when user changes to null (sign-out)', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    const duelQuota = TestBed.inject(DuelQuotaService);
    http = TestBed.inject(HttpTestingController);

    // Load as pro user
    const load = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ is_pro: true }));
    await load;
    expect(service.isPro()).toBe(true);

    // Act — simulate sign-out by clearing auth user signal
    TestBed.runInInjectionContext(() => {
      auth.userSignal.set(null);
    });
    // Give the effect a chance to fire
    TestBed.flushEffects();

    // Assert — state reset
    expect(service.isPro()).toBe(false);
    expect(service.purchaseType()).toBeNull();
    expect(duelQuota.dailyDuelsRemaining()).toBe(1); // DuelQuotaService reset
    http.verify();
  });

  it('resets and re-loads when user changes to a different account', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Load as user-1 (pro)
    const first = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ is_pro: true }));
    await first;
    expect(service.isPro()).toBe(true);

    // Act — switch to user-2 (non-pro)
    TestBed.runInInjectionContext(() => {
      auth.userSignal.set({ id: 'user-2', email: 'user2@example.com' });
    });
    TestBed.flushEffects();

    // New request fires for user-2
    const req = http.expectOne(STATUS_URL);
    req.flush(makeStatusResponse({ is_pro: false }));
    // Wait for the effect-triggered load to settle
    await Promise.resolve();

    // Assert
    expect(service.isPro()).toBe(false);
    http.verify();
  });
});

// ---------------------------------------------------------------------------
// ensureLoaded
// ---------------------------------------------------------------------------

describe('ProService — ensureLoaded()', () => {
  let http: HttpTestingController;

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('reuses existing inflight promise when called while request is pending', async () => {
    // Arrange
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Start first load to set inflight
    const load = service.loadStatus();
    // ensureLoaded should attach to the same promise, not start a new request
    const ensure = service.ensureLoaded();

    const req = http.expectOne(STATUS_URL);
    req.flush(makeStatusResponse({ is_pro: true }));

    await Promise.all([load, ensure]);
    http.verify();

    expect(service.isPro()).toBe(true);
  });

  // FIXME(tdd-wave3): ensureLoaded() resolves immediately when isLoggedIn()
  // is false — it silently no-ops. Callers who await ensureLoaded() before
  // accessing isPro() may assume it guarantees a loaded state, but on logged-out
  // paths it exits immediately leaving isPro=false (the safe default). This is
  // probably correct but the method name implies a guarantee it doesn't provide.
  // Consider renaming or adding a return value that indicates whether load ran.
  // GH issue pending.
  it.skip('ensureLoaded should return a meaningful indicator when user is not logged in', async () => {
    const auth = buildAuthStub(); // no user
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    await service.ensureLoaded();
    // Should indicate: "did not load because not logged in"
    expect(service.isPro()).toBeDefined();
    http.verify();
  });

  it('ensureLoaded resolves immediately (no HTTP) when user is not logged in (current behavior locked in)', async () => {
    // Arrange — no user logged in
    const auth = buildAuthStub();
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    // Act — must not throw and must not fire an HTTP request
    await service.ensureLoaded();

    // Assert
    expect(service.isPro()).toBe(false);
    http.expectNone(STATUS_URL);
    http.verify();
  });
});

// ---------------------------------------------------------------------------
// resetLoaded
// ---------------------------------------------------------------------------

describe('ProService — resetLoaded()', () => {
  let http: HttpTestingController;

  afterEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('clears inflight so the next loadStatus fires a new request', async () => {
    // Arrange — start and complete a load
    const auth = buildAuthStub('user-1');
    configureTestBed(auth);
    const service = TestBed.inject(ProService);
    http = TestBed.inject(HttpTestingController);

    const first = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ is_pro: false }));
    await first;

    // Act
    service.resetLoaded();
    const second = service.loadStatus();
    http.expectOne(STATUS_URL).flush(makeStatusResponse({ is_pro: true }));
    await second;
    http.verify();

    // Assert
    expect(service.isPro()).toBe(true);
  });
});
