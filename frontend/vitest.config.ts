/// <reference types="vitest" />
import angular from '@analogjs/vite-plugin-angular';
import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

// Vitest harness for the Angular frontend.
//
// - Angular plugin compiles standalone components on the fly.
// - jsdom env keeps DOM APIs available without a browser.
// - globals: true lets specs use describe/it/expect without importing — same
//   ergonomics as Karma+Jasmine so the 12 existing specs convert cleanly.
// - setupFiles runs once per worker to initialize the Angular TestBed.
export default defineConfig({
  plugins: [angular()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
    include: ['src/**/*.spec.ts'],
    // Playwright lives under e2e/ and has its own runner — exclude it.
    exclude: ['node_modules', 'dist', 'e2e/**'],
    // Deterministic file/test order. Vitest shuffles by default, which made
    // cross-file mock-bleed failures (#275) non-reproducible — a fix could pass
    // one run and fail the next purely on order. Pin order so the suite is
    // stable and any contamination is reproducible.
    sequence: { shuffle: false },
    // Force-inline native bridge + Supabase modules so `vi.mock(...)` can
    // intercept them. Without this, Vite pre-bundles these as externals on
    // some CI runners, the worker loads the real module into its cache, and
    // file-level `vi.mock` factories never replace it — producing the
    // "Multiple GoTrueClient instances detected" warning and real
    // Supabase auth calls inside otherwise-mocked specs.
    server: {
      deps: {
        inline: [
          '@supabase/supabase-js',
          '@supabase/auth-js',
          '@capacitor/core',
          '@capacitor/app',
        ],
      },
    },
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'html', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.spec.ts',
        'src/test-helpers/**',
        'src/test-setup.ts',
        'src/environments/**',
        'src/main.ts',
      ],
      // Per-file thresholds for slices delivered in Wave 2 + 2.5 (TDD rollout
      // 2026-05-23/24). Only files with comprehensive coverage are gated.
      // Files with scope-limited specs (auth.service.ts, game.store.ts) are
      // intentionally NOT listed — future PRs ratchet them up as scope expands.
      // Global thresholds stay unset per the same "don't day-one a global 80%"
      // mandate that drives jest.config.ts.
      thresholds: {
        // auth-token.interceptor: fix #208 added a 401-retry path that the
        // spec exercises but doesn't yet cover every branch (the retry's
        // double-token path + the public-URL skip). Calibrated below actual.
        'src/app/core/auth-token.interceptor.ts': {
          statements: 73,
          branches: 75,
          functions: 70,
          lines: 88,
        },
        'src/app/guards/auth.guard.ts': {
          statements: 90,
          branches: 85,
          functions: 90,
          lines: 90,
        },
        'src/app/core/game-timer.ts': {
          statements: 90,
          branches: 85,
          functions: 90,
          lines: 90,
        },
      },
    },
  },
  resolve: {
    alias: {
      '@app': resolve(__dirname, 'src/app'),
    },
  },
});
