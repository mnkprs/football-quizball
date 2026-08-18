import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';

// Stub the native bridges before importing `App`. Without this, instantiating
// the root component pulls in real `@supabase/supabase-js` (which logs the
// "Multiple GoTrueClient instances detected" warning and bleeds into the
// worker module cache) and real `@capacitor/core` (which crashes
// AnalyticsService when the plugin registry isn't present). These mocks also
// remove the order-dependency that caused later specs (auth, pro) to fail
// when their own `vi.mock` calls couldn't override a module the worker had
// already loaded for this spec.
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

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
      onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
      startAutoRefresh: vi.fn().mockResolvedValue(undefined),
      stopAutoRefresh: vi.fn().mockResolvedValue(undefined),
    },
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({ data: null, error: null }),
    }),
  })),
}));

import { Router } from '@angular/router';
import { App } from './app';
import { AuthService } from './core/auth.service';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('should render a router-outlet', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('router-outlet')).toBeTruthy();
  });

  // Onboarding is shown after login (once per device), never on first visit.
  // The App constructor subscribes to AuthService.freshSignIn$; emitting into
  // the Subject directly exercises that wiring without depending on the
  // supabase onAuthStateChange mock (see FIXME(ci-vitest-mock) in auth spec).
  describe('post-login onboarding redirect', () => {
    afterEach(() => {
      localStorage.removeItem('onboarding_done');
    });

    it('navigates to /onboarding on a fresh sign-in when onboarding is not done', () => {
      localStorage.removeItem('onboarding_done');
      const fixture = TestBed.createComponent(App);
      const nav = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

      TestBed.inject(AuthService).freshSignIn$.next({ id: 'user-1' } as never);

      expect(nav).toHaveBeenCalledWith(['/onboarding']);
      fixture.destroy();
    });

    it('does not navigate when onboarding was already completed on this device', () => {
      localStorage.setItem('onboarding_done', 'true');
      const fixture = TestBed.createComponent(App);
      const nav = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

      TestBed.inject(AuthService).freshSignIn$.next({ id: 'user-1' } as never);

      expect(nav).not.toHaveBeenCalled();
      fixture.destroy();
    });
  });
});
