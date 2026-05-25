# P1-3 — SECURITY DEFINER RPC Triage

> Companion to `human-actions.md#P1-3`. Audits the 54 functions the Supabase security advisor flags with `anon_security_definer_function_executable` + `authenticated_security_definer_function_executable`.
>
> Audit date: 2026-05-25. Source: `mcp__supabase__get_advisors(type=security)` plus repo-wide grep of `backend/src` and `frontend/src` for `.rpc(...)` calls.

---

## TL;DR

**Every one of the 54 functions can be revoked from `anon` and `authenticated` without breaking production.**

Three facts converge to make this safe:

1. **Backend uses the service-role key** — `backend/src/supabase/supabase.service.ts:54` reads `SUPABASE_SERVICE_ROLE_KEY` and creates the client with it. Service-role bypasses **all** GRANT-based access controls, so revoking `anon`/`authenticated` EXECUTE does not affect any backend RPC call.
2. **Frontend makes zero direct RPC calls** — `grep -rE "\.rpc\(" frontend/src --include="*.ts"` returns empty. The Angular client only ever calls the NestJS backend (`/api/...`); it never talks to `/rest/v1/rpc/<fn>` directly.
3. **Trigger and pg_cron callers are unaffected by role grants** — `handle_new_user` (`auth.users` trigger) and `sync_question_pool_competition_meta` (`question_pool` trigger) execute as the function owner, not as the inserting role. pg_cron jobs run as the cron schema owner.

So the safe migration is a single `REVOKE EXECUTE ... FROM anon, authenticated, public` for every function in the table below, in one transaction. The remaining failure mode is a future contributor wiring a frontend RPC call directly to Supabase — at which point the failure is loud (`code 42501 permission denied`) and obvious to debug.

---

## Categorization

### Category A — Called by backend with service-role key (safe to revoke)

These appear in `backend/src/**/*.ts` as `supabase.rpc('<name>', ...)`:

| Function | Call site(s) | Notes |
|---|---|---|
| `advisory_unlock` | `supabase.service.ts` | Distributed-lock release; pairs with `try_advisory_lock` |
| `check_duel_quota` | duel flow | Pre-duel quota check |
| `claim_online_turn` | online-game flow | Multi-row turn commit; must stay atomic |
| `cleanup_question_pool` | seed-pool maintenance | Admin/cron path |
| `commit_solo_answer` | solo flow (both overloads) | ELO + stats commit |
| `commit_logo_quiz_answer` | `logo-quiz.service.ts:347` (both overloads) | Conditional on `hardcore` flag |
| `commit_logo_quiz_hardcore_answer` | `logo-quiz.service.ts:347` (both overloads) | ^ |
| `consume_duel_trial` | duel trial flow | Decrements trial count |
| `draw_blitz_from_question_pool` | `blitz.service.ts:218` | Blitz question draw |
| `draw_blitz_for_user_from_question_pool` | `blitz.service.ts:250` | Per-user blitz draw |
| `draw_board` | board mode | Picks questions for board game |
| `draw_logo_questions_by_elo` | logo-quiz draw (both overloads) | ELO-bracketed draw |
| `draw_questions` | core question draw | Category-filtered draw |
| `expire_mayhem_questions` | mayhem maintenance | Sweep expired questions |
| `expire_news_questions` | `news.service.ts:213` | Sweep expired news questions |
| `find_near_duplicate_in_pool` | pool admin | Duplicate detection |
| `get_admin_pool_questions` | admin tooling | Admin-only read |
| `get_blitz_leaderboard` | leaderboard | Read-only |
| `get_blitz_rank` | leaderboard | Read-only |
| `get_duel_leaderboard` | leaderboard | Read-only |
| `get_duel_rank` | leaderboard | Read-only |
| `get_duel_user_stats` | duel profile | Read-only |
| `get_free_logo_cutoff` | logo-quiz read | Read-only |
| `get_logo_duel_leaderboard` | leaderboard | Read-only |
| `get_logo_duel_rank` | leaderboard | Read-only |
| `get_logo_duel_user_stats` | duel profile | Read-only |
| `get_mayhem_leaderboard` | leaderboard | Read-only |
| `get_mayhem_rank` | leaderboard | Read-only |
| `get_seed_pool_stats` | admin tooling | Admin-only read |
| `increment_daily_duel` | duel commit | Daily counter |
| `increment_duel_wins` | duel commit | Win counter |
| `increment_dummy_user_stats` | dummy/bot opponent | Stats for synthetic players |
| `increment_logo_quiz_correct` | `supabase.service.ts:1171` | Atomic correct-count bump |
| `increment_question_stats` | core stats | Per-question telemetry |
| `increment_trial_battle_royale` | BR trial commit | Trial counter |
| `mark_blitz_questions_seen` | blitz | Marks questions as shown to user |
| `record_answer_outcome` | core answer commit | Per-question outcome log |
| `record_board_question_history` | board mode | History row per draw |
| `record_duel_no_show` | duel timeout flow | No-show penalty |
| `refresh_records_current` | records snapshot | Materialised view refresh |
| `reset_blitz_seen_for_user` | blitz | 95%-exhaustion reset |
| `return_questions_to_pool` | seed-pool maintenance | Returns unused draws |
| `try_advisory_lock` | `supabase.service.ts` | Distributed lock; pairs with `advisory_unlock` |
| `upsert_news_mode_stats` | `news.service.ts:614` | News stats commit |

**Verdict: revoke EXECUTE from `anon`, `authenticated`, `public`.**

### Category B — Trigger functions (run as definer regardless of role grants)

| Function | Trigger | Migration |
|---|---|---|
| `handle_new_user` | `on_auth_user_created` AFTER INSERT on `auth.users` | `20260309000000_create_profiles_table.sql` |
| `sync_question_pool_competition_meta` | AFTER INSERT/UPDATE on `question_pool` | `20260612030000_competition_metadata.sql`, updated by `20260612050000_trigger_warns_on_missing_competition.sql` |

These should never be called via `/rest/v1/rpc/<fn>` — they are trigger bodies. Revoking from `anon`/`authenticated` is safe.

**Verdict: revoke EXECUTE from `anon`, `authenticated`, `public`.**

### Category C — Defined but unused by app code (likely cron / orphaned / superseded)

These functions exist in the database but are not called from `backend/src/**/*.ts` or `frontend/src/**/*.ts`. They're either invoked by pg_cron (which runs as `postgres`), have been superseded, or are orphaned.

| Function | Best guess | Migration of origin |
|---|---|---|
| `cleanup_old_question_history` | pg_cron job (60-day window sweep) | `20260318100003_user_question_history.sql`, updated `20260414000000_draw_board_user_history.sql` |
| `count_active_online_games` | Likely deprecated — no callers | `20260407000000_create_online_games.sql` |
| `draw_blitz_questions` | Superseded by `draw_blitz_from_question_pool` | `20260309210000_add_draw_blitz_questions_rpc.sql` |
| `draw_blitz_questions_random` | Superseded | `20260310100000_fix_draw_blitz_questions_v2_overload.sql` |
| `draw_blitz_questions_v2` | Superseded | `20260310000001_draw_blitz_questions_v2.sql` |
| `get_blitz_questions_list` | No callers — likely admin tooling | (legacy) |
| `get_daily_duels_remaining` | No callers in source; possibly a UI poll that was deprecated | `20260415000000_iap_hybrid.sql` |
| `get_solo_rank` | No callers — `get_blitz_rank`/`get_duel_rank` cover the live UI | `20260310130000_add_rank_functions.sql` |
| `increment_news_stats` | Superseded by `upsert_news_mode_stats` (which IS called) | `20260602000000_news_daily_rounds.sql` |
| `increment_trial_duel` | Superseded by trial counter | `20260412000000_add_mode_trials.sql` |
| `increment_trial_games` | Superseded | `20260412000000_add_mode_trials.sql` |
| `invoke_notify_low_pool` | pg_cron job — fires Edge Function on low pool | (notification pipeline) |
| `reset_board_history_if_exhausted` | Designed as cron, but no scheduled call in repo | `20260414000000_draw_board_user_history.sql` |

**Verdict: revoke EXECUTE from `anon`, `authenticated`, `public`.** If any of these turn out to be live, the revoke fails loudly (`42501 permission denied`) — that surfaces the dependency instead of leaking it.

A follow-up cleanup PR could drop the orphans entirely, but that's outside the security scope.

---

## Proposed migration

Apply as a single migration. Each line is its own `REVOKE` so a single mismatched signature fails only that one statement.

```sql
-- supabase/migrations/<timestamp>_revoke_anon_security_definer_execute.sql
--
-- P1-3: Revoke EXECUTE on every SECURITY DEFINER function the advisor flagged as
-- callable by anon/authenticated. Backend uses service-role (bypasses grants),
-- frontend makes zero direct RPC calls, and trigger / pg_cron callers are
-- unaffected by role-based EXECUTE grants.
--
-- See docs/testing/p1-3-security-definer-triage.md for the per-function audit.

REVOKE EXECUTE ON FUNCTION public.advisory_unlock(bigint) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.check_duel_quota(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.claim_online_turn(uuid, uuid, jsonb, integer[], jsonb, uuid, text, timestamptz, jsonb) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.cleanup_old_question_history() FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.commit_logo_quiz_answer(uuid, integer, integer, integer, text, boolean, boolean, uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.commit_logo_quiz_answer(uuid, integer, integer, integer, text, boolean, boolean, uuid, text) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.commit_logo_quiz_hardcore_answer(uuid, integer, integer, integer, text, boolean, boolean, uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.commit_logo_quiz_hardcore_answer(uuid, integer, integer, integer, text, boolean, boolean, uuid, text) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.commit_solo_answer(uuid, integer, integer, integer, text, boolean, boolean, uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.commit_solo_answer(uuid, integer, integer, integer, text, boolean, boolean, uuid, text) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.consume_duel_trial(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.count_active_online_games(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.draw_blitz_for_user_from_question_pool(uuid, integer, double precision) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.draw_blitz_from_question_pool(integer, text, double precision) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.draw_blitz_questions(integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.draw_blitz_questions_random(integer, text) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.draw_blitz_questions_v2(integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.draw_board(text[], uuid[]) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.draw_logo_questions_by_elo(integer, integer, integer, text[]) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.draw_logo_questions_by_elo(integer, integer, integer, text[], integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.draw_questions(text, text, integer, text[], integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.expire_mayhem_questions() FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.expire_news_questions() FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_blitz_leaderboard(integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_blitz_questions_list() FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_blitz_rank(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_daily_duels_remaining(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_duel_leaderboard(integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_duel_rank(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_duel_user_stats(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_free_logo_cutoff(integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_logo_duel_leaderboard(integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_logo_duel_rank(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_logo_duel_user_stats(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_mayhem_leaderboard(integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_mayhem_rank(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_seed_pool_stats() FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.get_solo_rank(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.increment_daily_duel(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.increment_duel_wins(uuid, text) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.increment_dummy_user_stats(uuid, integer, integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.increment_logo_quiz_correct(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.increment_news_stats(uuid, integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.increment_question_stats(uuid, integer, integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.increment_trial_battle_royale(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.increment_trial_duel(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.increment_trial_games(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.invoke_notify_low_pool() FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.mark_blitz_questions_seen(uuid, uuid[]) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.record_answer_outcome(uuid, boolean, boolean, integer) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.record_board_question_history(uuid[], text[]) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.record_duel_no_show(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.refresh_records_current() FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.reset_blitz_seen_for_user(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.reset_board_history_if_exhausted(uuid) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.return_questions_to_pool(text[]) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.sync_question_pool_competition_meta() FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.try_advisory_lock(bigint) FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.upsert_news_mode_stats(uuid, integer) FROM anon, authenticated, public;
```

> **Signature confirmation step** — before applying, run the snippet below in the Supabase SQL editor (or via `mcp__supabase__execute_sql`) to dump the canonical signatures for every function name above, and reconcile against the migration. The advisor JSON already includes the full signature in its `detail` field; signatures above were copied from there, but Postgres is strict about argument types (`integer` vs `bigint`, `timestamptz` vs `timestamp with time zone`, etc.).
>
> ```sql
> SELECT n.nspname || '.' || p.proname AS fn,
>        pg_get_function_identity_arguments(p.oid) AS args
> FROM pg_proc p
> JOIN pg_namespace n ON n.oid = p.pronamespace
> WHERE n.nspname = 'public'
>   AND p.proname IN (
>     'advisory_unlock','check_duel_quota','claim_online_turn',
>     'cleanup_old_question_history','commit_logo_quiz_answer',
>     'commit_logo_quiz_hardcore_answer','commit_solo_answer',
>     'consume_duel_trial','count_active_online_games',
>     'draw_blitz_for_user_from_question_pool','draw_blitz_from_question_pool',
>     'draw_blitz_questions','draw_blitz_questions_random','draw_blitz_questions_v2',
>     'draw_board','draw_logo_questions_by_elo','draw_questions',
>     'expire_mayhem_questions','expire_news_questions',
>     'get_blitz_leaderboard','get_blitz_questions_list','get_blitz_rank',
>     'get_daily_duels_remaining','get_duel_leaderboard','get_duel_rank',
>     'get_duel_user_stats','get_free_logo_cutoff','get_logo_duel_leaderboard',
>     'get_logo_duel_rank','get_logo_duel_user_stats','get_mayhem_leaderboard',
>     'get_mayhem_rank','get_seed_pool_stats','get_solo_rank',
>     'handle_new_user','increment_daily_duel','increment_duel_wins',
>     'increment_dummy_user_stats','increment_logo_quiz_correct',
>     'increment_news_stats','increment_question_stats',
>     'increment_trial_battle_royale','increment_trial_duel','increment_trial_games',
>     'invoke_notify_low_pool','mark_blitz_questions_seen',
>     'record_answer_outcome','record_board_question_history','record_duel_no_show',
>     'refresh_records_current','reset_blitz_seen_for_user',
>     'reset_board_history_if_exhausted','return_questions_to_pool',
>     'sync_question_pool_competition_meta','try_advisory_lock','upsert_news_mode_stats'
>   )
> ORDER BY p.proname, args;
> ```

---

## Verification plan (after apply)

1. **Re-run advisor**: `mcp__supabase__get_advisors(type=security)` — `anon_security_definer_function_executable` count should drop from 54 → 0 (and `authenticated_security_definer_function_executable` likewise).
2. **Smoke-test backend RPC paths** that depend on Category A. Hit `/api/health`, play one solo answer, fetch one leaderboard — these exercise `commit_solo_answer`, `record_answer_outcome`, `get_blitz_leaderboard`/etc. via service-role and should all return 200.
3. **Confirm signups still work** — `handle_new_user` is a trigger; the revoke does not gate it. Sign up a throwaway test user and verify the `profiles` row is created.
4. **Watch Railway logs for 24h** — any unexpected `code: 42501` or `permission denied for function` lines indicate a missed caller (Category D below).

### Category D — Rollback case

If a caller surfaces, restore the grant for that specific function only:

```sql
GRANT EXECUTE ON FUNCTION public.<fn>(<sig>) TO authenticated;  -- never re-grant to anon
```

Then file a ticket to either wrap the call in a backend endpoint or refactor the function to `SECURITY INVOKER` with explicit RLS.

---

## Why this is one PR, not 54

The original P1-3 wording suggested per-function authorization. With the empty-frontend finding, that's unnecessary: every function is in the same bucket. Apply in one transaction; advisor count drops to zero; rollback is per-function if anything breaks. The largest risk is a forgotten signature mismatch, which the signature-dump step above catches before apply.

---

## Next action

1. Run the signature-dump query and reconcile.
2. Authorize `mcp__supabase__apply_migration` with the SQL block above.
3. Re-run advisor — expect `anon_security_definer_function_executable` and `authenticated_security_definer_function_executable` to both be 0.
