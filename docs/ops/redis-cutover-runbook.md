# Redis cutover runbook — Upstash → Railway private-network Redis (W3)

Scaling plan workstream W3 (`docs/plans/2026-08-06-scaling-to-10k-concurrent.md`):
move Redis off Upstash's per-command billing onto a flat-rate Redis container in
the same Railway project, reached over the **private network**. At the modelled
~3,000 cmd/s this is the difference between ~$15/mo and a four-figure bill.

Everything the app keeps in Redis is **ephemeral and TTL-bounded** — fenced
locks, rate-limit counters, per-question power markers, webhook dedup keys,
short-TTL caches. There is no persistence requirement, which is what makes this
a low-risk cutover: losing the entire dataset at the moment of the flip is
acceptable (see "What is lost at cutover" below).

The code is already provider-agnostic:

- `backend/src/redis/redis.service.ts` pins `family: 0` (dual-stack DNS).
  Railway's private network is **IPv6-only** — `*.railway.internal` hostnames
  publish AAAA records only, so an IPv4-only lookup fails with `ENOTFOUND`
  before a single packet is sent. Dual-stack also still resolves IPv4-only
  hosts, so the same build works against Upstash (`rediss://`) and localhost.
- `backend/scripts/verify-redis.ts` (`npm run redis:verify`) proves an
  arbitrary `REDIS_URL` target can run this app. It never prints the URL,
  password, or full hostname.

---

## 1. Create the Redis service

In the Railway dashboard, open the **same project and environment** as the
backend service (`football-quizball-production`) and add a **Redis** database
service (New → Database → Redis). Same project + environment is not cosmetic:
private networking and `${{…}}` reference variables only work within one
environment.

Note the service name Railway assigns (e.g. `Redis`) — it is the prefix for
reference variables below.

**Memory policy:** the verifier checks `maxmemory_policy` and warns loudly on
anything other than `noeviction`. An eviction policy may evict a **live lock
key** under memory pressure, silently breaking mutual exclusion (duplicate cron
runs, double spends). Our whole dataset is KBs against a container with
hundreds of MBs, so `noeviction` costs nothing — if the image defaults to an
LRU policy, set `maxmemory-policy noeviction` in the service's config/start
command before cutover.

## 2. Wire REDIS_URL as a reference variable

On the **backend** service → Variables, set:

```
REDIS_URL=${{Redis.REDIS_URL}}
```

(`Redis` = the database service's name from step 1. Verified against the
actual provisioned service (2026-08-09): it exposes `REDIS_URL` — the
PRIVATE url, `redis://default:<password>@<name>.railway.internal:6379` —
and `REDIS_PUBLIC_URL` — the TCP-proxy url. Reference `REDIS_URL`, the
private one. There is no `REDIS_PRIVATE_URL` variable on this template;
older Railway templates named them differently, so re-check the service's
Variables tab rather than trusting any doc, including this one.)

A reference variable, not a pasted literal: if the Redis password or hostname
ever changes, the backend picks it up on the next deploy instead of silently
pointing at a dead credential.

Do not save/redeploy yet — verify first.

## 3. Pre-cutover verification

Run the contract verifier against the **new** instance before the backend ever
sees it:

```bash
cd backend
export REDIS_URL='<the new url — see below for which one>'
npm run redis:verify
```

Expected: every check `PASS`, `maxmemory_policy=noeviction`, and a latency
verdict. Exit code 1 = do not cut over.

**Which URL, from where?** The private URL (`…railway.internal`) resolves
*only inside Railway's private network* — from your laptop it will
`ENOTFOUND`, and that is expected, not a verifier bug. Two ways around it:

- **Run inside Railway** — execute the verifier in the environment's network
  context via the Railway CLI (`railway link` to the project, then
  `railway run npm run redis:verify` with `REDIS_URL` pointing at the private
  URL, or `railway ssh` into the backend service and run it there). Caveat:
  `railway run` injects the environment's variables but executes the command
  **on your machine** on some CLI versions — if you see `ENOTFOUND` for the
  internal hostname, the command is not actually running inside Railway; use
  `railway ssh` or the proxy option instead.
- **Temporary public TCP proxy** — on the Redis service, enable TCP proxying
  (Settings → Networking), which gives a public `<region>.proxy.rlwy.net:<port>`
  endpoint for the same instance. Verify against that URL from your local
  shell, then **disable the proxy again**. Expect the latency verdict to say
  "cross-network" — that measures your laptop↔Railway hop, not what the
  deployed backend will see. The contract checks are what matter here.

⚠️ **Never leave a public TCP proxy enabled past verification.** The instance
is password-protected but a permanently exposed Redis port is pure attack
surface and invites cross-network latency mistakes. After cutover the instance
must be private-network only.

## 4. Cutover

1. (Optional but recommended) Set `LOG_LEVEL=debug` on the backend service for
   the duration of the cutover — the `Redis connected` / `Redis ping OK` lines
   are debug-level and invisible at the production default (`info`).
2. Save the `REDIS_URL` reference variable from step 2 → Railway redeploys the
   backend (trigger a redeploy manually if it doesn't).
3. Watch the deploy logs for `Redis connected` and `Redis ping OK`, and for
   the **absence** of `Redis error:` / `Redis ping failed` lines.
4. Play a test action in the app (a solo quiz answer, a streak claim —
   anything that exercises locks and the throttler).
5. Hit `GET /api/metrics` (header `x-admin-key`) a couple of times and confirm
   `redis.commandsTotal` is **incrementing** across calls — that is the proof
   the live traffic is flowing through the new instance. (Cluster workers each
   report their own counters; group by `pid`.)
6. Remove `LOG_LEVEL=debug` if you set it.

## 5. What state is lost at cutover — and why that is safe

The new instance starts empty; whatever was in Upstash is simply abandoned.
Every key class is designed for exactly this:

| State | Loss effect | Why safe |
|---|---|---|
| Fenced locks / cron locks | In-flight locks vanish | TTL-bounded anyway; the fenced-token release means a stale holder can't stomp a new one. Worst case: one cron interval double-fires once, and locked cron bodies are idempotent. |
| Rate-limit counters (throttler) | Windows reset | Everyone gets one fresh 60s budget. Not an invariant, an abuse-dampener. |
| Power markers (per-question hashes) | In-flight quiz assists forgotten | Charges are debited in Postgres via the ledger; the Redis marker only routes the server-side effect for the answer in flight. Worst case: one answer loses its pending assist display. |
| Webhook/IAP dedup keys | Dedup memory resets | Belt-and-suspenders only — real idempotency lives in the DB (`iap_consumptions` unique transaction rows, ledger idempotency keys). A replayed webhook after cutover hits the DB constraint and no-ops. |
| Short-TTL caches (leaderboards etc.) | Cold cache | Repopulates within one TTL (60s). |

The same table reads in reverse for a rollback — flipping back to Upstash
"loses" the Railway-side state with identical (non-)consequences.

## 6. Rollback

Set `REDIS_URL` on the backend service back to the Upstash `rediss://…` URL
(literal value, as before) and redeploy. The code path is identical —
`family: 0` resolves IPv4 hosts fine and `rediss://` re-enables TLS via the
URL scheme. Rollback cost is the same state-loss table as above.

Keep the Upstash database untouched (and its URL saved somewhere safe, e.g.
still present as a Railway variable named `UPSTASH_REDIS_URL`) until the bake
completes.

## 7. Bake, then decommission Upstash

Run on the Railway instance for a **multi-day bake** (Sentry error rates flat,
`/api/metrics` `redis.commandsTotal` growing, no `Redis error:` log lines,
p95s unchanged) before touching Upstash. Only then delete the Upstash
database and its leftover credential copies. Upstash idle cost is ~zero, so
there is no rush — asymmetry favors keeping the rollback path alive for a week.

Post-cutover checklist:

- [ ] Public TCP proxy on the Redis service **disabled**
- [ ] `maxmemory_policy=noeviction` confirmed via `npm run redis:verify`
- [ ] `LOG_LEVEL=debug` removed
- [ ] Multi-day bake complete → Upstash deleted
