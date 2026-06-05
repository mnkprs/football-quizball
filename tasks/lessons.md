# Lessons (Self-Improvement Log)

Per global CLAUDE.md §3: after any user correction, capture the pattern here so future-me doesn't repeat the mistake.

## 2026-05-24 — Plan documents must embed the orchestrate prompt per step

**Correction**: User said "from now on every time you orchestrate a plan, add the orchestrate custom prompt to the each step of the plan."

**Rule**: When `/ecc:plan-orchestrate` is run against a plan document in this repo, also patch the plan document itself so each step contains a fenced `**Orchestrate command**:` block with the exact `/orchestrate custom "..." "..."` line. The plan becomes the durable execution record — paste-ready, self-contained, surviving sessions.

**Where to add**: at the bottom of each step section, before the next `---` separator.

**Format**:
````markdown
**Orchestrate command**:
```bash
/orchestrate custom "<agents>" "<task description>"
```
````

**Applies to**: any new plan in `docs/plans/`, any update to an existing plan, and any plan handed to plan-orchestrate.

---

## 2026-06-04 — Reuse canonical chrome; don't make unilateral UX/architecture calls

**Correction**: After I built the UCL 2026 mode, the user said: *"there is a timer in question screen which is different from the other timers we have, for example in solo quiz and solo ranked modes. you didnt maintain this consistency. also all questions are multiple choice which is fine but you took action on your own for it."*

**What I did wrong**: For the new mode's question screen I hand-rolled a custom `.ucl-hud` timer + wired `<so-body-mc>` raw, instead of reusing the canonical in-game shell (`<so-question-chrome>` + `<app-game-question hostsChrome>`) that solo/ranked use. I also silently decided "MC-only" without flagging it.

**Rules**:
1. **A new game/feature surface MUST reuse the canonical shared components**, not a parallel re-implementation. For an in-game question screen that means `<so-question-chrome>` (owns the `<so-meta-strip>` timer, difficulty pill, close/report) wrapping `<app-game-question hostsChrome>` (owns body dispatch, reveal, particles). Before building any screen, find the existing component the rest of the app uses and reuse it. A passing spec proves logic, NOT visual/structural consistency — verify in a real browser.
2. **Surface non-obvious product/UX decisions instead of taking them silently** (timer style, MC-only vs typed, per-run count, etc.). State the default and confirm, especially after the user has flagged unilateral decisions once.
3. **Thin-wrapper flex trap**: a routed wrapper component that sits between `shell-main` and a `:host{flex:1}` engine breaks the height chain — the wrapper needs `host: { style: 'display: contents' }` (or its own flex) or content floats. Specs pass green while the layout is broken; browser-verify height-filling screens.

**Applies to**: any new mode/screen in `frontend/src/app/features/`, especially anything with an in-game question UI.

---

## 2026-06-05 — Event-quiz generation: full column set + Vertex ONLY for embeddings

**Correction**: After I seeded UCL-2026 into `question_pool` with a minimal column set, the user said: *"questions are missing some data like popularity score, source_url etc. you should do exactly what we do in question generators"*, and then set the standing rule: *"if i ask you in the future to generate questions, you will do and ONLY use vertex for embeddings. do not omit the popularity score and the other columns you omitted before."*

**What I did wrong**: Inserted event questions with only `category/difficulty/question/competition_*/event_year/question_style/generation_version` — omitting the taxonomy + scoring fields every *generated* row carries. Treated parity as a later retrofit instead of the default.

**Rules** (when asked to generate event questions — Mundial 2026, etc., via the `event-quiz:gen-migration` path):
1. **No LLM for generation/taxonomy/scoring.** Questions hand-authored + web-verified; taxonomy hand-assigned (`subject_id`/`tags` validated against `canonical-entities.cleaned.json`, null where not canonical — exactly as the classifier nulls unknowns); `raw_score`/`allowed_difficulties` from the real `DifficultyScorer` (boot-free via stub deps), with `fame_score` difficulty-calibrated so each row's `raw_score` lands in its curated band.
2. **Populate the FULL column set from the start — never the minimal insert.** Required: `popularity_score`, `source_url`, `answer_type`, `subject_type/id/name`, `concept_id`, `tags`, `nationality`, `raw_score`, `allowed_difficulties`, plus `difficulty_factors` + `fifty_fifty_hint` in the `question` jsonb. (The upgraded `gen-event-pool-migration.ts` already emits all of these — keep it that way.) Do NOT populate `question_elo`/`specificity_score`/`combo_score` columns — those are null even on normal generated rows; populating them would *break* parity.
3. **Vertex is permitted for exactly ONE step: embeddings.** Run `pool:backfill-embeddings` (Vertex `text-embedding-004`) after seeding so the vectors share the pool's dedup space. This is the only Vertex touch — not generation, not the classifier. Easy to forget because it's a separate manual step; do not skip it.

**Applies to**: `backend/scripts/gen-event-pool-migration.ts`, `backend/seed-data/event-quiz/*.json`, the `EVENT_QUIZZES` registry, and any future event seeded into `question_pool`.
