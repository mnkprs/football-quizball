# Cron Jobs & Manual Seeding

## What Runs in the Cloud Backend

Only **News** and **Daily** run automatically. **Question pool** and **Blitz pool** are seeded manually via local scripts.

| Service | Schedule | What it does | LLM cost |
|---------|----------|--------------|----------|
| NewsService.scheduledIngest | Every 6 hours | Fetches headlines, generates NEWS questions (target 10). | Low (~3 calls) |
| DailyService | 01:00 UTC, then every 2h to 23:00 UTC (`0 1-23/2 * * *`) + onModuleInit | Pre-generates "on this day" questions (8/day). Once today's set exists a tick is one DB read; a missing set is retried every tick, and a run that saves nothing logs an ERROR (`[pregenerateToday] … saved NO questions`). A failed existence read skips the tick, and a save never replaces a set already stored for the date (first write wins). | Low: one run = 1 grounded generation call + 1 grounded verifier call per candidate (integrity on; 8 asked for). Worst case (every run fails): ≈ 110 grounded calls/day is an estimate for 12 runs with 8 candidates each and no generation retries. A run can make up to 3 generation attempts and verifies every candidate before capping the set, so a bad day can cost more; restarts and player-triggered generations add to it |

## Manual Seeding (Run Locally)

You seed `question_pool` and `blitz_question_pool` yourself. No cron or onModuleInit touches these tables in the cloud.

### Question pool (Solo mode)

```bash
cd backend
# Single slot: add N questions to CATEGORY/DIFFICULTY
npm run pool:seed -- GUESS_SCORE/MEDIUM 50

# All slots: add N questions to each slot
npm run pool:seed -- 50
```

- Slots: `HISTORY`, `PLAYER_ID`, `HIGHER_OR_LOWER`, `GUESS_SCORE`, `TOP_5`, `GEOGRAPHY`, `GOSSIP` + `EASY`/`MEDIUM`/`HARD`
- Requires `.env` with `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `DEEPSEEK_API_KEY`.

### Blitz pool

```bash
cd backend
npm run blitz:seed -- 20
```

- `20` = target per band. Omit for per-band defaults (20 each).
- Same env vars as above.

### Cleanup (remove invalid/duplicates from both pools)

```bash
cd backend
npm run db:cleanup-pools
```

## Database Stats

Run in Supabase SQL Editor. Use `supabase/scripts/pool_counts_all_slots.sql` to see all expected slots including TOP_5.
