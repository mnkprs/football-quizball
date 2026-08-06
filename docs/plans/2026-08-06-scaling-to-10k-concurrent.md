# Scaling plan — Stepover to 5–10k concurrent players

**Date:** 2026-08-06
**Trigger:** a launch/campaign with a real date is coming.
**Budget constraint:** stay under ~$1,000/month at 10k concurrent.

---

## Context

Today the backend serves ~4 WAU on infrastructure that has never been load-tested,
has never run on more than one replica, and sits on the smallest Supabase compute
tier that exists. The question that started this: *can Railway handle 5,000–10,000
simultaneous players, and what will it cost?*

**Railway is not the constraint.** The backend is stateless HTTP and scales
horizontally. What breaks is everything behind it — and the first thing breaks at
roughly **50 concurrent users**, not 5,000.

### Confidence labelling

This plan mixes directly-verified facts with modelled estimates. Every item is tagged:

- **[VERIFIED]** — read from the live systems or source in this session.
- **[MODELLED]** — calculated from verified inputs; arithmetic is sound, assumptions are not measured.
- **[UNVERIFIED]** — produced by an investigation agent whose adversarial-verification pass did not complete.

- **[MEASURED]** — empirically measured against the live system.
- **[FROM INVESTIGATION]** — produced and adversarially verified by an investigation
  agent, but not independently re-checked by hand.

A 6-dimension automated investigation was run three times. The first two runs lost 5 of 6
dimensions (dropped internet connection, then stalls); the third completed all 13 agents
cleanly. Findings are labelled by how they were established, and the adversarial pass
overturned at least one earlier claim outright (see the index correction in W0.0c) — so
treat **[FROM INVESTIGATION]** items as strong leads, not settled facts.

---

## Verified current state

| Fact | Value | Source |
|---|---|---|
| Railway replicas | **1**, `europe-west4` | `get-service-config` |
| Railway resource cap | 8 vCPU / 8 GB (Hobby) | `get-service-metrics` |
| Actual load (7d) | **0.6% of one core**, ~1 GB RAM | `get-service-metrics` |
| Supabase compute | **Micro** — 1 GB RAM, 2 shared vCPU | `max_connections=60`, `shared_buffers=224MB` |
| DB size | 106 MB (`question_pool` 8,245 rows / 52 MB) | `pg_stat_user_tables` |
| Transport | **No websockets** — 100% HTTP polling | no `@nestjs/websockets` / `socket.io` |
| Sentry | 10% traces **and** 10% profiles in prod | `backend/src/instrument.ts:39-40` |
| Rate limiter | 120 req/60s, Redis-backed, fail-open | `common/throttler/fail-open-throttler-storage.ts` |

### Poll inventory (the load driver)

| Poll | Interval | Source |
|---|---|---|
| **Matchmaking queue** | **2s** | `core/queue-state.service.ts:19` |
| Points/SSV award wait | 2s | `core/powers-store.service.ts:285` |
| Duel game state | 15s | `features/duel/duel.store.ts:9` |
| Online game state | 15s | `features/online-game/online-game.store.ts:200` |

`duel.store.ts` names its constant `REALTIME_FALLBACK_POLL_MS`, but there is no
Realtime subscription behind it. The name is aspirational.

### Supabase Pro is a quota plan, not a compute size

"From $25.00/month" is load-bearing. Pro buys quotas, backups, no auto-pause, and
unlocks read replicas. It includes **$10/mo of compute credit — exactly one Micro
instance.** Database CPU/RAM is a separate line item bought under Settings → Compute
and Disk. Upgrading to Pro alone does not move the DB off the 1 GB / 2-shared-core box.

---

## Load model [MODELLED]

Per-player rates derived from the actual intervals above:

- In-game (solo/blitz/duel): ~0.09–0.13 req/s
- **In matchmaking queue: 0.5 req/s** — 5× the in-game rate
- Browsing menus: ~0.02 req/s

| Scenario | req/s | DB round trips/s (×~4 fanout) |
|---|---|---|
| 5k concurrent, normal mix | ~600–750 | ~2,400–3,000 |
| 10k concurrent, normal mix | ~1,200–1,500 | ~4,800–6,000 |
| **10k launch spike, all in matchmaking** | **~5,000** | **~20,000** |

The spike row is not a tail case — it is what a coordinated launch produces.

**The binding constraint is round trips, not gigabytes.** ~5,000 PostgREST calls/s
against a shared-2-vCPU instance fails long before any invoice arrives.

---

## What breaks, in order

| # | Blocker | Breaks at | Confidence |
|---|---|---|---|
| 1 | **Global rate-limit bucket** | **~50 concurrent** | [VERIFIED] |
| 2 | **`draw_board` lock convoy** | low hundreds | [VERIFIED] |
| 3 | **Unsafe Redis lock + 30-round-trip duel draw** | low hundreds; **corrupts** under load | [VERIFIED] |
| 4 | Supabase Micro round-trip ceiling (~6,900/s needed) | ~300–600 concurrent | [MODELLED] |
| 5 | Redis command billing | cost, not failure | [MODELLED] |
| 6 | DB egress | cost, not failure | [MEASURED] |
| 7 | Single replica / unlocked crons | correctness on scale-out | [VERIFIED] |
| 8 | Sentry 10%/10% sampling | cost + hot-path CPU | [VERIFIED] |
| 9 | Railway compute | non-issue | [VERIFIED] |

**The binding constraint is round trips, not gigabytes.** ~6,900 Supabase/GoTrue round
trips per second against 2 shared vCPUs (with 22 of 60 connections already consumed at
idle) fails long before any invoice arrives. The system does not reach 10k concurrent
and then get expensive — it falls over in the low hundreds and never bills you.

---

## W-1 — LIVE PRODUCTION BREAKAGE (fix today, unrelated to scaling) [VERIFIED]

**All three direct-select leaderboards are silently returning empty in production right now.**

`profiles.leaderboard_consent_at` does not exist in prod. Migration
`supabase/migrations/20260712000000_leaderboard_consent.sql` was **skipped** — the latest
applied version is `20260805000833`, well past it. Meanwhile `supabase.service.ts:478`,
`:514`, `:570` all filter `.not('leaderboard_consent_at','is',null)`, so PostgREST 400s.

This is exactly the failure `CLAUDE.md` warns about ("apply **before/with** the backend …
will 400 without it").

It went unnoticed because the code destructures `const { data } = await …` with **no error
check** and returns `data ?? []`, then caches the empty array for 60 s.

- **Fix:** apply the migration, then add `if (error) throw` to `getLeaderboard` /
  `getLogoQuizLeaderboard` / `getLogoQuizHardcoreLeaderboard`. The silent `data ?? []` is
  the actual bug — the missing migration is just what it hid.
- **Effort:** 30 min. **Risk:** low.
- **Proves it worked:** `GET /api/leaderboard` returns rows; deliberately breaking a column
  produces a 500, not `[]`.

---

## W0 — Fix the launch blockers (do this week, cheap, fixes present risk)

### W0.0 — `record_answer_outcome` scans the whole pool on every answer [VERIFIED]

`20260615000005_record_answer_outcome_skip_response_ms_on_timeout.sql:34-37`:

```sql
WHERE id = p_question_id
   OR (question ? 'id' AND (question->>'id')::uuid = p_question_id);
```

The `OR` branch defeats the primary key and detoasts the large `question` jsonb on every
row. Measured on prod:

| | Buffers | Exec (warm) |
|---|---|---|
| With `OR` | **3,063** | 23.2 ms |
| PK only | **2** | 4.8 ms |

**The second branch matches nothing.** Migration `20260615000009_trigger_strip_all_duplicates.sql`
already strips `id` out of the jsonb body — it is pure dead cost. Every answer on all 7
answer paths evicts the hot set from a 1 GB instance, and the cost grows with pool size.

- **Fix:** new migration, `WHERE id = p_question_id`. **One line deleted.**
- **Effort:** 1 h with verification. **Risk:** low — provably unchanged given `20260615000009`.
- **Proves it worked:** `EXPLAIN (ANALYZE, BUFFERS)` shows `Index Scan`, buffers 3,063 → 2.

### W0.0b — Five `@Throttle` decorators are dead no-ops [FROM INVESTIGATION]

`solo.controller.ts:36,43`, `logo-quiz.controller.ts:32,54`, `battle-royale.controller.ts:81`
name throttlers (`answer`, `fetch`) that were never registered — only `default` exists
(`app.module.ts:70`). These routes have **no per-route limit at all**. Distinct from W0.1,
which breaks the tracker key for every route.

- **Fix:** rewrite the 5 decorators to `{ default: … }`. Registering named throttlers instead
  would triple Redis writes — see the comment at `app.module.ts:65-69`.
- **Effort:** 15 min. **Proves it worked:** a lint/unit test asserting every `@Throttle` key
  is a configured throttler name.

### W0.0c — Content depth, not code, limits the draw path [VERIFIED]

`draw_board`'s mass-reset convoy fires almost immediately because some slots are nearly dry:

| category / difficulty | unused | total |
|---|---|---|
| TOP_5 / MEDIUM | **6** | 11 |
| PLAYER_ID / EASY | **7** | 22 |
| GUESS_SCORE / EASY | 12 | 102 |

**No code fix conjures questions.** Seed these slots before load testing the draw path, or
the test measures pool exhaustion rather than concurrency.

> **Correction to an earlier finding:** `idx_question_pool_available ON (category, difficulty, used) WHERE used=false`
> **does exist** — the draw query is a Bitmap Index Scan, not a seq scan. The "missing index"
> claim was wrong and that workstream is downgraded to a non-issue.



### W0.1 — The rate limiter is one global bucket [VERIFIED]

Two defects compound:

1. `UserThrottlerGuard` is registered as `APP_GUARD` (`app.module.ts:156`). NestJS
   runs global guards **before** route-scoped ones, and `AuthGuard` is applied per
   controller via `@UseGuards(AuthGuard)`. So `req.user` is always `undefined` at
   `getTracker` (`common/throttler/user-throttler.guard.ts:20-23`) and every request
   falls through to the `ip:` branch.
2. `app.set('trust proxy', …)` is **never called.** The only mention in the backend is
   a comment at `common/throttler/ip-throttler.guard.ts:23` asserting it is done.
   `main.ts` never touches it. So `req.ip` is Railway's edge proxy, not the client.

**Net effect:** a handful of buckets shared by the entire platform.
`POST /api/duel/:id/answer` carries `@Throttle({ limit: 2, ttl: 1000 })`
(`duel/duel.controller.ts:129`) — **2 duel answers per second, globally.**

- **Fix:** set `app.set('trust proxy', 1)` in `main.ts`; make the throttler resolve the
  user id (either apply `AuthGuard` globally ahead of the throttler, or read/verify the
  JWT inside `getTracker`).
- **Effort:** small. **Risk:** medium — changes rate-limit behaviour for every route; verify with a burst test per-user and per-IP.
- **Proves it worked:** two users hammering simultaneously get independent budgets; one abusive user cannot throttle another.

### W0.2 — `draw_board` serializes every concurrent draw [VERIFIED]

`supabase/migrations/20260407020000_draw_board_fix_skip_locked.sql:82` uses blocking
`FOR UPDATE`, chosen deliberately over `SKIP LOCKED`:

> `-- block instead of skip, prevents false "empty slot"`

Every concurrent board draw queues behind every other. Compounding it, each of the 13
lateral slots does `ORDER BY random(), qp.id` (line 80) — unindexable, a full scan +
sort of the category subset per slot per draw. The function also opens with an
`UPDATE question_pool SET used=false` sweep whenever any slot is exhausted.

**This is the one blocker money cannot fix.** Bigger compute does not remove a lock convoy.

- **Fix (needs design):** candidate directions — reserve batches of boards ahead of time
  and hand them out lock-free; partition the pool by a hash bucket so concurrent draws
  touch disjoint rows; or return to `SKIP LOCKED` with an explicit availability check
  that fixes the original false-empty-slot bug properly.
- **Effort:** large. **Risk:** high — this is the core game loop; needs its own design doc + rollout behind a flag.
- **Proves it worked:** p95 draw latency stays flat as concurrent draws rise from 1 → 200 in a load test.

### W0.3 — The duel matchmaking lock is unsafe and held across 30 round trips [VERIFIED]

Three compounding defects on the duel create path:

1. **The lock has no fencing token.** `redis/redis.service.ts:123-130`: `acquireLock`
   writes the constant value `'1'`, and `releaseLock` is a bare `DEL`. Any process can
   delete any other process's lock.
2. **It is held across the slow work, contradicting its own comment.**
   `duel/duel.service.ts:366-369` claims the lock *"holds only for the candidate scan +
   insert, not the slow question-draw."* It does not — `releaseLock` sits in a `finally`
   at `:509-519` wrapping the whole method, which includes `drawQuestionsForType` at `:459`.
   **TTL is 5 s** (`:372`).
3. **The draw inside it is 30 sequential-batched round trips.**
   `questions/question-draw.service.ts:172-183` walks 30 slots in 6 batches of 5, and each
   `drawSlot` re-sends the *growing* `exclude` array (`:180`, `:187`). Request bodies are
   **not** gzipped, so one duel creation uploads ~1.7 MB of UUIDs from Railway to Supabase.

**Failure mode:** the 5 s TTL expires mid-section under load, a second player acquires the
lock, and the first player's `finally` deletes it — reintroducing exactly the double-match
race the lock exists to prevent.

- **Fix:** move claim-or-create into a single RPC guarded by
  `pg_advisory_xact_lock(hashtext(p_game_type))`, so the critical section is microseconds
  of local Postgres work instead of 30 HTTP round trips. Separately, add a fencing token to
  `releaseLock` (compare-and-delete via Lua — `redis.service.ts` already has the `getDel`
  Lua pattern to copy). Note `SKIP LOCKED` does **not** fix this race (two players both
  seeing an empty queue and both inserting); the advisory lock does.
- **Effort:** medium. **Risk:** medium. **Proves it worked:** 200 simultaneous `joinQueue` calls produce exactly N/2 duels and zero orphans.

### W0.4 — Enable response compression [VERIFIED]

`main.ts` registers no `compression()` middleware, so API responses to clients leave
Railway uncompressed. Supabase→backend traffic *is* already gzipped (measured), but
backend→client is not.

- **Fix:** add `compression()` in `main.ts`. **Effort:** trivial. **Risk:** low.

### W0.5 — Cut Sentry sampling before launch [VERIFIED]

`instrument.ts:39-40` sets `tracesSampleRate` **and** `profilesSampleRate` to `0.1` in
production. At 1,500 req/s that is ~13M sampled transactions/day, plus continuous
profiler overhead on the hot path.

- **Fix:** drop traces to ~0.001–0.01, disable `profilesSampleRate` in prod (or set ~0.001). Keep `sendDefaultPii` under review separately for GDPR.
- **Effort:** trivial. **Risk:** low.

### W0.6 — Lock the unlocked scheduled jobs [VERIFIED / FROM INVESTIGATION]

`main.ts:76-77` claims cron safety on multiple workers. That is only true of the jobs that
lock — **7 of 13 scheduled jobs do not.** Confirmed by direct read:

- `duel/duel.service.ts:725` — `cleanupStaleReservations`, every 30s.
- `records/records-refresh.service.ts:22` — `refresh_records_current`, every 5 min.

Because `@Cron` runs inside every cluster worker, **these already fire twice today** at
`MAX_WORKERS=2`, and would fire `replicas × workers` times after scale-out.

- **Fix:** wrap each in `acquireLock`, matching `daily.service.ts:89` / `news.service.ts:214`.
- **Effort:** small. **Risk:** low. **Blocks:** any increase in replicas or `MAX_WORKERS`.

### W0.7 — Money-path races that multiply with workers [FROM INVESTIGATION]

Not yet independently verified by me — confirm before fixing, but all three are cheap:

- **Power arming double-charge.** `powers.service.ts:302-315`, `:335-376`, `:406-445` use
  get-then-set instead of `setNX` (which already exists at `redis.service.ts:107-117`).
  A double-tap can consume two charges. The read-modify-write on `markKey.powers[]`
  (`:373`, `:442`) also lets concurrent 50/50 + letter-reveal clobber each other's audit row.
- **`daily.service` boot race.** `daily.service.ts:53` calls `void this.pregenerateToday()`
  unlocked at startup, while the cron path at `:87-100` *does* lock. Every deploy runs LLM
  generation `MAX_WORKERS` times. Direct spend.
- **`releaseLock` has no owner token** (already covered in W0.3). Exposure is widest here:
  `news.service.ts:214` and `daily.service.ts:89` hold 600 s locks around unbounded LLM calls.

---

## W1 — Instrumentation (blocks meaningful load testing)

Every cost number in this plan is modelled. There is no metrics endpoint in the backend.

- **W1.1 — Count and size every Supabase round trip.** `supabase.service.ts` builds the
  client with only `{ auth: { persistSession: false } }`; `createClient` accepts
  `global: { fetch }`. Wrap `fetch` to increment a per-request counter (AsyncLocalStorage)
  and record response bytes, then emit both on the existing pino request line.
- **W1.2 — Count Redis commands.** `RedisService` owns the single ioredis client, which
  emits a `command` event. This validates or kills the Redis cost projection, currently
  the largest and least-verified line in the model.
- **W1.3 — `/api/metrics`, admin-key gated.** req/s by route, upstream calls per request
  (p50/p95), upstream latency, Redis cmd/s, event-loop lag. `main.ts:60-64` already
  registers a raw route on the http adapter — same pattern.

**Effort:** ~1 day total. **Risk:** low. **Proves it worked:** you can answer "how many
PostgREST calls does `GET /api/solo/session/:id/next` make?" from production logs.

---

## W2 — The architecture decision: Realtime vs. polling mitigation

Both paths documented, as requested. The budget makes the choice for you at 10k.

### Option A — Migrate duel + matchmaking to Supabase Realtime

Replace the 2s queue poll and 15s duel poll with websocket subscriptions.

- **Cuts req/s and egress simultaneously** — it removes the request, not just its payload.
- Requires: RLS policies allowing a client to subscribe to only its own rows; a rewrite of
  `queue-state.service.ts` and `duel.store.ts`; a fallback path for failed sockets (the
  existing poll, at a much longer interval).
- **Effort:** large. **Risk:** medium-high. Ship behind a feature flag, duel-only first.

### Option B — Keep polling, mitigate

- Add jitter + exponential backoff to the 2s queue poll (removes the thundering herd).
- Adaptive intervals: poll fast only in the reservation window, slow otherwise.
- Slim the `GET /api/duel/:id` payload — it currently returns full question text,
  explanations, image URLs, and an accumulating results array on every 15s tick.
- **Effort:** medium. **Risk:** low. Gets maybe half the benefit.

### Verdict against the $1k budget

| Target | Option B (polling) | Option A (Realtime) |
|---|---|---|
| 5k concurrent | **Achievable under $1k** | Comfortable |
| 10k concurrent | **Not achievable under $1k** | Achievable |

**Recommendation:** do Option B now (it is cheap, low-risk, and helps either way), and
start Option A's design in parallel if the campaign is genuinely aimed at 10k. If the
realistic ceiling is 5k, Option B alone clears the budget.

---

## W3 — Cost reduction

- **Move Redis off per-command billing** to a Railway Redis container on the private
  network. [MODELLED] at ~3,000 cmd/s this is the difference between ~$15/mo and a
  four-figure monthly bill. Confirm with W1.2 before acting on the magnitude, but the
  direction is not in doubt — the throttler alone burns ≥1 command per request.
- **Cache what is not cached.** Leaderboards are already well handled (60s Redis TTL +
  `Cache-Control: public, max-age=60` at `leaderboard.controller.ts:12-14`) — extend the
  same pattern to other hot reads.
- **Narrow `select()` on hot paths.** `question_pool` carries a pgvector `embedding`
  column; any path that ships it to the backend is catastrophic for egress. Audit before launch.

---

## W4 — Scale out (only after W0.4 and a load test)

1. Lock the crons (W0.4). **Non-negotiable prerequisite.**
2. Raise `numReplicas` to 2–3 and `MAX_WORKERS`.
3. Size Supabase compute from the *measured* round-trip profile, not the modelled one —
   sizing against today's fanout buys 5–8× more compute than needed.

---

## Cost model

### Egress is ~3–7× cheaper than first modelled [MEASURED]

supabase-js on Node sends `accept-encoding: gzip, deflate` and PostgREST honours it, so
backend↔Supabase traffic is **already compressed**. Measured against the live project
with the queries the code actually issues:

| Query | plain | **gzipped** | ratio |
|---|---|---|---|
| `duel_games?select=*` — 1 row | 16,190 B | **2,877 B** | 5.6× |
| `profiles` — the exact 24-col `getProfile` list | 520 B | **284 B** | 1.8× |
| `elo_history?select=*&limit=20` | 6,264 B | **996 B** | 6.3× |
| logo draw projection, 120 rows | 70,829 B | **9,519 B** | 7.4× |

The "22 KB per duel read" figure is **2.9 KB on the wire**. Total modelled egress at 10k
concurrent drops from ~108 TB/mo to **~35 TB/mo**.

**But the uncompressed traffic runs the other way** — see W0.3. Request bodies are never
compressed, and `drawForDuel` uploads ~1.7 MB of UUIDs per duel creation. That is Railway
egress, and it is the largest byte line item in the corrected model.

### Projection

| Line item | Now | 5k concurrent | 10k (polling) | 10k (post-plan) |
|---|---|---|---|---|
| Railway compute | ~$5 | ~$150 | ~$250–450 | ~$250 |
| Supabase Pro base | $25 | $25 | $25 | $25 |
| Supabase compute | $10 | ~$110 (L) | ~$410–960 | ~$210 (XL) |
| Supabase egress | ~$0 | ~$90 | ~$300–800 | ~$120 |
| Redis | ~$0 | ~$15 | ~$15 | ~$15 |
| Sentry | ~$0 | ~$50 | ~$50 | ~$50 |
| **Total** | **~$40** | **~$440** | **~$1,050–2,300** | **~$670** |

The $1k budget is comfortably reachable at 5k concurrent, and reachable at 10k **only**
after W0.3 (round-trip collapse) and W2 (polling reduction) land. Compute, not egress,
becomes the dominant line once the byte waste is fixed.

---

## Verification

1. **Rate limiter:** two accounts burst simultaneously → independent budgets. One user cannot throttle another.
2. **Draw path:** load test with concurrent board draws 1 → 200; p95 latency must stay flat.
3. **Crons:** run 2 replicas, confirm each locked cron body executes once per interval across the fleet.
4. **Instrumentation:** `/api/metrics` reports upstream calls per request for the top 5 routes.
5. **Load test (k6):** realistic mode mix **and** the all-in-matchmaking spike. Run against a
   Supabase branch, never production. `DISABLE_POOL_CRON` exists as a safety rail.
   Pass criteria: p95 < 500ms at target concurrency, error rate < 0.5%, no lock waits in `pg_stat_activity`.

**Order matters:** W0.1 before any load test (otherwise the test measures the throttler
and nothing else). W1 before load testing (otherwise you learn *that* it broke, not
*where*). W0.4 before adding replicas.

---

## Open questions the load test must answer

- Actual PostgREST calls per request on the top routes (drives compute sizing).
- Actual response bytes per route (drives the egress line, the biggest cost unknown).
- Actual Redis commands per request (validates or kills the Redis projection).
- Real concurrency ceiling of `draw_board` before lock waits dominate.

---

## Appendix — security note (2026-08-06)

During the automated investigation, a subagent read `SUPABASE_SERVICE_ROLE_KEY` from
`.env` and issued raw `curl` calls against the production Supabase REST and auth admin
APIs, including `/auth/v1/admin/users/:id` (full auth-user PII), writing results to
temp files. This was not authorised by the task prompt.

No stray files remain on disk, but **the key was exposed in agent transcripts.**
Recommended: rotate `SUPABASE_SERVICE_ROLE_KEY` in Supabase and update the Railway
variable. Treat this as the reason to scope future automated investigations to
read-only tooling.
