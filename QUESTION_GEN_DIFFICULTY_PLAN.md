# Question Generation & Difficulty — Investigation + Improvement Plan

_Investigated 2026-06-01. Branch: `fix/landing-host-skips-api`._

> **EXECUTION STATUS (2026-06-01):** §4 **IC1–IC4 IMPLEMENTED & VERIFIED** — production typecheck clean (`tsconfig.build.json`), 15/15 suites / 290/290 tests pass, adversarial verify GREEN (math-oracle + prompt-consistency + regression). **Nothing committed; live pool untouched** (no `migrate-pool-difficulty` apply). Files: `difficulty-scorer.service.ts`, `difficulty-scoring.config.ts`, `base-generator.ts` (+ helper), 7 generators, `prompt-helpers.ts`, `difficulty-prompts.config.ts`. (IC4 touched **7** generators, not 8 — only 7 had an inline fame definition.)
>
> **Tuning note for the dry-run:** with these constants, a HISTORY World Cup final scores **HARD at fame ≤9 but MEDIUM at fame 10** (1998 → 0.433). That's intended (true present-day-iconic survives as MEDIUM, not EASY — the modern-era floor still bars EASY). If you want pre-2000 to read HARD *even at fame 10*, nudge HISTORY date weight / `DATE_SCORE_MID_HISTORY_SLOPE` / lower `FAME_MIN_DECAY` and re-check the dry-run distribution.
>
> **IC6 DONE (2026-06-01):** `YEAR_RANGES_EASY` → 2010+ and `YEAR_RANGES_MEDIUM` → 2000+ (dropped the 1990s, now HARD for HISTORY) in `diversity-dimensions.config.ts`, aligning generation sampling with the steeper scorer. Typecheck clean, 290/290 pass. Final windows still to be confirmed against the dry-run distribution.
>
> **A3 DONE (2026-06-01, solo + duel):** per-question `question_elo` learning loop — new `elo_games` counter + atomic `update_question_elo` RPC (`SELECT FOR UPDATE`, LOGO_QUIZ-guarded), **flat** band seed folded into the `MigratePoolDifficultyService` rescore pass (idempotent, `WHERE question_elo IS NULL`), solo read-swap (no-op until ELOs drift) + solo/duel flag-gated write-back via `ENABLE_QUESTION_ELO_LOOP` (default off). Migration `20260625000000` **written, NOT applied**. Typecheck clean, 443 tests pass, adversarial verify GREEN. **Note:** solo & duel *do* draw LOGO rows — the RPC's LOGO_QUIZ guard is load-bearing.
>
> **A4 (partial):** fixed the safe duel-timeout `recordAnswerOutcome` gap. **Found but deferred to their own ticket** (don't fold into a difficulty PR): blitz `mark_blitz_questions_seen` FK mismatch (breaks per-user dedup **and** blitz `times_shown`), battle-royale never bumps `times_shown`, untracked `draw_blitz_*` RPCs, `record_answer_outcome` dual-match. ⇒ `times_shown` is unusable as an exposure denominator until these land (A3 sidesteps it via the dedicated `elo_games` counter).
>
> **⚠ ROLLOUT FINDING (2026-06-02): the existing pool can't be re-banded.** The dry-run preview showed **0 changes across all 5,400 rows** — not agreement, but inability to score: Phase 2A/2D **strip `difficulty_factors` from the `question` jsonb**, and `fame_score` (intended for `popularity_score` but never wired) + the `competition` string were never promoted to columns. So `MigratePoolDifficultyService.scoreQuestionWithDetails(row.question)` returns `'missing difficulty_factors'` for every row → the migrate endpoint is a **no-op on the existing pool**, and `fame_score` is unrecoverable for those rows. Consequences: IC1-4 applies to **newly generated** questions only (scored in-memory at generation, before the strip); the `question_elo` migrate-seed also seeds nothing (RPC still lazy-seeds on first rated answer, so the loop is unaffected); existing rows acquire no EXPERT. **Decision: new-only + forward-fix.**
>
> **FORWARD-FIX DONE (2026-06-02):** stop stripping `difficulty_factors` from the jsonb so future rows stay re-scorable — `pool-seed.service.ts` (keep it in the insert payload) + migration `20260626000000` (recreate `enforce_question_jsonb_shape` to strip only the true duplicates). It's server-only (stripped before clients by `getQuestionById`). Typecheck clean, 21 tests pass. Existing rows stay as-is (their factors are already lost).
>
> **Not yet done:** IC5 (optional per-category date weights); the A4 blitz/BR counter fixes; B2/D (distractor plausibility, inline verification); Tier C (activate on play volume); optional one-off **fame-blind re-band** of the existing pool from columns if old questions must feel harder retroactively.

---

## 1. How the system works today (verified against source)

### Generation pipeline
- Per-category LLM generators (`backend/src/questions/generators/*.generator.ts`) call `LlmService.generateStructuredJson` (Gemini 2.5 Flash → DeepSeek fallback, `backend/src/llm/llm.service.ts`).
- Each generator emits a fixed JSON shape including **self-reported difficulty factors**: `fame_score` (1–10), `specificity_score` (1–5), `combinational_thinking_score` (1–10), `event_year`, `competition`.
- Heavy diversity machinery (`diversity/prompt-helpers.ts`): anti-convergence bans, concept steering, entity targets, avoid-lists, squad-player bias, non-inferable-answer rule. This is genuinely good and not the problem.
- Factual accuracy relies on **training-data recall only** (`getFactualAccuracyInstruction`: "Use your knowledge only. Do not guess.").
- An **opt-in** LLM fact-checker exists (`pool-integrity-verifier.service.ts` + `validators/question-integrity.service.ts`), gated by `ENABLE_INTEGRITY_VERIFICATION`, run as a batch/cron — **not inline at generation**. It fixes wrong answers, deletes hallucinations, can backfill `source_url`.

### Difficulty calculation (`difficulty-scorer.service.ts`)
Deterministic formula over the LLM's self-reported factors:
```
raw = 0.06 (offset)
    + W_DATE(0.15)        * dateScore(event_year)
    + W_FAMILIARITY(0.35) * familiarity(league tier 1–5)
    + W_FAME(0.30)        * normalizeFame(fame_score, tier)
    + specificityModifier (≤0.12) + combinationalModifier (≤0.10)
    + answerTypeModifier + categoryModifier + multiAnswerBonus
```
Then `raw` → band: `<0.26 EASY`, `<0.44 MEDIUM`, `<0.62 HARD`, else EXPERT — with tier-downgrade, modern-era floors, fixed-difficulty categories (PLAYER_ID/HIGHER_OR_LOWER=MEDIUM, TOP_5=HARD), and rejection rules.

### Serving / ELO (`solo/elo.service.ts`, `solo/solo.types.ts`)
- Solo picks difficulty from player ELO, then draws a question of that band.
- **Every question of a band is treated as one fixed ELO**: EASY=700, MEDIUM=1100, HARD=1550, EXPERT=2100. A trivial EASY and a borderline-MEDIUM EASY are identical to the rating math.
- Player ELO updates via standard Elo expected-score vs. that fixed question ELO. **The question side never updates.**

---

## 2. Core findings (the "why")

| # | Finding | Severity |
|---|---------|----------|
| **F1** | **The LLM grades its own difficulty, and the prompt tells it the answer key.** `DIFFICULTY_CRITERIA` says "use fame 7–9 for EASY…". Asked for an EASY question, the model emits fame=8/spec=2 to hit the band — so the scorer measures the model's *intent to label*, not the question's *real* difficulty. The formula is deterministic but its inputs are gameable self-reports. | HIGH |
| **F2** | **Difficulty is frozen at generation.** Rich play-stats (`times_shown/correct/wrong/timed_out/total_response_ms`) are collected but **never** fed back into `raw_score`/`difficulty`/question-ELO. The system cannot learn it was wrong about a question. | HIGH |
| **F3** | **Fame/familiarity double-count when `fame_score` is null.** `normalizeFame(null, tier) = (tier-1)/4` = exactly `familiarityScore`. So tier drives `0.35 + 0.30 = 0.65` of raw for those rows — league obscurity gets ~2× its intended weight. | MEDIUM |
| **F4** | **No per-question ELO.** Fixed band-ELO discards within-band difficulty variance and makes the solo rating math coarse. | MEDIUM |
| **F5** | **No difficulty signal exists pre-scale.** Production has **0 questions with ≥10 plays** (max 8, median 0, of 5,400). Any "recompute from correct-rate" design is dead on arrival today; raw correct-rate is also confounded by difficulty-gated serving (an EASY question is only ever shown to low-ELO players). | BLOCKER for naive recompute |
| **F6** | **Counter integrity.** `Σ times_shown = 2,729` but `Σ(correct+wrong+timed_out) = 7,502`. The counters disagree (likely only solo increments `times_shown`; all modes increment correct/wrong). Empirical work needs one trustworthy exposure counter first. | MEDIUM (pre-req) |
| **F7** | **Generation factual trust is thin.** Inline generation has no verification; the fact-checker is opt-in/batch and is itself an LLM self-check (no web grounding, `source_url` not validated to exist/support the answer). A wrong "correct answer" is the worst failure for a trivia app. | MEDIUM |
| **F8** | **Distractor plausibility unchecked.** `wrong_choices` / `fifty_fifty_hint` aren't validated as plausible-but-wrong; weak distractors silently make HARD questions easy (a difficulty leak the formula can't see). | LOW–MEDIUM |

---

## 3. Design correction from review (important)

The headline upgrade is empirical learning, but the naive version is wrong:

- **Don't update toward observed p-value.** Difficulty-gated serving confounds it. Instead give **each question its own ELO**, seed it from `raw_score` as the **cold-start prior**, and update it against the **answerer's ELO** using the *same* Elo expected-score formula already in `elo.service.ts` — the symmetric counterpart to the player update that's currently missing.
- **Mixed-ability modes (board/duel) are the cleaner bootstrap** than solo (which is difficulty-gated).
- **Given F5/F6, the loop must shrink to the prior at low N** and stays essentially dormant until volume exists. Build the plumbing now; it accrues value later. The *immediate* wins are the factor-calc fixes (F1, F3) the user actually asked about, plus a model-based cold-start proxy (below) since real-play data is absent.

---

## 4. APPROVED — Initial Difficulty Calibration (execution spec)

**Decisions locked (2026-06-01):** (1) age fix via **multiplicative fame-attenuation** (not blunt floors); (2) **redefine `fame_score`** to present-day recall; (3) **no solver pass** (cost) — cold-start stays formula-based.

### Problem restated
Today's date curve has a **flat plateau from age 15→30** (`DATE_SCORE_RECENT_HISTORY_CAP = 0.58`) and a low `WEIGHT_DATE`. Result: HISTORY finals from 2010/2006/1998/1994 all score `raw ≈ 0.32 (MEDIUM)` — 16 years of aging changes difficulty by ~nothing. Meanwhile `fame_score` is timeless, so an iconic-but-old event keeps its full "famous = easy" discount forever.

### Existing design we must stay consistent with
- `YEAR_RANGES_BY_DIFFICULTY` (diversity-dimensions.config.ts) **already** restricts generation: EASY→2000+, MEDIUM→1990+, HARD/EXPERT→full history. Our scorer change pushes the same direction; after re-tuning, **tighten `YEAR_RANGES_EASY` toward ~2010+** so generation and scorer agree (else we generate "EASY" rows the scorer immediately re-bands).
- Modern-era hard floors already exist at 26y (no EASY) / 36y (HISTORY/TOP_5 ≥ HARD). The new graduated curve fills the gap *between/within* those floors; keep the floors as a backstop.

### Mechanism (all in `difficulty-scorer.service.ts` + `difficulty-scoring.config.ts`)

**IC1 — Replace the 15→30 plateau with a monotonic slope.** Every year of age must cost something.
| constant | today | proposed (starting point) |
|---|---|---|
| 5–15y slope | 0.025 (→0.55) | 0.025 (unchanged — minimize churn on the populated recent range) |
| 15–30y | flat `0.58` | **slope 0.55 → 0.76** (`+0.014/yr`) |
| 30y+ base (`DATE_SCORE_OLD_BASE`) | 0.58 | **0.76** |
| 30y+ max add (`DATE_SCORE_OLD_MAX_ADD`) | 0.37 | **0.19** (ceiling stays 0.95) |

**IC2 — Multiplicative fame-attenuation in `normalizeFame`.** Old famous events lose part of the famous-discount; floor preserves iconic exceptions.
```
decay(age) = clamp(1 − DECAY_PER_YEAR·max(0, age − GRACE), MIN_DECAY, 1)
effectiveFame = fame · decay(age)
fameNorm = (10 − effectiveFame) / 9
```
Starting constants: `GRACE = 5`, `DECAY_PER_YEAR = 0.013`, `MIN_DECAY = 0.55` (full discount at ≤5y; floors ~age 40+ so a fame-9 1986 event still lands HARD, not EXPERT).

**IC3 — Fix the null-fame double-count (F3).** When `fame_score` is null, return a neutral `fameNorm = 0.5` instead of reusing `(tier−1)/4` (which duplicated the familiarity term and gave tier 0.65 of the weight). No attenuation on the neutral fallback — the date term carries age.

**IC4 — Redefine what `fame_score` *means*, and centralize it.** It currently conflates "historically important" with "currently recallable." Reframe to: **"How likely is a *typical present-day casual fan (2026)* to recall this?"** so importance no longer cancels age at the source.
- `fame_score` is described **inline in 8 generators** (history, top5, player-id, gossip, higher-or-lower, guess-score, geography) + `buildDifficultyCriteria` (prompt-helpers.ts) + the comment in difficulty-prompts.config.ts. **DRY risk.**
- **Centralize** into a `BaseGenerator.getFameScoreInstruction(subjectNoun?)` helper (mirrors `getFiftyFiftyHintInstruction`), then call it from every generator with a category noun ("match"/"player"/"ranking"/…). Redefinition becomes a one-place change and drift is eliminated.

**IC5 — Per-category date weight (optional, tune in dry-run).** HISTORY already overrides date weight to 0.30. Consider nudging GEOGRAPHY/GUESS_SCORE date weight `0.15 → ~0.18` so age also moves bands there. PLAYER_ID/HIGHER_OR_LOWER are fixed-MEDIUM (age can't re-band them) — see open question O1.

**IC6 — Align generation year-ranges.** After IC1–IC2 are tuned, set `YEAR_RANGES_EASY` to ~2010+ (and re-check MEDIUM) so generation stops proposing EASY rows that immediately re-band.

### Worked gradient (HISTORY final, fame 9, Tier 1, spec 2) — starting constants
| Year | Age | raw today | raw proposed | today → proposed |
|---|---|---|---|---|
| 2024 | 2 | 0.16 | 0.16 | EASY → EASY |
| 2014 | 12 | 0.30 | 0.32 | MEDIUM → MEDIUM |
| 2010 | 16 | 0.32 | 0.36 | MEDIUM → MEDIUM |
| 2006 | 20 | 0.32 | 0.39 | MEDIUM → MEDIUM |
| 1998 | 28 | **0.32** | **0.46** | MEDIUM → **HARD** |
| 1994 | 32 | 0.32 | 0.48 | MEDIUM → **HARD** |
| 1986 iconic (fame 9) | 40 | 0.33 | 0.51 | MEDIUM → **HARD** |
| 1986 obscure (fame 3) | 40 | 0.62 | 0.70 | HARD → **EXPERT** |

_Constants are **starting points**. Final values are tuned against the dry-run distribution (below), not asserted blind._

### Rollout (turnkey — no new tooling)
1. Implement IC1–IC4; update the two scorer specs (see Tests).
2. **Dry-run shadow rescore:** `POST /api/admin/migrate-pool-difficulty?apply=false` → inspect the before/after band distribution per `(category, difficulty)` slot.
3. **Tune** IC1/IC2 constants until: (a) pre-2000 iconic events land HARD, (b) no `(category, difficulty)` slot in `CATEGORY_DIFFICULTY_SLOTS` is starved (esp. EASY HISTORY/GEOGRAPHY/GUESS_SCORE — board draw falls back to live LLM if a slot empties).
4. **Apply:** `?apply=true`. Then IC6 (year-range tighten) for future generation.

### Tests to update (breakage is expected & intentional)
- `difficulty-scorer.service.spec.ts` — `event_year: 1998 / 1958` cases shift bands (that's the point).
- `difficulty-scorer.characterization.spec.ts` — pins behavior "as of 2026-05-20"; its own header says a break is "the signal to confirm the change is intentional." Regenerate expected values deliberately, reviewing each.
- `mayhem.service.ts:128` calls `DifficultyScorer.score` **live** — re-run `mayhem.service.spec.ts`; behavior change is low-risk but real.

### Open questions (non-blocking; pick during execution)
- **O1.** PLAYER_ID/HIGHER_OR_LOWER are `CATEGORY_FIXED_DIFFICULTY = MEDIUM` — a retired-20-years player stays MEDIUM. Do we want age to override fixed difficulty for old players, or is format-as-difficulty intended? (Recommend: leave fixed for v1.)
- **O2.** Target band mix to tune toward — drive by board slot demand rather than a fixed percentage.

---

## 5. Further work — tiered by data-dependency

### TIER A — Do now (data-independent, high value, directly answers the ask)

> **A1 (F3 double-count) and A2 (decouple self-score) are folded into §4 as IC3 and IC4** — execute them there. A3/A4 below are the next phase after calibration ships.

**A3. Per-question ELO column + ELO-aware update plumbing (F4, enables F2).**
Add `question_elo double precision` (seed = `DIFFICULTY_ELO[band]` adjusted by `raw_score` within band) + `elo_games int`. On each answered question, update `question_elo` against the answerer's ELO with a confidence-decaying K (high prior weight at low `elo_games`). Solo reads per-question ELO instead of the band constant. _Files: new migration; `elo.service.ts`; `solo.service.ts`; draw/answer path._

**A4. Counter integrity audit (F6).**
Pin down which modes increment which counter; introduce one authoritative monotonic `exposures` + `correct` pair that every mode writes. Pre-req for any empirical signal. _Investigation + possibly a migration/RPC fix._

### TIER B — Do now, value compounds later

**B1. Cold-start "solver pass" difficulty proxy (addresses F5 at N=0).**
After generation, a separate cheap model attempts the question **cold** (no answer shown). Got it right confidently → easier; failed/uncertain → harder. Blend this model-p into the prior. This is the only empirical-ish difficulty signal available before real play volume. Note: +1 LLM call per question (cost/throughput tradeoff — gate behind a flag, run in the seed pipeline). _Files: `pool-seed.service.ts`, new `difficulty-solver.service.ts`._

**B2. Inline distractor plausibility check (F8).**
Validate `wrong_choices` are plausible-but-wrong (cheap heuristic + optional LLM judge) so weak distractors don't leak difficulty. _Files: `validators/`, generators' map step._

### TIER C — Design now, activate on volume (gated on F5/F6 resolved)

**C1. Bayesian-shrinkage recalibration job.**
Periodic job blends `question_elo` (now warm) back into stored `difficulty`/`allowed_difficulties`; shrink strength ∝ `elo_games`. Re-band questions whose empirical ELO has drifted out of their prior band. Dormant until items warm up.

**C2. Weight re-fit.**
Once a few hundred items are warm, regress observed question-ELO against the factors to *fit* `WEIGHT_*` instead of hand-tuning them — validate or replace the 0.15/0.35/0.30 split empirically.

### TIER D — Generation trust (parallelizable, scoped separately)

**D1. Make verification inline-on-seed (opt-in stays) and validate `source_url`** actually resolves and supports the answer (F7). Consider a search-grounded verifier for HARD/EXPERT where precision matters most. Possibly route HARD/EXPERT generation to a stronger model.

---

## 6. Risks & sequencing
- **Re-banding churn (calibration):** IC1–IC4 shift existing `raw_score`s pool-wide. Mandatory: dry-run `migrate-pool-difficulty?apply=false` and diff the band distribution **before** `apply=true`. Never silently re-band the live pool.
- **Slot starvation:** pushing old content up the ladder can empty EASY slots the board requires — verify `CATEGORY_DIFFICULTY_SLOTS` inventory in the dry-run; relax `GRACE`/year-range if a slot starves.
- **Gen/scorer drift:** if IC6 (year-range tighten) lags IC1–IC2, generation keeps proposing soon-to-be-rebanded EASY rows — wasteful but self-correcting. Do IC6 right after apply.
- **Cost:** B1/D1 add LLM calls per question — deferred (B1 declined for now); flag-gated, seed-time only when revisited.
- **ELO migration:** A3 changes solo rating math; back-test on historical answers if available, ship behind a flag.
- **Don't block on data:** §4 + Tier A/B ship value immediately; Tier C is real but inert until the pool warms (0 questions ≥10 plays today) — a deferred capability, not a today-win.

## 7. Execution order
1. **§4 Initial Calibration (IC1–IC4)** — scorer curve + fame-attenuation + null-fame fix + fame redefinition/centralization. One PR. *(approved)*
2. **Dry-run rescore + tune + apply (IC rollout steps 2–4), then IC6** year-range alignment.
3. **A3 + A4** — per-question ELO column + ELO-aware update + counter-integrity audit (next phase; lays rails for the empirical loop).
4. **B2 / D1** — distractor plausibility, inline verification + `source_url` validation (parallelizable).
5. **Tier C** — design now, activate once items warm.

> First commit will be IC4 (centralize + redefine `fame_score`) + IC1–IC3 (scorer changes) with updated specs — data-independent, directly answers "how we calculate difficulty based on difficulty factors."

---
**Calibration spec is execution-ready. Awaiting your go to start coding (or to begin on your return).**
