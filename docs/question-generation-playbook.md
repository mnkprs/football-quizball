# Question Generation Playbook — Pool Questions for General Modes

How to author and insert questions into `question_pool` by hand (web-verified, no LLM) so they are drawn correctly by the general modes.

> **Verified against the codebase + live DB** (see the per-claim audit). Numbers and column names reflect current `main`. Where live data diverges from the "intended" shape, it's called out.

> **Draw coverage is NOT uniform** — not every category is served by every mode (see the table's "drawn by" column). Author into the slots the target mode actually draws.

> **Event modes are separate.** Temporary event quizzes (UCL 2026, …) come in two flavours: (a) the original *client-side* static set (`generate-event-quiz.ts` → `frontend/public/<key>-questions.json`, never touches the pool), and (b) the *DB-pool-backed* variant — event questions inserted into `question_pool` with a `generation_version` marker and served read-only via a dedicated endpoint, which **does** follow this playbook (the UCL 2026 set uses this). This doc is the **general** process; the DB-pool event variant is the general process + a marker.

---

## Golden rules (read first)

1. **No LLM for generation / taxonomy / scoring.** Questions are hand-authored + web-verified; taxonomy is hand-assigned.
2. **In this hand-authored flow, the only Vertex you invoke is the embedding step** (`text-embedding-004`) — it runs inside the insert script (Step 6), not as a separate command. You do not run generation or the classifier. (The wider codebase *does* use Gemini-via-Vertex for generation fallback and web-search integrity checks — but this offline flow runs none of that.)
3. **Populate the FULL column set — never a minimal insert.** Match what a current-pipeline (`3.3.0`) row carries (see the column reference). The UCL set originally shipped minimal and had to be retrofitted; do not repeat that.
4. **Questions are NOT always multiple-choice.** For `trivia` (HISTORY/GEOGRAPHY) and `player-id` (PLAYER_ID), `wrong_choices` is **optional** — a large share of live rows have none. The structured categories (GUESS_SCORE/HIGHER_OR_LOWER/TOP_5) are never MCQ.
5. **Fact-check everything.** Web-verify every score, stat, ranking, career, and year. A wrong fact in the live pool is a wrong question in real games. Reject on any unverifiable claim.
6. **`difficulty` must be consistent with `raw_score`** for the *dynamic* categories. Old events skew HARD — not mainly via the date weight (which is the smallest, 0.15), but via the **modern-era difficulty floor** + **fame-decay** + HISTORY's category weight overrides (see Step 4).

---

## The categories and their question shapes

`question_pool` board categories. **`wrong_choices`** (always length 3 when present) makes a row MCQ; **`meta`** carries the structured payload. "drawn by" = which modes serve the category.

| category | `question_style` | shape | `answer_type` (common; not exhaustive) | difficulty | drawn by |
|---|---|---|---|---|---|
| **HISTORY** | `trivia` | trivia — `wrong_choices[3]` **optional** (MCQ or open) | `team_name` (most), `player_name`, `country`, `year`, `number`, `string`, … | dynamic E/M/H | solo · duel · board |
| **GEOGRAPHY** | `trivia` | trivia — `wrong_choices[3]` **optional** | `country`, `string`, … (many rows have `answer_type=null`) | dynamic E/M/H | solo · duel · board |
| **PLAYER_ID** | `player-id` | career-clue riddle (TEXT, no image) — `meta:{career[],position,nationality}` **always**; `wrong_choices[3]` **optional** | `player_name` | **fixed MEDIUM** | solo · duel · board |
| **GUESS_SCORE** | `guess-score` | structured — `meta:{date,home_team,away_team,home_score,away_score,competition}`, `correct_answer:"H-A"`, no `wrong_choices` | `score` | dynamic E/M/H | solo · duel · board |
| **HIGHER_OR_LOWER** | `higher-or-lower` | structured — `meta:{player,season,real_value,shown_value,competition}`, `correct_answer:"higher"\|"lower"\|"equal"`, no `wrong_choices` | `boolean` (also `string`) | **fixed MEDIUM** | solo · **board** (NOT duel) |
| **TOP_5** | `top5` | structured — `meta:{top5:[{name,stat}×5]}`, `correct_answer:` 5 names comma-joined, no `wrong_choices` | `list` | **fixed HARD** | **board only** (NOT solo/duel) |

- **`LOGO_QUIZ`** is out of scope — separate pipeline (`LogoQuizService`); its rows carry null `question_style`/`answer_type`.
- **`GOSSIP`** is a **retired** category (legacy rows exist, `question_style='trivia'`) — no longer drawn by the board. Do **not** author into it.
- `answer_type` column vocab is the 9-value classifier set: `string` / `year` / `number` / `team_name` / `player_name` / `country` / `score` / `boolean` / `list`. The per-category lists above are the common values, not limits.

**Common jsonb keys (every category):** `question_text`, `correct_answer`, `explanation`, `fifty_fifty_hint` (string or `null` — universal), `fifty_fifty_applicable` (bool). Plus `difficulty_factors` (see Step 4) — **but** this is a *recent* invariant: an old strip-trigger removed it from pre-`20260626000000` rows (unrecoverable), so most legacy rows lack it. New rows you author **must** carry it.

> The `question_pool_enforce_jsonb_shape` trigger strips exactly **`id`, `category`, `difficulty`, `points`, `source_url`, `image_url`** from the jsonb on insert/update. Of those, `id/category/difficulty/source_url/image_url` are real **columns**; **`points` is neither in the jsonb nor a column** — it's computed at draw time via `resolveQuestionPoints(category, difficulty)`. `difficulty_factors` and `fifty_fifty_hint` are **kept**.

### Fixed-difficulty vs dynamic categories

- **Fixed** (`CATEGORY_FIXED_DIFFICULTY`): PLAYER_ID → MEDIUM, HIGHER_OR_LOWER → MEDIUM, TOP_5 → HARD. The scorer **forces** these before any dynamic resolution, so `raw_score` being off-band for them is **expected** — don't "fix" it. (Legacy rows include some EASY/MEDIUM strays; the forced value is the canonical one.)
- **Dynamic**: HISTORY, GEOGRAPHY, GUESS_SCORE — difficulty is derived from `raw_score`, so factors must place it in the right band (Step 4).

### Valid (category, difficulty) slots

The board only draws these (`CATEGORY_DIFFICULTY_SLOTS`). There is **no EXPERT board slot** — never let a question's stored `difficulty` resolve to EXPERT (it would be undrawable). (EXPERT *may* appear inside `allowed_difficulties` alongside HARD — those rows are still drawn via their HARD slot.)

| category | valid difficulties |
|---|---|
| HISTORY / GEOGRAPHY / GUESS_SCORE | EASY, MEDIUM, HARD |
| PLAYER_ID / HIGHER_OR_LOWER | MEDIUM |
| TOP_5 | HARD |

---

## The process

### Step 0 — Pick the target (category + difficulty slot)

Find the thinnest slots with `supabase/scripts/pool_backfill_targets.sql` (per-category totals + per-valid-slot ranking). Respect the valid-slots table **and** the "drawn by" column — e.g. don't seed TOP_5 expecting solo/duel coverage; it's board-only.

### Step 1 — Choose the format

Lock `question_style`, whether you'll include `wrong_choices` (optional for trivia/player-id) or a `meta` object (structured), and the `answer_type`. **Do not assume MCQ.**

### Step 2 — Author + fact-check the content

- Author the question text, the correct answer, and (if MCQ) 3 distinct plausible wrong choices and/or the `meta` object.
- **Web-verify every concrete fact.** Treat verification as a gate: if a claim can't be confirmed, fix or drop it. (In the UCL/smoke-test runs this caught a real error — a player "finished at Montreal Impact" when he retired at Phoenix Rising — and rejected it.)
- Note what was verified and against which source; keep a real `source_url` (Step 5).

### Step 3 — Assign taxonomy (by hand, no LLM)

- `popularity_score` (1–100): real subject fame.
- `subject_type` / `subject_id` / `subject_name`: `subject_id` **must** be a canonical slug from `backend/src/questions/classifiers/canonical-entities.cleaned.json`. No match → set **all three null** (exactly what the classifier does). Country subjects use the ISO-alpha-2 slug (`br`, `gr`). Never invent a slug.
- `concept_id`: reusable kebab concept.
- `answer_type`: from the 9-value vocab.
- `nationality`: lowercase ISO-alpha-2, player/manager subjects only.
- `time_sensitive`: true only if the answer can change; settled facts false.
- `tags`: canonical slug union (subject + competition + nationality + mentions); drop non-canonical names; null if empty.
- `competition_id`: canonical league/trophy slug if competition-scoped (drives the trigger that fills `league_tier`/`competition_type`); else null.

### Step 4 — Score with the REAL DifficultyScorer

Run `DifficultyScorer.score(factors)` for `raw_score` + `allowed_difficulties`. **Don't hand-compute it.** Run it **boot-free**: instantiate `new DifficultyScorer(answerTypeStub, thresholdStub)` where `thresholdStub.getThresholds()` returns the prod defaults (`rawThresholdEasy 0.26`, `rawThresholdMedium 0.44`, `boundaryTolerance 0.08`) and `answerTypeStub.getModifier()` looks up a snapshot of the `answer_type_modifiers` table. The scorer's other helpers (date score, tier, fame decay) are pure.

`difficulty_factors` (stored in the jsonb **and** fed to the scorer):

```
{ event_year, competition, fame_score, category, answer_type (SPACE form), specificity_score, combinational_thinking_score }
```

Recipe that lands in-band **given a recent `event_year` + a tier-1 (familiar) competition + ~0 answer-type modifier**: **EASY** fame 9 / spec 2 / comb 1 → raw ≈ 0.14; **MEDIUM** fame 5 / 5 / 3 → ≈ 0.34; **HARD** fame 3 / 8 / 6 → ≈ 0.48 (under the 0.62 EXPERT line). (`fame_score` here is a *difficulty signal*, not subject fame — `popularity_score` carries true fame. The SPACE-form `answer_type`, e.g. `"team name"`, hits `answer_type_modifiers`; distinct from the underscore `team_name` column value.)

**Why recency matters (dynamic categories).** Old events skew hard via three mechanisms, not the date weight:
- `applyModernEraFloor` — a hard age gate: promotes EASY→MEDIUM for **all** categories at age ≥ 26, and forces →HARD for **HISTORY and TOP_5** at age ≥ 36. (It never produces EXPERT — only raw ≥ 0.62 does, via the dynamic map.)
- **Fame-decay** erodes the fame discount with age (floored).
- HISTORY's per-category weights raise the date weight (0.3) and drop familiarity (0.1).

Practical guidance:
- **EASY / MEDIUM**: use recent events (≈ last 3 years), or set `event_year = current year` for current all-time-records / timeless facts (stadium location, confederation membership) — a current `event_year` gives age 0 and skips the floor.
- **HARD**: recent event + obscure detail (high `specificity_score`) + a **tier-1 (familiar) competition**. The scorer caps a HARD raw at MEDIUM for dynamic non-GUESS_SCORE questions on a tier > 1 competition (AFCON, Copa Libertadores get downgraded; GUESS_SCORE is exempt).
- **Validate**: for dynamic categories the scorer's verdict must equal the intended slot; tune factors / pick a more recent or more familiar subject until it does. Never store a row whose resolved `difficulty` is EXPERT.

### Step 5 — Build the row (full column set)

Assemble the full column set (see reference) + the category-correct jsonb. **Set `source_url` explicitly** in your insert (the main generator leaves the column null and relies on the integrity verifier to backfill it — but in this hand flow you write it). Leave `embedding` out of the built row — the insert script (Step 6) embeds each row and stores the vector with it — and leave `league_tier`/`competition_type` to the trigger. Leave `question_elo`/`specificity_score`/`combo_score` columns **NULL** (the current pipeline doesn't write them — scoring inputs live in `difficulty_factors`; older rows have them only from a retired backfill). Stamp a `generation_version`.

### Step 6 — Check, then insert (`seed-pool-refresh.ts`)

```
cd backend
npx ts-node scripts/seed-pool-refresh.ts --dir <seed-data-subdir> --version <generation_version>          # dry run — writes nothing
npx ts-node scripts/seed-pool-refresh.ts --dir <seed-data-subdir> --version <generation_version> --apply
```

The script (logic in `backend/src/questions/pool-refresh-seeder.ts`) checks every built row **before** it inserts anything, and inserts each surviving row **with its embedding**:

1. **Idempotency** — aborts if rows with this `generation_version` already exist.
2. **Exact duplicates** — `question_text` + `correct_answer` against the whole live pool (accent- and punctuation-insensitive). Skipped and listed.
3. **Near-duplicates** — each remaining row is embedded (Step 7) and run through `find_near_duplicate_in_pool` for its category, the same RPC and 0.12 cosine-distance threshold the generator uses, and is also compared with the rows accepted earlier in the same set. A row inside the threshold is **skipped** and listed with *every* match: matched row id (or draft id), `generation_version`, text, answer, distance, and whether the answers are the same.
4. **Insert** (`--apply` only) — the rows that passed, each with its vector. No row lands with `embedding = NULL`.

**Read the dry run before `--apply`.** The vector check is deliberately conservative, and it has false positives on templated wording — "Name the top 5 goalscorers of the 2023-24 Serie A season" sits at distance ~0.02 from the 2022-23 question. For each listed row decide:

- **Same fact** (typically `SAME answer`, or the same match with home/away swapped) → leave it skipped; delete it from the draft if you want a clean set.
- **Different fact** → release it by id: `--allow-near-dup <draft_id>[,<draft_id>...]` (pass it on the dry run first to see the result, then with `--apply`). Released rows are printed with the matches that were waived, so the decision is on record in the run output.

`PLAYER_ID` rows all share the stem "Identify the player from their career path:", so their vectors are identical. A match with the same stem and a **different** `correct_answer` is not treated as a duplicate (the script reports how many rows passed this way); the same stem with the same answer is an exact duplicate.

**Fail closed.** The run stops before inserting anything if an embedding cannot be produced, if the RPC errors (after one retry), or if a category in the set has pool rows with `embedding IS NULL` — the RPC cannot see those, so the script tells you to run `npm run pool:backfill-embeddings -- --apply --category <X>` first (rows seeded by an event-quiz SQL migration are the usual cause).

Needs `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`, `REDIS_URL`, and Vertex credentials (`VERTEX_AI_KEY` or `GOOGLE_CLOUD_PROJECT`) in `backend/.env`. Rollback is one statement: `DELETE FROM question_pool WHERE generation_version = '<marker>';`.

> **Do not insert hand-authored rows any other way** (ad-hoc supabase-js, SQL console). Rows inserted around this script skip the near-duplicate check and land without an embedding, which is how two `pool-refresh-2026-08-v2` rows came to duplicate `mundial2026-v1` event questions. The DB-pool **event** variant is the one exception: it is seeded by a generated SQL migration (plus an `event-quiz` registry entry and the read-only `/api/event-quiz/:key` endpoint), so run `npm run pool:backfill-embeddings -- --apply --category <category>` right after applying it.

### Step 7 — Embeddings (the only Vertex step — now part of Step 6)

There is no separate command to run for a refresh set. `seed-pool-refresh.ts` embeds each row's `question_text` through `LlmService.embedTexts` — Vertex `text-embedding-004` (`EMBEDDING_MODEL` env-overridable), 768 dimensions (the `embedding vector(768)` column enforces the size) — the same call the generator and the backfill use, so the vectors share the pool's dedup space.

Why it cannot be deferred: a NULL embedding is a dedup blind spot. `find_near_duplicate_in_pool` filters `embedding IS NOT NULL` (default cosine-distance threshold 0.12), so an un-embedded row is invisible to near-duplicate detection, both for the generator and for the next refresh set.

`npm run pool:backfill-embeddings -- --apply [--category X]` still exists for rows that arrive by SQL migration (event-quiz seeds) and for historical NULL rows. `npm run pool:dedupe-near` remains an after-the-fact cleanup tool; it is not part of this flow. Note that it only pairs rows whose hand-assigned taxonomy (`subject_id`, `concept_id`, …) is compatible, so it does not surface duplicates between two hand-authored sets that tagged the same fact differently.

### Step 8 — Verify (parity audit)

`seed-pool-refresh.ts --apply` prints this audit after the insert. Query the new rows (by `generation_version`) and confirm:

- Every metadata column populated: `raw_score`, `popularity_score`, `source_url`, `answer_type`, `concept_id`, `tags`, and `question ? 'difficulty_factors'`. (The `difficulty_factors` check is valid for **new** rows only — legacy rows lack it by design.)
- jsonb shape correct per category: structured rows have `meta`; MCQ rows have `wrong_choices[3]` (optional for trivia/player-id).
- `league_tier` / `competition_type` trigger-filled where `competition_id` is canonical.
- `raw_score` in the band for the stored `difficulty` (dynamic categories) — accept fixed-difficulty categories being off-band by design.
- `embedding IS NOT NULL`, `vector_dims = 768` for every row with the marker. The script's post-insert audit prints `rows with NULL embedding` and exits non-zero if it is not 0.

---

## Column reference

The `question_pool` write-set written by the current pipeline (`persistQuestionsToPool`, `backend/src/questions/pool-seed.service.ts`). For a hand-authored insert, match this set.

| column | source |
|---|---|
| `id` | identity (auto uuid; omit and let Postgres generate) |
| `category`, `difficulty` | the slot |
| `used` | `false` |
| `allowed_difficulties` | scorer (`text[]`) |
| `generation_version` | version / event marker |
| `question` | jsonb (category-shaped) |
| `raw_score` | DifficultyScorer |
| `embedding` | Vertex `text-embedding-004`, 768 dims — written **with the row** by `seed-pool-refresh.ts` (never NULL). Not part of `rows.built.json`. |
| `league_tier`, `competition_type` | **trigger-filled** from `competition_id` (`trg_sync_competition_meta`); generator overrides win via COALESCE |
| `competition_id` | canonical league/trophy slug (or null) |
| `event_year` | the question's referenced year (or current year for timeless/record facts) |
| `subject_type`, `subject_id`, `subject_name` | canonical (or all null) |
| `question_style` | per category |
| `answer_type` | 9-value column vocab |
| `concept_id` | kebab concept |
| `popularity_score` | 1–100 subject fame |
| `nationality` | lowercase ISO-alpha-2 (player/manager only) |
| `time_sensitive`, `valid_until` | usually `false` / null |
| `tags` | canonical slug union (`text[]`) |
| `source_url` | **NOT written by the main generator** (the integrity verifier promotes it later). In this hand flow, set it explicitly. |
| `question_elo`, `specificity_score`, `combo_score` | **leave NULL** — the current pipeline doesn't write them (scoring inputs live in jsonb `difficulty_factors`). Legacy rows have them from an older pipeline; don't populate them on new rows. |

Not columns: `points` (computed via `resolveQuestionPoints`); `era` is `GENERATED ALWAYS` from `event_year` (never write it).

---

## Gotchas

- **Mixed-format trivia/player-id:** `wrong_choices` is optional and unenforced — a HISTORY/GEOGRAPHY/PLAYER_ID row without it still draws and renders. Author the shape you intend; the pipeline won't guarantee it.
- **Draw coverage isn't universal:** TOP_5 = board only; HIGHER_OR_LOWER = solo + board but **not** duel. Seeding them expecting solo/duel coverage wastes effort.
- **`points` lives nowhere** — dropped from jsonb, no column, derived at draw time.
- **`difficulty_factors` is a recent invariant** — legacy rows lack it; don't treat a missing-factors legacy row as an authoring error.
- **No EXPERT board slot** — keep dynamic-category questions recent/familiar so they top out at HARD.
- **Fixed-difficulty categories** ignore `raw_score` for their difficulty — don't "fix" their off-band raw.
- **Two answer_type vocabularies:** the column uses `team_name` (classifier vocab); `difficulty_factors.answer_type` uses the space form `team name` (to hit `answer_type_modifiers`).
- **Canonical slugs only** for `subject_id`/`tags` — invented slugs corrupt the entity graph; null is correct when no match.
- **jsonb-shape trigger** (`question_pool_enforce_jsonb_shape`) strips `id/category/difficulty/points/source_url/image_url`; **competition-meta trigger** (`trg_sync_competition_meta`) fills `league_tier`/`competition_type` from `competition_id` (warns + leaves null on unknown slug).
- **Migrations:** every `SECURITY DEFINER` function must `SET search_path = public, pg_temp`; new filenames must sort after the current max timestamp.

---

## Tooling

| tool | purpose |
|---|---|
| `supabase/scripts/pool_backfill_targets.sql` | find the thinnest (category, difficulty) slots |
| `backend/src/questions/difficulty-scorer.service.ts` | the real scorer (run boot-free with stub deps — see Step 4) |
| `backend/scripts/build-pool-refresh-rows.ts` | drafts → `rows.built.json` (real scorer + canonical taxonomy, offline) |
| `backend/scripts/seed-pool-refresh.ts` | Steps 6–8: exact + near-duplicate check, embed, insert, audit (dry run by default) |
| `backend/src/questions/pool-refresh-seeder.ts` | the check/insert logic behind that script (unit-tested) |
| `backend/scripts/backfill-pool-embeddings.ts` (`pool:backfill-embeddings`) | embeds rows that are already in the pool with `embedding IS NULL` (event-quiz SQL seeds, historical rows) — not needed after `seed-pool-refresh.ts` |
| `backend/src/questions/classifiers/canonical-entities.cleaned.json` | the canonical slug list for `subject_id`/`tags` |
| `backend/src/questions/config/category.config.ts` | `CATEGORY_DIFFICULTY_SLOTS`, `CATEGORY_FIXED_DIFFICULTY`, `SOLO_DRAW_CATEGORY_ORDER`, `DUEL_CATEGORIES` |
| `backend/src/questions/config/difficulty-scoring.config.ts` | thresholds (EASY 0.26 / MEDIUM 0.44 / EXPERT 0.62), weights, modern-era floors |

> The DB-pool **event** variant adds an `event-quiz` migration generator + registry; on `main` (post the event-quiz-DB-pool work) event questions live in `question_pool`. The boot-free scorer pattern in Step 4 is the reusable core for both.
