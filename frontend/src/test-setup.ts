// Vitest global setup — runs once per worker before any spec executes.
// Loads zone.js (matches app runtime which still uses Zone-based change
// detection) and initializes the Angular TestBed for jsdom.

import '@analogjs/vitest-angular/setup-zone';
import { setupTestBed } from '@analogjs/vitest-angular/setup-testbed';
import { vi, beforeEach } from 'vitest';

setupTestBed({ zoneless: false });

// ── Canonical @capacitor/core mock (#275) ────────────────────────────────────
// @capacitor/core is force-inlined (vitest.config server.deps.inline) and spec
// files can share a worker (CI low-core runners, --no-file-parallelism,
// coverage). Which module instance wins the worker cache is ORDER-DEPENDENT:
// a spec that imports Capacitor without mocking it can cache the REAL module
// and silently defeat every later file's vi.mock — the exact class of flake
// this repo has fought before (#275).
//
// Fix: ONE mock, registered here so it exists before any spec file loads, with
// per-test state reset. Rules:
//   • Defaults mirror real jsdom behavior (web / not native) so specs that
//     never mock Capacitor see exactly what the real module gave them.
//   • The global beforeEach below resets that state before EVERY test, so no
//     file can leak platform state into another.
//   • Specs that need native behavior re-assert it in their own beforeEach
//     (file-level hooks run after this global one) — e.g. the ad specs.
//   • Spec-local vi.mock('@capacitor/core') factories MUST return this same
//     globalThis-cached object (never a private one).
const g = globalThis as unknown as {
  __capacitorMock?: {
    Capacitor: Record<string, ReturnType<typeof vi.fn>>;
    registerPlugin: ReturnType<typeof vi.fn>;
  };
};
g.__capacitorMock ??= {
  Capacitor: {
    isNativePlatform: vi.fn().mockReturnValue(false),
    getPlatform: vi.fn().mockReturnValue('web'),
    isPluginAvailable: vi.fn().mockReturnValue(false),
  },
  registerPlugin: vi.fn(),
};

vi.mock('@capacitor/core', () => g.__capacitorMock!);

beforeEach(() => {
  const cap = g.__capacitorMock!.Capacitor;
  cap['isNativePlatform'].mockReturnValue(false);
  cap['getPlatform'].mockReturnValue('web');
  cap['isPluginAvailable'].mockReturnValue(false);
});

// ── Canonical @capacitor/app mock (#275, same bleed as @capacitor/core) ──────
// @capacitor/app is also force-inlined and hit the identical symptom: the
// service's addListener() call landed on a different vi.fn() instance than
// the one a spec asserted against, so a real call showed up as zero calls.
// Same fix — one shared mock, seeded here, per-test state reset. Spec-local
// vi.mock('@capacitor/app') factories MUST return this same cached object.
const gApp = globalThis as unknown as {
  __capacitorAppMock?: {
    App: {
      getState: ReturnType<typeof vi.fn>;
      addListener: ReturnType<typeof vi.fn>;
    };
  };
};
gApp.__capacitorAppMock ??= {
  App: {
    getState: vi.fn().mockResolvedValue({ isActive: true }),
    addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }),
  },
};

vi.mock('@capacitor/app', () => gApp.__capacitorAppMock!);

beforeEach(() => {
  const app = gApp.__capacitorAppMock!.App;
  app.getState.mockResolvedValue({ isActive: true });
  app.addListener.mockResolvedValue({ remove: vi.fn() });
});
