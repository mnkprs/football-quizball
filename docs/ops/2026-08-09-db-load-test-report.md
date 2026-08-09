# DB-tier load test — draw & answer hot paths (2026-08-09)

First load test of the scaling plan (`docs/plans/2026-08-06-scaling-to-10k-concurrent.md`,
Verification section). Scope: the three database hot paths that W0.0/W0.2/W0.3
rewrote — `draw_board`, `draw_duel_board`, `record_answer_outcome` — under real
concurrency. The full-stack k6 phase (HTTP → backend → DB at production-tier
compute) is deliberately separate and still open.

## Method

- **Environment:** disposable local Supabase stack (Postgres 17.6 + PostgREST),
  Apple-silicon laptop. Schema reconstructed **verbatim from the production
  catalog** (columns, the load-bearing partial indexes, constraints, and the
  three RPC definitions via `pg_get_functiondef`) — not from the migration
  chain, which cannot replay (see finding 5).
- **Data:** 5,688 synthetic rows matching production's exact draw-relevant
  shape: the 67 (category × difficulty × allowed_difficulties) bucket sizes,
  the 1,425-used/4,263-unused split, and per-bucket average jsonb byte sizes.
  No production data left production; content is lorem (concurrency behavior
  depends on counts, sizes and flags, never on text).
- **Harnesses:** `npm run db:verify-draw-board` (shipped with #371) and
  `backend/scripts/verify-duel-and-answer-concurrency.ts` +
  `seed-synthetic-pool.ts` + `pool-distribution.json` (added by this report's
  PR). All three refuse non-localhost targets.
- **Lock sampling:** `pg_stat_activity` `wait_event_type='Lock'` polled at
  4Hz during runs.

## Results

| Test | Outcome |
|---|---|
| `draw_board` ×20, prod-shaped pool | 18/20 full boards · p50 **112ms** · zero overlaps · ≤5 transient lock waiters. 2 boards short on GUESS_SCORE/EASY (12 unused available vs 20 needed) at ~1.1s — the blocking fallback + reset sweep bounding exhaustion, exactly as designed. |
| `draw_board` ×50, prod-shaped pool | **DEGRADED — pool exhaustion, not locking.** 8/50 calls errored, 31 questions recycled across boards (the reset sweep re-issuing already-drawn rows), p95 7.4s, ≤10 lock waiters. |
| `draw_board` ×50, deep pool (no slot can drain) | **PASS.** 50/50 full · p50 195ms · **p95 229ms** · 900/900 distinct · zero overlaps · zero errors. |
| `draw_duel_board` ×50 (30-slot plan) | **PASS.** 50/50 decks · p50 181ms · p95 241ms · **zero used-category cross-deck overlaps** · 11 LOGO_QUIZ reuses (legitimate — replayable by design). |
| `record_answer_outcome` ×150 concurrent ×3 waves | **PASS.** 450/450 · p50 76–103ms · p95 103–150ms, flat across waves (the W0.0 PK-only plan holding). A single 500-at-once wave saturated the harness's own client sockets (`fetch failed`) — harness limit, not the RPC. |

Verdict against the plan's criteria (p95 < 500ms, error rate < 0.5%, no lock
convoys): **the code passes; the content does not.**

## Findings

1. **The W0.2 SKIP LOCKED redesign works.** 50 concurrent board draws — 900
   row locks in flight — with zero overlap, zero errors, and a 229ms p95. The
   pre-fix design serialized every draw behind every other; the convoy is gone.
2. **The W0.3 single-RPC duel draw works.** 50 concurrent 30-slot decks, no
   used-category row ever on two decks; the intra-deck dedupe also holds.
3. **Pool depth is the actual launch risk (W0.0c, now quantified).** At
   production's *current* unused distribution, 50 simultaneous board draws
   produce a 16% draw error rate, 31 recycled questions, and a 7.4s p95 —
   purely from thin slots (GUESS_SCORE/EASY: 12 unused; GEOGRAPHY/EASY,
   PLAYER_ID/MEDIUM, TOP_5/HARD all drained mid-run). Every draw error in
   production becomes an LLM-generator fallback: cost plus multi-second
   latency, under peak load. **Inserting the pool-refresh content before any
   traffic event is release-critical, not cosmetic.**
4. **`record_answer_outcome` is flat under storm** — the W0.0 fix (3,063
   buffers → 2 per call) holds at 150-way concurrency.
5. **The migration chain cannot rebuild the schema.** Replay of all 204
   files onto a fresh database fails at file 7 of 204:
   `20260309210000_add_draw_blitz_questions_rpc.sql` references
   `question_pool`, which **no migration ever creates** — the table predates
   the first migration file (manual DDL from the project's genesis). Together
   with the 4 known orphan migrations, the repo cannot reproduce production
   from scratch. Follow-up: a genesis backfill migration (or a
   `supabase db dump` baseline) so disaster recovery and future load tests
   don't need catalog archaeology.

## Caveats — what this test does and does not prove

- **Contention behavior (overlaps, convoys, lock queues): definitive.** Lock
  semantics don't change with hardware.
- **Absolute latency: indicative only.** A laptop Postgres is not the
  production Micro (2 shared vCPU, 224MB shared_buffers). Production p95s
  will be higher; the *shape* (flat until exhaustion, bounded fallback) carries.
- The harness drives PostgREST directly with the service role — it includes
  the PostgREST layer but not the NestJS backend, auth, or network. End-to-end
  numbers at production-tier compute remain the k6 phase's job.

## Reproduce

```
supabase start                      # in a worktree with supabase/migrations moved aside
psql < backend/loadtest schema      # see this PR's scripts
npx ts-node -r tsconfig-paths/register scripts/seed-synthetic-pool.ts
npm run db:verify-draw-board -- --n 50
npx ts-node -r tsconfig-paths/register scripts/verify-duel-and-answer-concurrency.ts --decks 50 --answers 150
```
