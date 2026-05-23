import type { Config } from 'jest';

const config: Config = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '.',
  roots: ['<rootDir>/src', '<rootDir>/test'],
  testRegex: '.*\\.spec\\.ts$',
  testPathIgnorePatterns: [
    '/node_modules/',
    '/dist/',
    '/test/jest-e2e\\.json$',
  ],
  transform: {
    '^.+\\.(t|j)s$': 'ts-jest',
  },
  collectCoverageFrom: [
    'src/**/*.(t|j)s',
    '!src/**/*.module.ts',
    '!src/main.ts',
  ],
  coverageDirectory: '<rootDir>/coverage',
  coverageReporters: ['text-summary', 'lcov', 'json'],
  testEnvironment: 'node',
  globalSetup: '<rootDir>/test/setup.ts',
  // Global thresholds stay at 0 by design (README explicitly warns against
  // setting a global 80% target on day one — that's how thresholds get
  // disabled). Per-slice thresholds ratchet up as backfill lands, capturing
  // achieved coverage minus ~5 points for headroom. To raise a threshold:
  // run `npm run test:cov`, read achieved % from coverage/coverage-summary,
  // bump the slice's entry below.
  coverageThreshold: {
    global: {
      branches: 0,
      functions: 0,
      lines: 0,
      statements: 0,
    },
    // Wave 2 + 2.5 backfill — TDD rollout 2026-05-23/24
    'src/auth/': {
      statements: 25,
      branches: 20,
      functions: 45,
      lines: 25,
    },
    'src/session/': {
      statements: 95,
      branches: 75,
      functions: 95,
      lines: 95,
    },
    'src/game/': {
      statements: 43,
      branches: 35,
      functions: 40,
      lines: 43,
    },
    'src/xp/': {
      statements: 80,
      branches: 80,
      functions: 70,
      lines: 80,
    },
  },
};

export default config;
