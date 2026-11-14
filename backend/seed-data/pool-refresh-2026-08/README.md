# pool-refresh-2026-08 — recent-era question drafts (UNVETTED)

Batch of hand-authored, web-verified questions targeting **2021 - mid-2026** events,
to rebalance the pool away from pre-2000 content. Authored 2026-08-04 following
`docs/question-generation-playbook.md` (web search per fact, `source_url` +
`verification_note` per question, real-`DifficultyScorer` band validation).

**Status: INSERTED 2026-08-04** — 99 rows live in `question_pool` under
`generation_version = 'pool-refresh-2026-08-v1'` (geo-r26-001 skipped as an
exact-text duplicate of an existing row). Embeddings backfilled the same day;
near-duplicate sweep clean for this batch. Rollback:
`DELETE FROM question_pool WHERE generation_version = 'pool-refresh-2026-08-v1';`

## Files

One JSON array per category, playbook shapes. All 100 rows pass
`validate-pool-refresh.ts` (structural + real-scorer band check) with 0 errors.

| file | bands (validated) | notes |
|---|---|---|
| `history.json` | 8 EASY / 8 MEDIUM / 8 HARD | trivia MCQ (`wrong_choices[3]`) |
| `geography.json` | 8 EASY / 11 MEDIUM / 5 HARD | trivia MCQ |
| `guess-score.json` | 7 EASY / 9 MEDIUM / 8 HARD | structured `meta`, `correct_answer` `"H-A"` |
| `player-id.json` | 10 MEDIUM (fixed) | `meta.career` complete senior path |
| `higher-or-lower.json` | 10 MEDIUM (fixed) | `meta.real_value`/`shown_value` |
| `top5.json` | 8 HARD (fixed) | `meta.top5[5]`, comma-joined answer |

**Tier-map fix (2026-08-04, ships with this batch).** `LEAGUE_FAMILIARITY_TIERS`
(`config/league.config.ts`) had no entries for the Euros, Copa America, FIFA Club
World Cup, AFCON, Women's World Cup, Olympics or Ballon d'Or — they fell through
to the tier-3 default, and `TIER_DOWNGRADE_THRESHOLD = 1` caps dynamic HARD at
MEDIUM for every non-tier-1 competition (GUESS_SCORE is exempt from that cap but
its +0.09 score answer-type modifier blocked EASY instead). The config now adds:
tier 1 `UEFA European Championship` + `Ballon d'Or`; tier 2 `Copa America`,
`FIFA Club World Cup`, `Africa Cup of Nations`, `FIFA Women's World Cup`,
`Olympic Games`, `The Best FIFA Football Awards`, plus fuzzy-miss aliases
`Major League Soccer` and `UEFA Europa Conference League`. Scorer + mayhem
suites (113 tests) and the production typecheck pass; no spec pinned the old
tiers. Existing pool rows are unaffected (difficulty is frozen at generation).

Rows that remain MEDIUM by design after the fix: dynamic HARD still requires a
**tier-1** competition, so tier-2-anchored venue questions
(geo-r26-018 Copa, geo-r26-019 Olympics, geo-r26-024 Club World Cup) stay
MEDIUM, and tier-2 GUESS_SCORE can't reach EASY (floor raw ~0.33), so the Copa
America and Club World Cup final scores (gsc-r26-005/006) are MEDIUM with EASY
in `allowed_difficulties`. Bumping those tournaments to tier 1 would unlock
them — an audience-calibration call, not taken here.

Draft-only fields (dropped at insert): `verification_note`, `answer_type_column`
(becomes the `answer_type` column), and top-level convenience copies of
`event_year`/`competition`.

## Vetting checklist (per question)

1. Is the fact right? Spot-check against `source_url` / `verification_note`.
2. Is the question unambiguous with exactly one correct answer?
3. Do the wrong choices / shown_value / decoy feel plausible but clearly wrong?
4. Does the difficulty label match your gut for a casual fan?
5. Delete rejected questions from the array (or mark them and tell Claude).

## Re-validate after editing

```
cd backend
npx ts-node scripts/validate-pool-refresh.ts seed-data/pool-refresh-2026-08/{history,geography,guess-score,player-id,higher-or-lower,top5}.json
npx ts-node scripts/validate-pool-refresh.ts --tune <file>   # auto-nudge factors back into band
```

Don't use a bare `*.json` glob here — this directory also contains `rows.built.json`
(a built DB-row artifact, nested under `question`, not a flat draft file), which the
validator will misread and report as ~100 false errors against. Name the draft files
explicitly, as above.

Structural checks + the real `DifficultyScorer` (boot-free, playbook Step 4).
`--tune` only ever adjusts the three judgement factors (fame/specificity/
combinational), never facts.

## After vetting (playbook Steps 3-8)

> This batch was inserted under the previous flow (insert, backfill embeddings, then a
> separate near-duplicate sweep). The steps below are the current flow — see
> `docs/question-generation-playbook.md` Steps 6-8 — and are what to follow when
> this directory is used as the template for a new batch.

1. Canonical taxonomy pass + row build —
   `npx ts-node scripts/build-pool-refresh-rows.ts --dir pool-refresh-2026-08 --version pool-refresh-2026-08-v1`
   writes `rows.built.json`: `subject_id`/`subject_name`/`tags`/`competition_id`
   from `classifiers/canonical-entities.cleaned.json` (null when no match), full
   column set per the playbook.
2. Dry run — writes nothing:
   `npx ts-node scripts/seed-pool-refresh.ts --dir pool-refresh-2026-08 --version pool-refresh-2026-08-v1`
   It lists exact duplicates and **near-duplicates**: every row within cosine
   distance 0.12 of a question already in its category (or of an earlier row of
   this set), with the matched row id, text, answer and distance. Go through that
   list. Same fact → leave it skipped. Different fact that only reads alike
   (another season, another match) → note its draft id for `--allow-near-dup`.
3. `npx ts-node scripts/seed-pool-refresh.ts --dir pool-refresh-2026-08 --version pool-refresh-2026-08-v1 --apply [--allow-near-dup <draft_id>,<draft_id>]`
   — inserts the rows that passed, each **with its embedding**
   (`generation_version = 'pool-refresh-2026-08-v1'`). The run stops without inserting if an
   embedding or the near-duplicate RPC fails. There is no
   `pool:backfill-embeddings` step and no separate near-duplicate sweep afterwards.
4. Parity audit per playbook Step 8 — printed by the script after the insert;
   `rows with NULL embedding` must be 0.
