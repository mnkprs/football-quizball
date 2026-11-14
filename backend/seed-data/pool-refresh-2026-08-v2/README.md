# pool-refresh-2026-08-v2 — recent-era question drafts (UNVETTED)

Batch of hand-authored, web-verified questions targeting **2021 - mid-2026** events,
continuing the rebalance away from pre-2000 content started in `pool-refresh-2026-08`
(v1). Authored 2026-08-06/07 following `docs/question-generation-playbook.md` (web
search per fact, `source_url` + `verification_note` per question, real-`DifficultyScorer`
band validation).

**Status: INSERTED 2026-08-09** — 100 rows live in `question_pool` under
`generation_version = 'pool-refresh-2026-08-v2'`, embeddings backfilled, near-dup
sweep clean (see `pool-refresh-2026-08-v3/README.md` for the shared near-dup sweep
that covered both v2 and v3 against the full live pool). Human-reviewed before
insert. Rollback: `DELETE FROM question_pool WHERE generation_version = 'pool-refresh-2026-08-v2';`

**Correction (2026-11-14):** the sweep was not clean for this batch. Two rows
near-duplicate `mundial2026-v1` event questions that were already in `HISTORY` when
the batch was inserted: `hist-r26b-013` (Enzo Fernandez's red card in the 2026 final,
cosine distance 0.096) and `hist-r26b-007` (Rodri's Golden Ball, 0.100). The insert
only ran an exact-text scan, and `pool:dedupe-near` pairs rows only when their
hand-assigned taxonomy is compatible — these pairs carry different `subject_id` and
`concept_id`, so it cannot list them. `seed-pool-refresh.ts` now runs the
near-duplicate check before inserting (see "After vetting").

## Files

One JSON array per category, playbook shapes. All 100 rows pass
`validate-pool-refresh.ts` (structural + real-scorer band check) with 0 errors,
0 warnings.

| file | bands (validated) | notes |
|---|---|---|
| `history.json` | 6 EASY / 6 MEDIUM / 6 HARD | trivia MCQ (`wrong_choices[3]`) |
| `geography.json` | 6 EASY / 6 MEDIUM / 6 HARD | trivia MCQ |
| `guess-score.json` | 6 EASY / 6 MEDIUM / 6 HARD | structured `meta`, `correct_answer` `"H-A"` |
| `player-id.json` | 16 MEDIUM (fixed) | `meta.career` complete senior path |
| `higher-or-lower.json` | 16 MEDIUM (fixed) | `meta.real_value`/`shown_value` |
| `top5.json` | 14 HARD (fixed) | `meta.top5[5]`, comma-joined answer |

Total: **100 rows** (18 HISTORY + 18 GEOGRAPHY + 18 GUESS_SCORE + 16 PLAYER_ID +
16 HIGHER_OR_LOWER + 14 TOP_5), matching the target split for this batch.

## Row build (canonical taxonomy pass)

```
npx ts-node scripts/build-pool-refresh-rows.ts --dir pool-refresh-2026-08-v2 --version pool-refresh-2026-08-v2
```

writes `rows.built.json` (100 rows) with `subject_type`/`subject_id`/`subject_name`,
`competition_id`, and `tags` resolved from `classifiers/canonical-entities.cleaned.json`,
difficulty re-asserted against the real `DifficultyScorer` (throws on mismatch —
none did), and `raw_score`/`allowed_difficulties` computed.

- **subject null: 23 / 100.** Expected and by design — `subject_id` is null when
  the entity has no match in `canonical-entities.cleaned.json`, not a data error.
  The largest contributors are `PLAYER_ID` (10 of 16 rows) and `HIGHER_OR_LOWER`
  (10 of 16 rows): both categories key the subject off a specific active player
  name (`correct_answer` / `meta.player`), and the canonical entity list only
  covers a curated subset of players, so most current pros correctly resolve to
  `null` rather than a wrong/fuzzy match. The remaining 3 are `geo-r26b-012`
  (The Best FIFA Football Awards ceremony — no matching entity) and
  `top5-r26b-006`/`top5-r26b-012` (Ballon d'Or Feminin — the entity list has
  `Ballon d'Or` but not the Feminin variant as a distinct `league`/`trophy`
  entity, so the `TOP_5` competition-as-subject lookup misses).
- **competition_id null: 5 / 100.** `geo-r26b-006` (FIFA Club World Cup),
  `geo-r26b-012` (The Best FIFA Football Awards), `gsc-r26b-015` (UEFA Europa
  Conference League final), `top5-r26b-006`/`top5-r26b-012` (Ballon d'Or
  Feminin) — none of these four competition names have a `league`/`trophy`
  entity in `canonical-entities.cleaned.json` (this is the entity-classifier
  list `build-pool-refresh-rows.ts` reads for taxonomy; it's separate from the
  `LEAGUE_FAMILIARITY_TIERS` difficulty tier-map already fixed in v1, which
  these competitions **are** present in). Adding entities for these four would
  be a follow-up to the canonical-entities file, not a correction to this batch.

Draft-only fields (dropped at insert): `verification_note`, `answer_type_column`
(becomes the `answer_type` column), and top-level convenience copies of
`event_year`/`competition`.

## Dry-run duplicate scan (already done)

`seed-pool-refresh.ts` dedupes against the live pool by `question_text` alone, which
false-positives on templated categories — every `PLAYER_ID` row (v1 and v2 alike)
shares the literal stem `"Identify the player from their career path:"`, so a
text-only scan flagged all 16 v2 `PLAYER_ID` rows as "duplicates" of unrelated v1
players and would have silently dropped them on `--apply`. Fixed the scan to key on
`question_text` + `correct_answer` instead (`dedupeKey`, now in
`src/questions/pool-refresh-seeder.ts`).
A dry run against the live pool (2026-08-07) now reports **0 exact-content
duplicates, 100/100 rows would insert**. Re-run the dry run yourself
(`npx ts-node scripts/seed-pool-refresh.ts --dir pool-refresh-2026-08-v2 --version
pool-refresh-2026-08-v2`, no `--apply`) after any edit that changes `question_text`
or `correct_answer`, to reconfirm. (Since 2026-11 the same dry run also embeds each
row and lists near-duplicates — see "After vetting" below. That check did not exist
when this batch went in.)

## Vetting checklist (per question)

1. Is the fact right? Spot-check against `source_url` / `verification_note`.
2. Is the question unambiguous with exactly one correct answer?
3. Do the wrong choices / shown_value / decoy feel plausible but clearly wrong?
4. Does the difficulty label match your gut for a casual fan?
5. Check the 5 null-`competition_id` rows and 23 null-`subject_id` rows above —
   confirm each is a genuine "no canonical entity yet" case, not a typo'd
   competition/player name that should have matched.
6. Delete rejected questions from the array (or mark them and tell Claude).

## Re-validate after editing

```
cd backend
npx ts-node scripts/validate-pool-refresh.ts seed-data/pool-refresh-2026-08-v2/{history,geography,guess-score,player-id,higher-or-lower,top5}.json
npx ts-node scripts/validate-pool-refresh.ts --tune <file>   # auto-nudge factors back into band
```

Don't use a bare `*.json` glob here — this directory also contains `rows.built.json`
(a built DB-row artifact, nested under `question`, not a flat draft file), which the
validator will misread and report as ~100 false errors against. Name the draft files
explicitly, as above.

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
   `npx ts-node scripts/seed-pool-refresh.ts --dir pool-refresh-2026-08-v2 --version pool-refresh-2026-08-v2`
   It lists exact duplicates and **near-duplicates**: every row within cosine
   distance 0.12 of a question already in its category (or of an earlier row of
   this set), with the matched row id, text, answer and distance. Go through that
   list. Same fact → leave it skipped. Different fact that only reads alike
   (another season, another match) → note its draft id for `--allow-near-dup`.
3. `npx ts-node scripts/seed-pool-refresh.ts --dir pool-refresh-2026-08-v2 --version pool-refresh-2026-08-v2 --apply [--allow-near-dup <draft_id>,<draft_id>]`
   — inserts the rows that passed, each **with its embedding**
   (`generation_version = 'pool-refresh-2026-08-v2'`). The run stops without inserting if an
   embedding or the near-duplicate RPC fails. There is no
   `pool:backfill-embeddings` step and no separate near-duplicate sweep afterwards.
4. Parity audit per playbook Step 8 — printed by the script after the insert;
   `rows with NULL embedding` must be 0.
