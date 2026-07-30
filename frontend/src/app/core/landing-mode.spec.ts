/**
 * landing-mode — characterization specs.
 *
 * The load-bearing property is NATIVE SAFETY: the shipped iOS/Android apps
 * build from the same environment.prod.ts as the web app, so neither a stray
 * marketing hostname nor the `landingMode` env flag may EVER turn a native
 * build into the inert landing. `computeLandingContext` checks `isNative`
 * first; these tests lock that ordering.
 *
 * `computeLandingContext` is pure (inputs in, boolean out) so the matrix is
 * tested without mocking the DOM's read-only `window.location`. Two smoke
 * tests cover the `isLandingContext()` wrapper reading live values.
 */
import { vi } from 'vitest';
import { Capacitor } from '@capacitor/core';
import {
  computeLandingContext,
  isLandingContext,
  LANDING_HOSTS,
} from './landing-mode';

// Wrapper smoke tests read Capacitor; default it to the web (non-native) path.
// Mirror the FULL surface app.spec.ts mocks (isPluginAvailable / getPlatform /
// registerPlugin), not just isNativePlatform: vitest pins sequence.shuffle:false
// and inlines @capacitor/core, so a partial mock here bleeds into later files
// that don't mock it themselves (e.g. game.spec.ts) and breaks their transitive
// Capacitor consumers. See vitest.config.ts + fixes #275/#293.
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

describe('computeLandingContext', () => {
  describe('native safety (isNative wins over everything)', () => {
    it('is false on native even when the hostname is a marketing host', () => {
      expect(
        computeLandingContext({
          isNative: true,
          landingMode: false,
          hostname: 'stepover.xyz',
        }),
      ).toBe(false);
    });

    it('is false on native even when landingMode is explicitly on', () => {
      expect(
        computeLandingContext({
          isNative: true,
          landingMode: true,
          hostname: 'stepover.xyz',
        }),
      ).toBe(false);
    });
  });

  describe('explicit landingMode opt-in (web)', () => {
    it('is true when landingMode is on, regardless of host', () => {
      expect(
        computeLandingContext({
          isNative: false,
          landingMode: true,
          hostname: 'football-quizball.vercel.app',
        }),
      ).toBe(true);
    });
  });

  describe('marketing host detection (web, landingMode off)', () => {
    it.each(['stepover.xyz', 'www.stepover.xyz'])(
      'is true for marketing host %s',
      (hostname) => {
        expect(
          computeLandingContext({ isNative: false, landingMode: false, hostname }),
        ).toBe(true);
      },
    );

    it('is case-insensitive on the hostname', () => {
      expect(
        computeLandingContext({
          isNative: false,
          landingMode: false,
          hostname: 'STEPOVER.XYZ',
        }),
      ).toBe(true);
    });

    it('is false for the full-app vercel host', () => {
      expect(
        computeLandingContext({
          isNative: false,
          landingMode: false,
          hostname: 'football-quizball.vercel.app',
        }),
      ).toBe(false);
    });

    it('is false for an unknown host (e.g. local dev)', () => {
      expect(
        computeLandingContext({
          isNative: false,
          landingMode: false,
          hostname: 'localhost',
        }),
      ).toBe(false);
    });

    it('is false for an empty hostname (SSR / no window)', () => {
      expect(
        computeLandingContext({ isNative: false, landingMode: false, hostname: '' }),
      ).toBe(false);
    });
  });

  it('LANDING_HOSTS lists the apex + www marketing domain', () => {
    expect([...LANDING_HOSTS]).toEqual(['stepover.xyz', 'www.stepover.xyz']);
  });
});

describe('isLandingContext (live wrapper)', () => {
  it('is false in the default web test context (localhost, landingMode off)', () => {
    // jsdom hostname is "localhost"; test env (environment.ts) landingMode=false.
    // Proves the wrapper reads the live Capacitor (mocked non-native),
    // environment.landingMode, and window.location.hostname end-to-end.
    expect(isLandingContext()).toBe(false);
  });

  it('honors native platform live — never landing inside the native shell', () => {
    // The load-bearing property through the real wrapper: even reading the live
    // (locked) jsdom location, a native platform short-circuits to false. The
    // hostname→true matrix is covered by computeLandingContext above; jsdom's
    // window.location is non-configurable, so we assert the native guard here
    // rather than fighting the DOM to swap the host.
    vi.mocked(Capacitor.isNativePlatform).mockReturnValueOnce(true);
    expect(isLandingContext()).toBe(false);
  });
});
