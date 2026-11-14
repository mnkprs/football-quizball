# pool-refresh-2026-08-v3 — HARD-slot backfill (UNVETTED)

Small, targeted batch of hand-authored, web-verified questions filling the **HARD**
difficulty slot only, continuing the pool refresh started in `pool-refresh-2026-08`
(v1) and `pool-refresh-2026-08-v2`. Authored following
`docs/question-generation-playbook.md` (web search per fact, `source_url` +
`verification_note` per question, real-`DifficultyScorer` band validation).

Unlike v1/v2, this batch covers **only the four categories whose
`CATEGORY_DIFFICULTY_SLOTS` (`backend/src/questions/config/category.config.ts`)
actually include a `HARD` slot** — `HISTORY`, `GEOGRAPHY`, `GUESS_SCORE`, `TOP_5`.
`PLAYER_ID` and `HIGHER_OR_LOWER` are deliberately **skipped**: both are configured
`['MEDIUM', 'MEDIUM']` with no `HARD` slot at all, so a `HARD`-labeled row in either
category could never be drawn by the board layout — it would just be dead pool
weight. (`TOP_5` is `['HARD', 'HARD']` — already HARD-only by design, which is why
it's included here at all despite being "fixed difficulty" in v2's table.)

**Status: INSERTED 2026-08-09** — 40 rows landed in `question_pool` under
`generation_version = 'pool-refresh-2026-08-v3'`, embeddings backfilled, then
**1 row deleted** (`top5-r26c-003`, "most career Premier League appearances") by
the near-duplicate sweep — it matched a pre-existing legacy row
("most appearances in the Premier League", `generation_version 1.1.0`, March 2026)
that this batch's authoring had no visibility into (it only checked against v1/v2's
own content, not the full ~4000-row legacy pool). **39 rows live.**

The same sweep (`npm run pool:dedupe-near`, whole-pool scan, also covers v2) found
7 candidate pairs total; the LLM layer correctly rejected 5 as distinct facts
(e.g. "Buffon's Juventus appearances" vs "Buffon's career appearances" — different
stats, high embedding similarity) and confirmed 2 genuine duplicates. Only the one
above involved this batch (or v2) — the second confirmed pair was two pre-existing
legacy rows duplicating each other (both Sporting CP stadium questions, generation
1.3.0/3.0.1), unrelated to this pipeline and left alone rather than deleted as part
of this batch's scope.

Human-reviewed before insert. Rollback:
`DELETE FROM question_pool WHERE generation_version = 'pool-refresh-2026-08-v3';`

## Files

One JSON array per category, playbook shapes. All 40 rows pass
`validate-pool-refresh.ts` (structural + real-scorer band check) with 0 errors,
0 warnings.

| file | bands (validated) | notes |
|---|---|---|
| `history.json` | 10 HARD | trivia MCQ (`wrong_choices[3]`) |
| `geography.json` | 10 HARD | trivia MCQ |
| `guess-score.json` | 10 HARD | structured `meta`, `correct_answer` `"H-A"` |
| `top5.json` | 10 HARD (fixed) | `meta.top5[5]`, comma-joined answer |

No `player-id.json` / `higher-or-lower.json` in this batch (see rationale above) —
`build-pool-refresh-rows.ts` was updated to skip those two files when absent from a
batch directory instead of erroring, so it can run against this deliberately
4-category set.

Authored total: **40 rows** (10 HISTORY + 10 GEOGRAPHY + 10 GUESS_SCORE + 10 TOP_5),
100% HARD across all four files — no stray EASY/MEDIUM anywhere in the batch,
confirmed by both the validator's band summary and a post-build scan of
`rows.built.json`. **Live total: 39** after the near-dup sweep removed
`top5-r26c-003` (see Status above) — the files in this directory still show the
original 40 authored rows; `top5-r26c-003` was removed live but not from
`top5.json`/`rows.built.json` here, so this directory is a record of what was
authored and reviewed, not a live mirror of the pool.

## Row build (canonical taxonomy pass)

```
npx ts-node scripts/build-pool-refresh-rows.ts --dir pool-refresh-2026-08-v3 --version pool-refresh-2026-08-v3
```

writes `rows.built.json` (40 rows) with `subject_type`/`subject_id`/`subject_name`,
`competition_id`, and `tags` resolved from `classifiers/canonical-entities.cleaned.json`,
difficulty re-asserted against the real `DifficultyScorer` (throws on mismatch —
none did), and `raw_score`/`allowed_difficulties` computed.

- **subject null: 0 / 40.** Every row's subject heuristic (per-category, playbook
  Step 3) resolved to a canonical entity — no `null` `subject_id` in this batch.
- **competition_id null: 1 / 40.** `gsc-r26c-008` (Botafogo vs. PSG, 2025 FIFA Club
  World Cup group stage) — "FIFA Club World Cup" has no `league`/`trophy` entity in
  `canonical-entities.cleaned.json` (confirmed by direct lookup: zero matches for
  "Club World Cup" in `entities[].display_name`/`aliases`), consistent with the same
  gap already noted in v2's README for `geo-r26b-006`. `subject_id` for this row
  still resolves correctly to `botafogo` (a `team` entity) via the `GUESS_SCORE`
  fallback lookup, so only the competition tag is missing — not a data error, and
  not a correction to this batch (adding a Club World Cup entity is a follow-up to
  the canonical-entities file, same as v2 called out).

Draft-only fields (dropped at insert): `verification_note`, `answer_type_column`
(becomes the `answer_type` column), and top-level convenience copies of
`event_year`/`competition`.

## Vetting checklist (per question)

1. Is the fact right? Spot-check against `source_url` / `verification_note`.
2. Is the question unambiguous with exactly one correct answer?
3. Do the wrong choices / decoy scorelines feel plausible but clearly wrong?
4. Does HARD actually feel hard for a casual fan — not EASY/MEDIUM dressed up?
5. Check the 1 null-`competition_id` row above — confirm it's a genuine "no
   canonical entity yet" case (it is), not a typo'd competition name.
6. Delete rejected questions from the array (or mark them and tell Claude).

## Re-validate after editing

```
cd backend
npx ts-node scripts/validate-pool-refresh.ts seed-data/pool-refresh-2026-08-v3/{history,geography,guess-score,top5}.json
npx ts-node scripts/validate-pool-refresh.ts --tune <file>   # auto-nudge factors back into band
```

Don't use a bare `*.json` glob here once `rows.built.json` exists in this directory —
it's a built DB-row artifact (nested under `question`), not a flat draft file, and
the validator will misread every field and report ~320 false errors against it.
Name the 4 draft files explicitly, as above.

Structural checks + the real `DifficultyScorer` (boot-free, playbook Step 4).
`--tune` only ever adjusts the three judgement factors (fame/specificity/
combinational), never facts. After any edit that changes `id`s, wrong choices,
or `meta`, re-run `build-pool-refresh-rows.ts` (above) to regenerate
`rows.built.json` before seeding.

## After vetting (playbook Steps 3-8)

> This batch was inserted under the previous flow (insert, backfill embeddings, then a
> separate near-duplicate sweep). The steps below are the current flow — see
> `docs/question-generation-playbook.md` Steps 6-8 — and are what to follow when
> this directory is used as the template for a new batch.

1. Re-run the canonical taxonomy build if the drafts changed since the last
   `rows.built.json` (command above).
2. Dry run — writes nothing:
   `npx ts-node scripts/seed-pool-refresh.ts --dir pool-refresh-2026-08-v3 --version pool-refresh-2026-08-v3`
   It lists exact duplicates and **near-duplicates**: every row within cosine
   distance 0.12 of a question already in its category (or of an earlier row of
   this set), with the matched row id, text, answer and distance. Go through that
   list. Same fact → leave it skipped. Different fact that only reads alike
   (another season, another match) → note its draft id for `--allow-near-dup`.
3. `npx ts-node scripts/seed-pool-refresh.ts --dir pool-refresh-2026-08-v3 --version pool-refresh-2026-08-v3 --apply [--allow-near-dup <draft_id>,<draft_id>]`
   — inserts the rows that passed, each **with its embedding**
   (`generation_version = 'pool-refresh-2026-08-v3'`). The run stops without inserting if an
   embedding or the near-duplicate RPC fails. There is no
   `pool:backfill-embeddings` step and no separate near-duplicate sweep afterwards.
4. Parity audit per playbook Step 8 — printed by the script after the insert;
   `rows with NULL embedding` must be 0. This batch only adds HARD supply, so also check
   it actually moves the HARD/total ratio for HISTORY/GEOGRAPHY/GUESS_SCORE/TOP_5
   toward target, not just total row count.
