# Plan: Optimize Ad Display + Add Tests

**Status**: Approved (full plan + per-session cap of 4)
**Owner**: ads / monetization
**Affected**: `frontend/src/app/core/ad.service.ts`, `frontend/src/app/core/config-api.service.ts`, `backend/src/config/config.controller.ts`

## Context

`AdService` is revenue-critical, 197 LOC, and has zero unit-test coverage. Several optimization opportunities exist: blocking on-demand preload during answer reveal, no per-session frequency cap, hardcoded throttle constant, duplicated `AdConfig` between client and server, and no analytics on suppressed/failed impressions.

`AdConfig` is served from `GET /api/config/ads` (cached 5 min in Redis) and consumed by `ConfigApiService.loadAdConfig()` which pushes it into `AdService.setConfig()`.

## Phases

### Phase 1 — Characterization spec for current `AdService`

Create `frontend/src/app/core/ad.service.spec.ts` (new file). Mock `Capacitor`, `@capacitor-community/admob` dynamic import, `ProService`, `AnalyticsService`, `localStorage`, and `environment`. Lock in the current behavior before changing anything.

Acceptance:
- ~15 specs covering Pro suppression, first-session suppression, init gate, native-only gate, counter cadence per `everyNthQuestion`, throttle window, counter reset, lazy AdMob import (cached promise), analytics emission on success only, rewarded ad gating.
- All specs green against unmodified source.
- Coverage on `ad.service.ts` >= 80%.

Out of scope: refactoring `ad.service.ts` in this phase.

### Phase 2 — Extend `AdConfig` contract (shared shape + new knobs)

Add fields to `AdConfig`: `minIntervalMs: number` (default 30000), `maxAdsPerSession: number` (default 4), `preloadOnGameStart: boolean` (default true). Update both `ad.service.ts` and `config.controller.ts` defaults. Ensure the server's JSON-merge logic keeps backward compatibility with old payloads missing the new fields.

Acceptance:
- New fields exist in both `AdConfig` declarations with matching defaults.
- `getAdConfig` deep-merges partial overrides (missing fields fall back to defaults).
- Existing config.controller.spec.ts continues to pass; new cases cover the three new fields.

Out of scope: changing the storage key in Supabase; renaming existing fields.

### Phase 3 — Behavior optimizations in `AdService`

Refactor `tryShowInterstitial` so it never awaits preload mid-call — if `!adLoaded`, return false immediately and fire-and-forget the preload. Replace the `MIN_AD_INTERVAL_MS` constant with `config().minIntervalMs`. Add per-session impression counter respecting `config().maxAdsPerSession`; expose `resetSession()`. Skip counter increment when Pro. Emit `ad_suppressed` (with reason) and `ad_load_failed` analytics events.

Acceptance:
- `showInterstitial` is never invoked when `adLoaded === false`.
- The 5th interstitial in a single session is suppressed when `maxAdsPerSession=4`.
- `resetSession()` clears the per-session counter.
- `ad_suppressed` analytics event includes `reason` in `'pro' | 'first_session' | 'throttle' | 'cap' | 'not_loaded'`.
- No regression in Phase 1 specs (update specs that asserted on the now-removed constant).

Out of scope: rewarded-ad call sites (no existing consumer); UI changes; visual ad placements.

### Phase 4 — New behavior spec coverage

Extend `ad.service.spec.ts` with specs for the Phase 3 behaviors.

Acceptance:
- Specs for non-blocking preload, per-session cap, `ad_suppressed` analytics per reason, `ad_load_failed` analytics, `preloadOnGameStart` flag, config-driven `minIntervalMs`.
- All specs green; coverage on `ad.service.ts` >= 90%.

### Phase 5 — Backend spec updates

Update `backend/src/config/config.controller.spec.ts` to cover the three new `AdConfig` fields end-to-end.

Acceptance:
- Default response includes the new fields with the agreed values.
- Partial JSON override deep-merges correctly (e.g. `{"maxAdsPerSession": 2}` does not drop `minIntervalMs` default).
- Existing 5-minute Redis cache assertions still pass.

Out of scope: changing cache TTL; adding new endpoints.
