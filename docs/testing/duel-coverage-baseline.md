# Duel Mode — Test Coverage Baseline

Captured `2026-05-24` against `main` at commit `a365b9e` (PR #233 merged). This document records the floor that the existing test suite establishes for duel-related production code. Use it when proposing coverage gates (see `duel-mode-actions.md` D1) or when investigating regressions.

---

## Backend — `src/duel/` + `src/auth/duel-pro.guard.ts`

Command:
```bash
cd backend && npx jest src/duel src/auth/duel-pro.guard \
  --coverage \
  --collectCoverageFrom='src/duel/**/*.ts' \
  --collectCoverageFrom='src/auth/duel-pro.guard.ts'
```

| File | Statements | Notes |
|---|---|---|
| `src/auth/duel-pro.guard.ts` | **100%** (29/29) | Daily-quota and cooldown gate |
| `src/duel/duel.controller.ts` | **100%** (32/32) | All 10 routes covered |
| `src/duel/duel.service.ts` | **76.2%** (342/449) | SUT for matchmaking + gameplay |
| `src/duel/duel.types.ts` | **100%** (13/13) | DTOs + DuelGameRow shape |
| `src/duel/duel.module.ts` | 0% (0/13) | DI registration only — exclude from gates |

**Aggregate** (excluding `duel.module.ts`):
- Statements: **77.61%** (416/536)
- Branches: **68.67%** (331/482)
- Functions: **63.63%** (49/77)
- Lines: **78.38%** (399/509)

### What the 24% gap in `duel.service.ts` is

The uncovered ~107 statements are mostly:
- `sendDuelResultNotifications` end-screen notification copy (3 branches × draw/won/lost × icon variants) — covered by integration tests, not unit tests
- The fire-and-forget `finalizeDuelGame` post-game side-effect chain (XP award, achievements, daily streak) — partially covered by `duel.service.spec.ts`, but the achievement-unlocked notification dispatch is not asserted
- `writeEndscreenEloSnapshot` reconstruct-before-elo math for the forfeit path
- Some defensive `if (!row.guest_id) return` early-exits

None of these are race-condition contracts. The CAS guard surface — which is what we actually care about — is 100% covered.

---

## Frontend — duel feature + queue widget

Command:
```bash
cd frontend && npx vitest run \
  src/app/features/duel \
  src/app/core/queue-state.service.spec.ts \
  src/app/shared/ui/so-queue-widget \
  --coverage \
  --coverage.include='src/app/features/duel/**' \
  --coverage.include='src/app/core/queue-state.service.ts' \
  --coverage.include='src/app/shared/ui/so-queue-widget/**'
```

| File | Lines covered | Notes |
|---|---|---|
| `src/app/features/duel/duel-api.service.ts` | **100%** (18/18) | Every endpoint + auth-header branch |
| `src/app/features/duel/duel.store.ts` | **76.2%** (96/126) | NgRx signal store, Realtime lifecycle |
| `src/app/core/queue-state.service.ts` | **68.7%** (123/179) | Matchmaking widget state machine |
| `src/app/shared/ui/so-queue-widget/so-queue-widget.ts` | **73.4%** (47/64) | Floating widget component |

### What the gaps are

- **`duel.store.ts` (24%)**: mostly the `abandonGame` and `timeoutQuestion` silent-failure paths (deliberately swallow errors so the cron sweep can recover). Hard to test without simulating network failures.
- **`queue-state.service.ts` (31%)**: the `init()` boot probe that runs on app start and the `Router.events` subscription disposal in `ngOnDestroy`. Both are lifecycle paths better exercised by E2E (Step 5).
- **`so-queue-widget.ts` (27%)**: collapsed-state animation triggers (`@HostBinding` interactions); the localStorage persistence for collapsed state.

The pre-existing `duel-lobby.spec.ts` covers `duel-lobby.ts` but **`duel-play.ts`** still has zero spec coverage (large component, ~600 LOC). That's the biggest single gap in the duel feature and a candidate for a follow-up PR.

---

## How to re-run

### Quick (numbers only)

```bash
# Backend
cd backend && npx jest src/duel src/auth/duel-pro.guard --coverage \
  --collectCoverageFrom='src/duel/**/*.ts' --collectCoverageFrom='src/auth/duel-pro.guard.ts'

# Frontend
cd frontend && npx vitest run \
  src/app/features/duel src/app/core/queue-state.service.spec.ts src/app/shared/ui/so-queue-widget \
  --coverage --coverage.include='src/app/features/duel/**' \
  --coverage.include='src/app/core/queue-state.service.ts' \
  --coverage.include='src/app/shared/ui/so-queue-widget/**'
```

### Detailed HTML report

After the commands above, open:
- Backend: `backend/coverage/lcov-report/index.html`
- Frontend: `frontend/coverage/index.html`

Both visualize line-by-line hit/miss, branch coverage per `if` arm, and per-function entry counts.

### Per-file numbers (script form)

Backend:
```bash
node -e "
const cov = require('./coverage/coverage-final.json');
Object.entries(cov)
  .filter(([k]) => k.match(/duel|duel-pro/))
  .forEach(([k, v]) => {
    const f = k.split(/[\\\\/]/).slice(-2).join('/');
    const s = v.s || {};
    const total = Object.keys(s).length;
    const hit = Object.values(s).filter(x => x > 0).length;
    console.log(f.padEnd(40), total ? (hit / total * 100).toFixed(1) + '%' : '-', hit + '/' + total);
  });
"
```

Frontend (lcov):
```bash
awk '/^SF:.*duel|^SF:.*queue-state|^SF:.*so-queue-widget/{f=$0;next}/^LF:/{lf=$0}/^LH:/{lh=$0; if(f){gsub("SF:","",f);gsub("LF:","",lf);gsub("LH:","",lh); printf "%-65s %s/%s (%.1f%%)\n", f, lh, lf, lh*100/lf; f=""}}' coverage/lcov.info
```

---

## Proposed thresholds (if/when adding coverage gates)

Conservative — match current floors:

```ts
// backend/jest.config.ts
coverageThreshold: {
  'src/auth/duel-pro.guard.ts': { statements: 100, branches: 100, lines: 100 },
  'src/duel/duel.controller.ts': { statements: 100, lines: 100 },
  'src/duel/duel.service.ts': { statements: 75, branches: 65, lines: 75 },
  'src/duel/duel.types.ts': { statements: 100 },
}
```

```ts
// frontend/vitest.config.ts
test: {
  coverage: {
    thresholds: {
      'src/app/features/duel/duel-api.service.ts': { lines: 100 },
      'src/app/features/duel/duel.store.ts': { lines: 75 },
      'src/app/core/queue-state.service.ts': { lines: 67 },
      'src/app/shared/ui/so-queue-widget/so-queue-widget.ts': { lines: 70 },
    },
  },
},
```

Floors are set slightly below current numbers to avoid flapping on small refactors. Ratchet upward when you add tests, never downward without a documented reason.
