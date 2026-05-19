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
    },
  },
  resolve: {
    alias: {
      '@app': resolve(__dirname, 'src/app'),
    },
  },
});
