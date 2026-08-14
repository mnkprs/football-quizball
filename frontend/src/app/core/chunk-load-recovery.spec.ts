/**
 * ChunkLoadRecoveryService — stale-deploy chunk-load recovery.
 *
 * Regression cover for the Sentry issue "TypeError: Failed to fetch dynamically
 * imported module: https://stepover.xyz/chunk-*.js" (JAVASCRIPT-ANGULAR-5,
 * /privacy): a deploy renamed the hashed chunks under a client still running
 * the previous build, its lazy import 404'd, and the route died with no
 * recovery path.
 *
 * The reload is the dangerous half of the fix, so most of these specs pin down
 * when it must NOT fire.
 */

import { TestBed } from '@angular/core/testing';
import { SwUpdate } from '@angular/service-worker';
import { vi } from 'vitest';

vi.mock('@capacitor/core', () => {
  // #275: @capacitor/core is force-inlined and spec files can share a worker.
  // Every file's factory MUST return the SAME globalThis-cached object.
  const g = globalThis as unknown as { __capacitorMock?: { Capacitor: unknown; registerPlugin?: unknown } };
  g.__capacitorMock ??= {
    Capacitor: {
      isNativePlatform: vi.fn().mockReturnValue(false),
      getPlatform: vi.fn().mockReturnValue('web'),
      isPluginAvailable: vi.fn().mockReturnValue(false),
    },
  };
  g.__capacitorMock.registerPlugin ??= vi.fn();
  return g.__capacitorMock;
});

import { Capacitor as __cap } from '@capacitor/core';
import {
  ChunkLoadRecoveryService,
  RELOAD_COOLDOWN_MS,
  isChunkLoadError,
  shouldAttemptRecovery,
} from './chunk-load-recovery';

// ---------------------------------------------------------------------------
// isChunkLoadError — the predicate that gates every reload
// ---------------------------------------------------------------------------

describe('isChunkLoadError', () => {
  it.each([
    // The exact string from JAVASCRIPT-ANGULAR-5.
    'Failed to fetch dynamically imported module: https://stepover.xyz/chunk-43JUGCI2.js',
    'error loading dynamically imported module',
    'Importing a module script failed.',
    'Unable to load module',
    'Loading chunk 42 failed.',
    'Loading CSS chunk 7 failed.',
  ])('matches %s', (message) => {
    expect(isChunkLoadError(new Error(message))).toBe(true);
  });

  it('matches a ChunkLoadError by name even without module wording', () => {
    const err = Object.assign(new Error('boom'), { name: 'ChunkLoadError' });
    expect(isChunkLoadError(err)).toBe(true);
  });

  it.each([
    // The critical negative: a dead API call must never reload the app.
    'Failed to fetch',
    'TypeError: NetworkError when attempting to fetch resource.',
    'getLeaderboard failed: column profiles.leaderboard_consent_at does not exist',
    'Cannot read properties of undefined',
  ])('does not match %s', (message) => {
    expect(isChunkLoadError(new Error(message))).toBe(false);
  });

  it('does not match null/undefined/empty errors', () => {
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
    expect(isChunkLoadError({})).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// shouldAttemptRecovery — the pure refusal rules
// ---------------------------------------------------------------------------

describe('shouldAttemptRecovery', () => {
  const base = { isNative: false, online: true, lastAttemptAt: null, now: 1_000_000 };

  it('allows a first attempt on a web client that is online', () => {
    expect(shouldAttemptRecovery(base)).toBe(true);
  });

  it('refuses on native — bundled chunks are identical after a reload', () => {
    expect(shouldAttemptRecovery({ ...base, isNative: true })).toBe(false);
  });

  it('refuses while offline — a page load will fare no better', () => {
    expect(shouldAttemptRecovery({ ...base, online: false })).toBe(false);
  });

  it('refuses inside the cooldown — the previous reload did not fix it', () => {
    expect(
      shouldAttemptRecovery({ ...base, lastAttemptAt: base.now - (RELOAD_COOLDOWN_MS - 1) }),
    ).toBe(false);
  });

  it('allows again past the cooldown — a later deploy is recoverable', () => {
    expect(
      shouldAttemptRecovery({ ...base, lastAttemptAt: base.now - RELOAD_COOLDOWN_MS }),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

describe('ChunkLoadRecoveryService', () => {
  let reload: ReturnType<typeof vi.fn>;
  let swUpdate: { isEnabled: boolean; checkForUpdate: ReturnType<typeof vi.fn>; activateUpdate: ReturnType<typeof vi.fn> };

  const chunkError = () =>
    new Error('Failed to fetch dynamically imported module: https://stepover.xyz/chunk-43JUGCI2.js');

  /** Overrides the reload seam so the spec never navigates the test document. */
  class TestableRecovery extends ChunkLoadRecoveryService {
    protected override reloadNow(): void {
      reload();
    }
  }

  function makeService(): ChunkLoadRecoveryService {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: ChunkLoadRecoveryService, useClass: TestableRecovery },
        { provide: SwUpdate, useValue: swUpdate },
      ],
    });
    return TestBed.inject(ChunkLoadRecoveryService);
  }

  /** Let the async reload path (checkForUpdate → activateUpdate) drain. */
  const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

  beforeEach(() => {
    TestBed.resetTestingModule();
    sessionStorage.clear();
    (__cap.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(false);

    reload = vi.fn();

    swUpdate = {
      isEnabled: false,
      checkForUpdate: vi.fn().mockResolvedValue(false),
      activateUpdate: vi.fn().mockResolvedValue(true),
    };
  });

  afterEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('reloads on a chunk-load error and reports that it did', async () => {
    const service = makeService();

    expect(service.handle(chunkError())).toBe(true);
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('ignores an unrelated error', async () => {
    const service = makeService();

    expect(service.handle(new Error('Failed to fetch'))).toBe(false);
    await flush();
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload twice for a chunk that stays missing', async () => {
    const service = makeService();

    expect(service.handle(chunkError())).toBe(true);
    // The reloaded document hits the same missing chunk; a fresh service
    // instance reads the guard the first one persisted.
    const afterReload = makeService();
    expect(afterReload.handle(chunkError())).toBe(false);

    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload on native', async () => {
    (__cap.isNativePlatform as ReturnType<typeof vi.fn>).mockReturnValue(true);
    const service = makeService();

    expect(service.handle(chunkError())).toBe(false);
    await flush();
    expect(reload).not.toHaveBeenCalled();
  });

  it('activates a staged service-worker version before reloading', async () => {
    swUpdate.isEnabled = true;
    swUpdate.checkForUpdate.mockResolvedValue(true);
    const service = makeService();

    service.handle(chunkError());
    await flush();

    // Without activation ngsw re-serves the stale shell and the reload is wasted.
    expect(swUpdate.activateUpdate).toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('still reloads when the service worker is wedged', async () => {
    swUpdate.isEnabled = true;
    swUpdate.checkForUpdate.mockRejectedValue(new Error('SW unreachable'));
    const service = makeService();

    service.handle(chunkError());
    await flush();

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('refuses to reload when sessionStorage cannot persist the loop guard', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    const service = makeService();

    expect(service.handle(chunkError())).toBe(false);
    await flush();
    expect(reload).not.toHaveBeenCalled();
  });
});
