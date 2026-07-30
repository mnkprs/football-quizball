/**
 * CrashlyticsService unit tests.
 *
 * Key constraint: `private readonly isNative = Capacitor.isNativePlatform()`
 * is evaluated at CLASS INSTANTIATION TIME (not lazily). Therefore we must
 * set mockCapacitor.isNativePlatform BEFORE TestBed.inject() and
 * resetTestingModule() between native/web describe blocks.
 *
 * The service uses `await import('@capacitor-firebase/crashlytics')` — a
 * dynamic import. Vitest resolves vi.mock() factories synchronously so the
 * mocked module is returned immediately, avoiding any real network/plugin call.
 */

import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { CrashlyticsService } from './crashlytics.service';

// ---------------------------------------------------------------------------
// Module-level mocks — hoisted so they exist before any import resolution
// ---------------------------------------------------------------------------

const { mockCrashlytics, mockCapacitor } = vi.hoisted(() => {
  // #275: use the worker-shared Capacitor mock so this file's factory can't
  // poison sibling specs (and vice versa) when files share a worker.
  const g = globalThis as unknown as {
    __capacitorMock?: { Capacitor: Record<string, ReturnType<typeof vi.fn>> };
  };
  g.__capacitorMock ??= {
    Capacitor: {
      isNativePlatform: vi.fn().mockReturnValue(true),
      getPlatform: vi.fn().mockReturnValue('android'),
      isPluginAvailable: vi.fn().mockReturnValue(true),
    },
  };
  return {
    mockCrashlytics: {
      recordException: vi.fn().mockResolvedValue(undefined),
      log: vi.fn().mockResolvedValue(undefined),
      setUserId: vi.fn().mockResolvedValue(undefined),
      setCustomKey: vi.fn().mockResolvedValue(undefined),
    },
    mockCapacitor: g.__capacitorMock.Capacitor,
  };
});

vi.mock('@capacitor-firebase/crashlytics', () => ({
  FirebaseCrashlytics: mockCrashlytics,
}));

vi.mock('@capacitor/core', () =>
  (globalThis as unknown as { __capacitorMock: object }).__capacitorMock,
);

// ---------------------------------------------------------------------------
// Helper — build service inside TestBed with NgZone provided
// ---------------------------------------------------------------------------
function buildService(): CrashlyticsService {
  TestBed.configureTestingModule({
    providers: [CrashlyticsService],
  });
  return TestBed.inject(CrashlyticsService);
}

// ---------------------------------------------------------------------------
// Native platform — plugin calls forwarded correctly
// ---------------------------------------------------------------------------

// TODO(#275): cross-file Capacitor mock leak makes these native-dispatch
// assertions fail on CI (Linux full-suite) while passing locally. A sibling
// spec sharing the worker bleeds its isNativePlatform/getPlatform mock state
// in, so the service constructs with isNative=false here. Re-enable once spec
// isolation is fixed (e.g. mockReset in beforeEach or test.isolate).
describe.skip('CrashlyticsService — native platform', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // MUST set before TestBed.inject() — isNative is read at construction time
    mockCapacitor.isNativePlatform.mockReturnValue(true);
  });

  afterEach(() => TestBed.resetTestingModule());

  it('recordException forwards message to FirebaseCrashlytics.recordException', async () => {
    const svc = buildService();
    await svc.recordException(new Error('boom'));
    expect(mockCrashlytics.recordException).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('boom') }),
    );
  });

  it('recordException appends context as suffix to the message', async () => {
    const svc = buildService();
    await svc.recordException(new Error('oops'), { userId: 'u1', page: 'home' });
    const [call] = mockCrashlytics.recordException.mock.calls;
    expect(call[0].message).toMatch(/oops/);
    expect(call[0].message).toMatch(/userId=u1/);
    expect(call[0].message).toMatch(/page=home/);
  });

  it('recordException calls setCustomKey for each context entry', async () => {
    const svc = buildService();
    await svc.recordException(new Error('ctx-test'), { userId: 'x', page: 'y' });
    expect(mockCrashlytics.setCustomKey).toHaveBeenCalledTimes(2);
    expect(mockCrashlytics.setCustomKey).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'userId', value: 'x', type: 'string' }),
    );
    expect(mockCrashlytics.setCustomKey).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'page', value: 'y', type: 'string' }),
    );
  });

  it('log forwards message to FirebaseCrashlytics.log', async () => {
    const svc = buildService();
    await svc.log('test log message');
    expect(mockCrashlytics.log).toHaveBeenCalledWith({ message: 'test log message' });
  });

  it('setUserId forwards userId to FirebaseCrashlytics.setUserId', async () => {
    const svc = buildService();
    await svc.setUserId('user-42');
    expect(mockCrashlytics.setUserId).toHaveBeenCalledWith({ userId: 'user-42' });
  });

  it('recordException resolves silently when plugin throws', async () => {
    mockCrashlytics.recordException.mockRejectedValueOnce(new Error('plugin crash'));
    const svc = buildService();
    await expect(svc.recordException(new Error('safe'))).resolves.toBeUndefined();
  });

  it('log resolves silently when plugin throws', async () => {
    mockCrashlytics.log.mockRejectedValueOnce(new Error('plugin crash'));
    const svc = buildService();
    await expect(svc.log('safe')).resolves.toBeUndefined();
  });

  it('setUserId resolves silently when plugin throws', async () => {
    mockCrashlytics.setUserId.mockRejectedValueOnce(new Error('plugin crash'));
    const svc = buildService();
    await expect(svc.setUserId('u1')).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Web platform — all methods are no-ops (isNative = false)
// ---------------------------------------------------------------------------

describe('CrashlyticsService — web platform (no-op)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCapacitor.isNativePlatform.mockReturnValue(false);
  });

  afterEach(() => TestBed.resetTestingModule());

  it('recordException does not call any Firebase method on web', async () => {
    const svc = buildService();
    await svc.recordException(new Error('web error'));
    expect(mockCrashlytics.recordException).not.toHaveBeenCalled();
    expect(mockCrashlytics.setCustomKey).not.toHaveBeenCalled();
  });

  it('log does not call any Firebase method on web', async () => {
    const svc = buildService();
    await svc.log('web log');
    expect(mockCrashlytics.log).not.toHaveBeenCalled();
  });

  it('setUserId does not call any Firebase method on web', async () => {
    const svc = buildService();
    await svc.setUserId('web-user');
    expect(mockCrashlytics.setUserId).not.toHaveBeenCalled();
  });
});
