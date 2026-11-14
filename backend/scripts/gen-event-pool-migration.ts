#!/usr/bin/env npx ts-node
/* eslint-disable no-undef, no-console */
/**
 * Generate a question_pool seed/enrich MIGRATION for a temporary event mode.
 *
 *   npm run event-quiz:gen-migration ucl2026            # fresh INSERT (new event)
 *   npm run event-quiz:gen-migration ucl2026 -- --retrofit  # id-safe UPDATE (already-seeded event)
 *
 * Reads the event's metadata from src/event-quiz/event-quiz.registry.ts and its
 * questions from seed-data/event-quiz/<key>.json. The seed JSON carries the full
 * hand-assigned taxonomy (popularity_score, subject_*, concept_id, answer_type,
 * tags, nationality, source_url, fifty_fifty_hint) — the classifier path is
 * Vertex, which we don't use, so these are authored by hand. raw_score,
 * allowed_difficulties and difficulty_factors are NOT authored: this script runs
 * the REAL DifficultyScorer (boot-free, via stub deps) so the event set is scored
 * exactly like the generator pipeline.
 *
 * `embedding` is NOT written: it needs the embedding API and a migration is
 * plain SQL, so the rows land NULL. A NULL embedding is invisible to the
 * generator's near-duplicate check, so AFTER APPLYING the migration run
 *   npm run pool:backfill-embeddings -- --apply --category <category>
 * (this script prints the exact command). Until then the general generator can
 * re-create these questions; PoolSeedService embeds missing rows before it
 * deduplicates, but only as a safety net.
 *
 * Two emit modes:
 *   INSERT (default)  — DELETE-by-marker + INSERT. For a brand-new event the
 *     DELETE is a no-op, so this is the clean first seed. Idempotent on re-apply.
 *   --retrofit (UPDATE) — id-safe enrichment of rows already in the pool, matched
 *     by question_text within the marker. Use when the minimal INSERT migration
 *     has already shipped (e.g. ucl2026): DELETE+INSERT would mint new UUIDs and
 *     orphan any rows already drawn into the general rotation.
 */
import * as fs from 'fs';
import * as path from 'path';
import { EVENT_QUIZZES, EventQuizDbConfig } from '../src/event-quiz/event-quiz.registry';
import { DifficultyScorer } from '../src/questions/difficulty-scorer.service';
import type { DifficultyFactors, QuestionCategory } from '../src/common/interfaces/question.interface';

interface SeedQuestion {
  id: string;
  question_text: string;
  options: string[];
  correct_answer: string;
  explanation?: string;
  difficulty?: string;
  // Enriched taxonomy (hand-assigned).
  popularity_score?: number | null;
  subject_type?: string | null;
  subject_id?: string | null;
  subject_name?: string | null;
  concept_id?: string | null;
  answer_type?: string | null;
  nationality?: string | null;
  time_sensitive?: boolean;
  tags?: string[];
  source_url?: string | null;
  fifty_fifty_hint?: string | null;
}

// ── Real scorer, boot-free ───────────────────────────────────────────────────
// Production thresholds (config/difficulty-scoring.config.ts defaults) and the
// answer_type_modifiers table snapshot. Stubbing the two injected deps lets us
// reuse the REAL DifficultyScorer math without a Nest/Redis bootstrap.
const thresholdStub = {
  getThresholds: () => ({ rawThresholdEasy: 0.26, rawThresholdMedium: 0.44, boundaryTolerance: 0.08 }),
} as any;

// answer_type_modifiers (global + HISTORY) as in prod. Keys: "answer_type" (global)
// or "CATEGORY:answer_type". Defaults to 0 when absent — matching getModifier.
const ANSWER_TYPE_MODIFIERS = new Map<string, number>([
  ['country', 0.02], ['name', 0.01], ['number', 0.07], ['score', 0.06], ['team', 0.017], ['year', 0.05],
  ['HISTORY:club name', 0.015], ['HISTORY:country name', 0.02], ['HISTORY:manager name', 0.04],
  ['HISTORY:national team', 0.017], ['HISTORY:player name', 0.01], ['HISTORY:stadium name', 0.065],
  ['HISTORY:team name', 0.015],
]);
const answerTypeStub = {
  getModifier: (answerType: string, category?: string): number => {
    const key = String(answerType ?? '').trim().toLowerCase();
    if (!key) return 0;
    if (category) {
      const catMod = ANSWER_TYPE_MODIFIERS.get(`${category}:${key}`);
      if (catMod !== undefined) return catMod;
    }
    return ANSWER_TYPE_MODIFIERS.get(key) ?? 0;
  },
} as any;
const scorer = new DifficultyScorer(answerTypeStub, thresholdStub);

// Difficulty-calibrated scoring factors. fame_score here is a difficulty signal,
// NOT subject fame (popularity_score carries true subject fame). The event set is
// recent (event_year≈now → low date score) and the competition is tier 1, so to
// reproduce the curated EASY/MEDIUM/HARD bands the fame factor must be decoupled
// and lowered for harder questions. Validated below: the scorer's verdict must
// match the curated difficulty for every row.
const FACTOR_BY_DIFFICULTY: Record<string, { fame: number; spec: number; comb: number }> = {
  EASY: { fame: 9, spec: 2, comb: 1 },
  MEDIUM: { fame: 5, spec: 5, comb: 3 },
  HARD: { fame: 3, spec: 8, comb: 5 },
};

// answer_type column form (classifier vocab) → difficulty_factors form (modifier table vocab).
const MODIFIER_FORM: Record<string, string> = {
  team_name: 'team name', player_name: 'player name', year: 'year', number: 'number',
  score: 'score', country: 'country name', string: 'string',
};

const sqlStr = (s: string): string => `'${s.replace(/'/g, "''")}'`;
const sqlNullableStr = (s: string | null | undefined): string => (s == null ? 'NULL' : sqlStr(s));
const sqlTextArray = (arr: string[]): string =>
  arr.length === 0 ? 'NULL' : `ARRAY[${arr.map(sqlStr).join(', ')}]::text[]`;

/** Next migration timestamp: max existing YYYYMMDD + 1 day at 000000. */
function nextTimestamp(migDir: string): string {
  const max =
    fs
      .readdirSync(migDir)
      .map((f) => f.slice(0, 14))
      .filter((s) => /^\d{14}$/.test(s))
      .sort()
      .pop() ?? '20260101000000';
  const y = +max.slice(0, 4);
  const m = +max.slice(4, 6);
  const d = +max.slice(6, 8);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + 1);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}${mm}${dd}000000`;
}

interface BuiltRow {
  difficulty: string;
  allowedDifficulties: string[];
  rawScore: number;
  questionJson: Record<string, unknown>;
  q: SeedQuestion;
}

/** Validate + score one question into the full column/jsonb shape. Throws on bad data. */
function buildRow(q: SeedQuestion, cfg: EventQuizDbConfig, warnings: string[]): BuiltRow {
  if (!Array.isArray(q.options) || q.options.length !== 4) throw new Error(`${q.id}: needs exactly 4 options`);
  if (new Set(q.options).size !== 4) throw new Error(`${q.id}: options not distinct`);
  if (!q.options.includes(q.correct_answer)) throw new Error(`${q.id}: correct_answer not in options`);
  const wrong = q.options.filter((o) => o !== q.correct_answer);
  if (wrong.length !== 3) throw new Error(`${q.id}: expected 3 wrong_choices`);
  const difficulty = (q.difficulty ?? 'MEDIUM').toUpperCase();
  if (!['EASY', 'MEDIUM', 'HARD'].includes(difficulty)) throw new Error(`${q.id}: invalid difficulty ${difficulty}`);

  const fb = FACTOR_BY_DIFFICULTY[difficulty];
  const factors: DifficultyFactors = {
    event_year: cfg.eventYear,
    competition: cfg.competitionName,
    fame_score: fb.fame,
    category: cfg.category as QuestionCategory,
    answer_type: MODIFIER_FORM[q.answer_type ?? 'string'] ?? 'string',
    specificity_score: fb.spec,
    combinational_thinking_score: fb.comb,
  };
  const scored = scorer.score(factors);
  if (scored.difficulty !== difficulty) {
    warnings.push(
      `${q.id}: scorer says ${scored.difficulty} (raw ${scored.raw.toFixed(3)}) but curated ${difficulty} — tune FACTOR_BY_DIFFICULTY`,
    );
  }
  // allowed_difficulties around the CURATED difficulty: trust the scorer's set
  // when it agrees, else fall back to [curated] so a mismatch can't widen wrongly.
  const allowedDifficulties =
    scored.difficulty === difficulty && scored.allowedDifficulties.length > 0
      ? scored.allowedDifficulties
      : [difficulty];

  // jsonb mirrors the generator: difficulty_factors KEPT (re-scorable), fifty_fifty_hint
  // present. id/category/difficulty/points/source_url/image_url are stripped by the
  // enforce_question_jsonb_shape trigger, so we don't emit them.
  const questionJson = {
    question_text: q.question_text,
    correct_answer: q.correct_answer,
    wrong_choices: wrong,
    explanation: q.explanation ?? '',
    fifty_fifty_hint: q.fifty_fifty_hint ?? null,
    fifty_fifty_applicable: true,
    difficulty_factors: factors,
  };

  return { difficulty, allowedDifficulties, rawScore: scored.raw, questionJson, q };
}

/** Full INSERT migration (fresh/future events). */
function emitInsert(rows: BuiltRow[], cfg: EventQuizDbConfig, key: string): string {
  const values = rows.map(({ difficulty, allowedDifficulties, rawScore, questionJson, q }) => {
    return (
      `  (${sqlStr(cfg.category)}, ${sqlStr(difficulty)}, false, ${sqlTextArray(allowedDifficulties)}, ` +
      `${sqlStr(cfg.generationVersion)}, ${sqlStr(JSON.stringify(questionJson))}::jsonb, ${rawScore}, ` +
      `${sqlStr(cfg.competitionType)}, ${sqlStr(cfg.competitionId)}, ${cfg.eventYear}, 'trivia', ` +
      `${q.time_sensitive ? 'true' : 'false'}, ${sqlNullableStr(q.source_url)}, ` +
      `${sqlNullableStr(q.subject_type)}, ${sqlNullableStr(q.subject_id)}, ${sqlNullableStr(q.subject_name)}, ` +
      `${sqlNullableStr(q.concept_id)}, ${sqlNullableStr(q.answer_type)}, ${q.popularity_score ?? 'NULL'}, ` +
      `${sqlNullableStr(q.nationality)}, ${sqlTextArray(q.tags ?? [])})`
    );
  });
  return (
    `-- Seed "${cfg.label}" questions into question_pool (${cfg.category}).\n` +
    `-- Curated, web-verified MCQ set with full hand-assigned taxonomy + real-scorer\n` +
    `-- raw_score. No LLM/Vertex for the content.\n` +
    `-- embedding is NOT set here (SQL cannot call the embedding API). After applying,\n` +
    `-- run from backend/:\n` +
    `--   npm run pool:backfill-embeddings -- --apply --category ${cfg.category}\n` +
    `-- Until then these rows are invisible to the generator's near-duplicate check.\n` +
    `-- They join the general ${cfg.category} rotation AND are served read-only to the\n` +
    `-- dedicated event mode via /api/event-quiz/${key}.\n` +
    `-- Idempotent: DELETE-by-marker first. league_tier/competition_type are filled by\n` +
    `-- the sync_question_pool_competition_meta trigger from competition_id.\n` +
    `-- Generated by scripts/gen-event-pool-migration.ts from seed-data/event-quiz/${key}.json.\n\n` +
    `DELETE FROM question_pool WHERE generation_version = ${sqlStr(cfg.generationVersion)};\n\n` +
    `INSERT INTO question_pool\n` +
    `  (category, difficulty, used, allowed_difficulties, generation_version, question, raw_score,\n` +
    `   competition_type, competition_id, event_year, question_style, time_sensitive, source_url,\n` +
    `   subject_type, subject_id, subject_name, concept_id, answer_type, popularity_score, nationality, tags)\n` +
    `VALUES\n${values.join(',\n')};\n`
  );
}

/** Id-safe UPDATE migration (already-seeded events): enrich in place, match by question_text. */
function emitUpdate(rows: BuiltRow[], cfg: EventQuizDbConfig, key: string): string {
  const statements = rows.map(({ difficulty, allowedDifficulties, rawScore, questionJson, q }) => {
    // Merge only the keys the minimal seed lacked (fifty_fifty_hint, difficulty_factors)
    // rather than re-embedding the whole jsonb — smaller, and leaves the existing
    // question_text/correct_answer/wrong_choices/explanation untouched. Idempotent.
    const jsonbPatch = {
      fifty_fifty_hint: questionJson.fifty_fifty_hint,
      difficulty_factors: questionJson.difficulty_factors,
    };
    return (
      `UPDATE question_pool SET\n` +
      `  question = question || ${sqlStr(JSON.stringify(jsonbPatch))}::jsonb,\n` +
      `  difficulty = ${sqlStr(difficulty)},\n` +
      `  allowed_difficulties = ${sqlTextArray(allowedDifficulties)},\n` +
      `  raw_score = ${rawScore},\n` +
      `  source_url = ${sqlNullableStr(q.source_url)},\n` +
      `  subject_type = ${sqlNullableStr(q.subject_type)},\n` +
      `  subject_id = ${sqlNullableStr(q.subject_id)},\n` +
      `  subject_name = ${sqlNullableStr(q.subject_name)},\n` +
      `  concept_id = ${sqlNullableStr(q.concept_id)},\n` +
      `  answer_type = ${sqlNullableStr(q.answer_type)},\n` +
      `  popularity_score = ${q.popularity_score ?? 'NULL'},\n` +
      `  nationality = ${sqlNullableStr(q.nationality)},\n` +
      `  time_sensitive = ${q.time_sensitive ? 'true' : 'false'},\n` +
      `  tags = ${sqlTextArray(q.tags ?? [])}\n` +
      `WHERE generation_version = ${sqlStr(cfg.generationVersion)}\n` +
      `  AND question->>'question_text' = ${sqlStr(q.question_text)};`
    );
  });
  return (
    `-- Enrich already-seeded "${cfg.label}" rows in question_pool with full taxonomy\n` +
    `-- + real-scorer raw_score (matching the generator pipeline). No LLM/Vertex.\n` +
    `-- Id-safe: UPDATE in place matched by question_text within the marker, so rows\n` +
    `-- already drawn into the general rotation keep their identity (no FK orphaning).\n` +
    `-- Re-runnable. league_tier/competition_type already populated. embedding is not\n` +
    `-- touched: if these rows were never embedded, run from backend/:\n` +
    `--   npm run pool:backfill-embeddings -- --apply --category ${cfg.category}\n` +
    `-- Generated by scripts/gen-event-pool-migration.ts --retrofit from seed-data/event-quiz/${key}.json.\n\n` +
    statements.join('\n\n') +
    '\n'
  );
}

function main(): void {
  const args = process.argv.slice(2);
  const retrofit = args.includes('--retrofit');
  const key = args.find((a) => !a.startsWith('--'));
  const cfg = key ? EVENT_QUIZZES[key] : undefined;
  if (!key || !cfg) {
    console.error(
      `Unknown event "${key ?? ''}". Available: ${Object.keys(EVENT_QUIZZES).join(', ') || '(none)'}\n` +
        `Usage: npm run event-quiz:gen-migration <key> [-- --retrofit]`,
    );
    process.exit(1);
  }

  const dataPath = path.join(__dirname, '..', 'seed-data', 'event-quiz', `${key}.json`);
  const questions: SeedQuestion[] = JSON.parse(fs.readFileSync(dataPath, 'utf8'));

  const warnings: string[] = [];
  const rows = questions.map((q) => buildRow(q, cfg, warnings));
  if (warnings.length) {
    console.error(`[event-quiz] difficulty/score mismatches (${warnings.length}):\n  ` + warnings.join('\n  '));
    console.error('Aborting: fix FACTOR_BY_DIFFICULTY so the scorer agrees with the curated difficulty.');
    process.exit(1);
  }

  const migDir = path.join(__dirname, '..', '..', 'supabase', 'migrations');
  const verb = retrofit ? 'enrich' : 'seed';
  const outName = `${nextTimestamp(migDir)}_${verb}_${key}_pool.sql`;
  const sql = retrofit ? emitUpdate(rows, cfg, key) : emitInsert(rows, cfg, key);
  fs.writeFileSync(path.join(migDir, outName), sql, 'utf8');

  const byDiff = rows.reduce<Record<string, number>>((a, r) => ((a[r.difficulty] = (a[r.difficulty] || 0) + 1), a), {});
  console.log(`[event-quiz] Wrote ${rows.length} ${retrofit ? 'UPDATEs' : 'inserts'} → supabase/migrations/${outName}`);
  console.log(`  difficulty: ${JSON.stringify(byDiff)} | raw_score range: ` +
    `${Math.min(...rows.map((r) => r.rawScore)).toFixed(3)}–${Math.max(...rows.map((r) => r.rawScore)).toFixed(3)}`);
  console.log(
    `\nNEXT, after applying the migration: npm run pool:backfill-embeddings -- --apply --category ${cfg.category}\n` +
      `  (the migration does not set embedding — un-embedded rows are invisible to the generator's near-duplicate check)`,
  );
}

main();
