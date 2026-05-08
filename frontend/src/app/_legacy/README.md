# `_legacy/` — Quarantined Modes

These modes are out of scope for current product work. Per `CLAUDE.md`, they are "legacy design system, ships later" — they remain wired into the app, but should **not** be used as design references and should **not** receive new feature work or design polish.

## What's here

- `mayhem-mode/` — `/mayhem` route. No active dependents outside this folder.
- `blitz/` — `/blitz` route + `BlitzApiService` / `BlitzLeaderboardEntry`. Active dependents: `core/profile-store.service.ts` (blitz stats), `core/leaderboard-api.service.ts` (blitz leaderboard tab).
- `battle-royale/` — `/battle-royale` and `/battle-royale/:id` routes + `BattleRoyaleStore`. Active dependents: `features/logo-quiz/logo-quiz.ts` (Team logo-quiz drawer reuses BR play infra), deep-link handler in `app.ts`, admin live-games dashboards.

## Rules

1. **Do not propagate patterns from this folder into active code.** Their state shapes, styles, and component structure precede the current design system (`PRODUCT.md` / `DESIGN.md` "Floodlit Arena").
2. **New imports from active code into `_legacy/` need a comment.** If you add `import … from '../_legacy/…'` in `core/`, `features/`, `shared/`, or `layout/`, add a one-line `// LEGACY-DEP: <reason>` above the import so it surfaces in code review.
3. **When a legacy mode is rebuilt under the new design system, move it back to `features/`** and delete the legacy copy in the same PR.

## Active legacy dependencies (as of quarantine)

| Active file | Imports from `_legacy/` | Reason |
|-------------|-------------------------|--------|
| `core/profile-store.service.ts` | `_legacy/blitz/blitz-api.service` | Profile shows blitz stats |
| `core/leaderboard-api.service.ts` | `_legacy/blitz/blitz-api.service` (type only) | Leaderboard has a blitz tab |
| `features/logo-quiz/logo-quiz.ts` | `_legacy/battle-royale/battle-royale.store` | Logo-quiz "Team" drawer routes through BR play infra |

These three are the planned cleanup targets when the modes are rebuilt.
