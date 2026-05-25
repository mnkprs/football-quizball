// Global Jest setup: stubs env vars that ConfigService reads at module-init
// time so tests don't need a real .env. Runs once per worker before any spec.
//
// Anything secret stays placeholder — no real credentials live in tests.

export default async function globalSetup(): Promise<void> {
  const defaults: Record<string, string> = {
    NODE_ENV: 'test',
    // Pin worker timezone to UTC so date-derived tests
    // (e.g. daily.service.spec.ts timezone block) are stable across
    // host machines. Developers can still override TZ explicitly to
    // reproduce timezone-sensitive source bugs.
    TZ: 'UTC',
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
    REDIS_URL: 'redis://localhost:6379/15',
    GEMINI_MODEL: 'gemini-2.5-flash',
    GEMINI_API_KEY: 'test-gemini-key',
    OPENROUTER_API_KEY: 'test-openrouter-key',
    API_FOOTBALL_KEY: 'test-api-football-key',
    ADMIN_API_KEY: 'test-admin-key',
    FIREBASE_SERVICE_ACCOUNT_JSON: '{}',
    JWT_SECRET: 'test-jwt-secret',
    CORS_ORIGIN: 'http://localhost:4200',
    DISABLE_CLUSTER: '1',
    LOG_LEVEL: 'silent',
  };

  for (const [k, v] of Object.entries(defaults)) {
    if (process.env[k] === undefined) {
      process.env[k] = v;
    }
  }
}
