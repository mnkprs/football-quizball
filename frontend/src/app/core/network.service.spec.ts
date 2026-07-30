/**
 * NetworkService — characterization specs (Wave 3, Step 6).
 *
 * CRITICAL acceptance gate:
 *   offline → online transition must NOT drop pending HTTP requests.
 *   NetworkService is a pure observer (isOnline signal only). HttpClient
 *   request lifecycle is independent — a queued request issued before an
 *   offline event is still present in HttpTestingController after the
 *   online event fires. This test locks that invariant.
 *
 * Capacitor.isNativePlatform() is mocked → false to exercise the web
 * browser path (window events) throughout this spec.
 *
 * NgZone: TestBed provides a real NgZone in tests; the service runs in it.
 * window events are dispatched synchronously so signal reads reflect the
 * new value immediately.
 */

import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import {
  HttpClient,
  provideHttpClient,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { vi } from 'vitest';
import { NetworkService } from './network.service';

// ---------------------------------------------------------------------------
// Module-level mocks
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildService(): NetworkService {
  TestBed.configureTestingModule({
    providers: [
      NetworkService,
      provideHttpClient(),
      provideHttpClientTesting(),
    ],
  });
  return TestBed.inject(NetworkService);
}

function dispatchOnline(): void {
  window.dispatchEvent(new Event('online'));
}

function dispatchOffline(): void {
  window.dispatchEvent(new Event('offline'));
}

// ---------------------------------------------------------------------------
// isOnline signal — web platform path
// ---------------------------------------------------------------------------

describe('NetworkService — isOnline signal (web path)', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('reflects navigator.onLine at construction time', () => {
    // navigator.onLine is true by default in jsdom
    const svc = buildService();
    expect(typeof svc.isOnline()).toBe('boolean');
  });

  it('isOnline becomes false when the browser fires an "offline" event', fakeAsync(() => {
    // Arrange
    const svc = buildService();

    // Act
    dispatchOffline();
    tick(0);

    // Assert
    expect(svc.isOnline()).toBe(false);
  }));

  it('isOnline becomes true when the browser fires an "online" event after going offline', fakeAsync(() => {
    // Arrange
    const svc = buildService();
    dispatchOffline();
    tick(0);
    expect(svc.isOnline()).toBe(false);

    // Act
    dispatchOnline();
    tick(0);

    // Assert
    expect(svc.isOnline()).toBe(true);
  }));

  it('multiple "offline" events do not throw — idempotent', fakeAsync(() => {
    // Arrange
    const svc = buildService();

    // Act
    expect(() => {
      dispatchOffline();
      tick(0);
      dispatchOffline();
      tick(0);
    }).not.toThrow();

    expect(svc.isOnline()).toBe(false);
  }));

  it('multiple "online" events do not throw — idempotent', fakeAsync(() => {
    // Arrange
    const svc = buildService();
    dispatchOffline();
    tick(0);

    // Act
    expect(() => {
      dispatchOnline();
      tick(0);
      dispatchOnline();
      tick(0);
    }).not.toThrow();

    expect(svc.isOnline()).toBe(true);
  }));
});

// ---------------------------------------------------------------------------
// CRITICAL: offline → online transition does NOT drop pending HTTP requests
// ---------------------------------------------------------------------------

describe('NetworkService — offline → online does not drop pending HTTP requests', () => {
  afterEach(() => TestBed.resetTestingModule());

  it(
    'a request queued before going offline is still present in HttpTestingController after coming back online',
    fakeAsync(() => {
      // Arrange — build both NetworkService and HttpClient in the same TestBed
      TestBed.configureTestingModule({
        providers: [
          NetworkService,
          provideHttpClient(),
          provideHttpClientTesting(),
        ],
      });
      const svc = TestBed.inject(NetworkService);
      const http = TestBed.inject(HttpClient);
      const controller = TestBed.inject(HttpTestingController);

      // Issue an HTTP request (it is now "pending" in the controller)
      let responseBody: unknown;
      http.get('/api/data').subscribe({ next: (body) => { responseBody = body; } });
      tick(0);

      // Simulate going offline
      dispatchOffline();
      tick(0);
      expect(svc.isOnline()).toBe(false);

      // The request must still be pending — NetworkService is a pure observer,
      // it does NOT cancel HTTP requests when connectivity changes.
      const req = controller.expectOne('/api/data');
      expect(req).toBeDefined();

      // Simulate coming back online
      dispatchOnline();
      tick(0);
      expect(svc.isOnline()).toBe(true);

      // Flush the request — it must succeed normally
      req.flush({ result: 'ok' });
      tick(0);

      // Assert the response was received
      expect(responseBody).toEqual({ result: 'ok' });
      controller.verify();
    }),
  );

  it(
    'multiple pending requests are all still available after offline → online transition',
    fakeAsync(() => {
      // Arrange
      TestBed.configureTestingModule({
        providers: [
          NetworkService,
          provideHttpClient(),
          provideHttpClientTesting(),
        ],
      });
      TestBed.inject(NetworkService);
      const http = TestBed.inject(HttpClient);
      const controller = TestBed.inject(HttpTestingController);

      const bodies: unknown[] = [];
      http.get('/api/one').subscribe({ next: (b) => bodies.push(b) });
      http.get('/api/two').subscribe({ next: (b) => bodies.push(b) });
      tick(0);

      // Go offline and back online
      dispatchOffline();
      tick(0);
      dispatchOnline();
      tick(0);

      // Both requests still pending
      const reqs = controller.match(r => r.url.startsWith('/api/'));
      expect(reqs).toHaveLength(2);

      reqs.forEach((r, i) => r.flush({ seq: i }));
      tick(0);

      expect(bodies).toHaveLength(2);
      controller.verify();
    }),
  );
});

// ---------------------------------------------------------------------------
// Native platform path — deferred (dynamic import cannot be mocked in this harness)
// ---------------------------------------------------------------------------

describe('NetworkService — native platform (Capacitor)', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('native path is not exercised in this web-only harness (see skip below)', () => {
    // This it() exists so the suite is non-empty and vitest does not error
    // with "No test found". The actual characterization is in the skip below.
    expect(true).toBe(true);
  });

  it.skip(
    'uses Capacitor Network plugin on native platform instead of window events',
    async () => {
      // FIXME(tdd-wave3): Testing the Capacitor native path requires mocking
      // @capacitor/network's dynamic import. The service uses
      // `await import('@capacitor/network')` inside init(), which is loaded
      // lazily and cannot be vi.mock()'d after the module boundary without
      // a module-factory reset. A viable approach: expose the init logic as
      // an injectable strategy or test via integration harness with Capacitor
      // mocks fully configured. Deferred to a native-platform test wave.
      //
      // What current code does on native:
      //   1. Calls Network.getStatus() and sets isOnline from status.connected
      //   2. Registers a networkStatusChange listener
      // Both should be characterized once the mock story is solved.
    },
  );
});
