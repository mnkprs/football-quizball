#!/usr/bin/env npx ts-node
/**
 * Build full question_pool row objects from the pool-refresh-2026-08 drafts
 * (docs/question-generation-playbook.md Steps 3-5, offline — no DB access).
 *
 * - Runs the REAL DifficultyScorer boot-free for raw_score + allowed_difficulties
 *   (same stubs as validate-pool-refresh.ts) and asserts the stored difficulty.
 * - Canonical taxonomy pass against classifiers/canonical-entities.cleaned.json:
 *   subject_type/subject_id/subject_name, competition_id, tags — accent-normalized
 *   lookup, nulls when no canonical match (never invents slugs).
 * - Emits seed-data/<batch>/rows.built.json for seed-pool-refresh.ts.
 *
 * Usage: npx ts-node scripts/build-pool-refresh-rows.ts [--dir <seed-data-subdir>] [--version <generation_version>]
 *   defaults: --dir pool-refresh-2026-08 --version pool-refresh-2026-08-v1
 */
import * as fs from 'fs';
import * as path from 'path';
import { DifficultyScorer } from '../src/questions/difficulty-scorer.service';

function argValue(flag: string, fallback: string): string {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const BATCH_DIR = argValue('--dir', 'pool-refresh-2026-08');
const DRAFT_DIR = path.join(__dirname, '..', 'seed-data', BATCH_DIR);
const ENTITIES_PATH = path.join(
  __dirname,
  '..',
  'src',
  'questions',
  'classifiers',
  'canonical-entities.cleaned.json',
);
export const GENERATION_VERSION = argValue('--version', 'pool-refresh-2026-08-v1');

const MODIFIER_SNAPSHOT: Record<string, number> = {
  country: -0.05,
  team: -0.03,
  name: 0,
  year: 0.05,
  number: 0.07,
  score: 0.09,
};
const answerTypeStub = {
  getModifier: (answerType: string) =>
    MODIFIER_SNAPSHOT[String(answerType ?? '').trim().toLowerCase()] ?? 0,
} as never;
const thresholdStub = {
  getThresholds: () => ({
    rawThresholdEasy: 0.26,
    rawThresholdMedium: 0.44,
    boundaryTolerance: 0.08,
  }),
} as never;

const QUESTION_STYLE: Record<string, string> = {
  HISTORY: 'trivia',
  GEOGRAPHY: 'trivia',
  PLAYER_ID: 'player-id',
  GUESS_SCORE: 'guess-score',
  HIGHER_OR_LOWER: 'higher-or-lower',
  TOP_5: 'top5',
};

interface Entity {
  type: string;
  slug: string;
  display_name: string;
  aliases?: string[];
}

function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

function buildIndex(entities: Entity[]): Map<string, Entity> {
  const idx = new Map<string, Entity>();
  for (const e of entities) {
    for (const name of [e.display_name, ...(e.aliases ?? [])]) {
      const key = norm(name);
      if (!idx.has(key)) idx.set(key, e); // first entry wins, matches classifier bias
    }
  }
  return idx;
}

function lookup(idx: Map<string, Entity>, name: string | null | undefined, types?: string[]): Entity | null {
  if (!name) return null;
  const e = idx.get(norm(name));
  if (!e) return null;
  if (types && !types.includes(e.type)) return null;
  return e;
}

/** Word-boundary mention scan for tags (names >= 4 chars to avoid noise). */
function scanMentions(idx: Map<string, Entity>, entities: Entity[], text: string): Entity[] {
  const hay = ` ${norm(text).replace(/[^a-z0-9]+/g, ' ')} `;
  const found: Entity[] = [];
  for (const e of entities) {
    for (const name of [e.display_name, ...(e.aliases ?? [])]) {
      const needle = norm(name).replace(/[^a-z0-9]+/g, ' ').trim();
      if (needle.length < 4) continue;
      if (hay.includes(` ${needle} `)) {
        found.push(e);
        break;
      }
    }
  }
  return found;
}

function main(): void {
  const scorer = new DifficultyScorer(answerTypeStub, thresholdStub);
  const raw = JSON.parse(fs.readFileSync(ENTITIES_PATH, 'utf-8'));
  const entities: Entity[] = raw.entities;
  const idx = buildIndex(entities);

  const files = [
    'history.json',
    'geography.json',
    'guess-score.json',
    'player-id.json',
    'higher-or-lower.json',
    'top5.json',
  ];
  const rows: Record<string, unknown>[] = [];
  let subjectNulls = 0;
  let competitionNulls = 0;

  for (const file of files) {
    const filePath = path.join(DRAFT_DIR, file);
    if (!fs.existsSync(filePath)) {
      console.log(`skipping ${file} (not present in ${BATCH_DIR})`);
      continue;
    }
    const drafts = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    for (const q of drafts) {
      const result = scorer.score(q.difficulty_factors);
      if ((result as { rejected?: boolean }).rejected) {
        throw new Error(`${q.id}: scorer rejected — re-run validate-pool-refresh.ts`);
      }
      const fixed = { PLAYER_ID: 'MEDIUM', HIGHER_OR_LOWER: 'MEDIUM', TOP_5: 'HARD' }[
        q.category as string
      ];
      const expected = fixed ?? result.difficulty;
      if (expected !== q.difficulty) {
        throw new Error(`${q.id}: difficulty ${q.difficulty} != scorer ${expected} — re-validate first`);
      }

      // --- subject heuristics per category (playbook Step 3) ---
      let subject: Entity | null = null;
      if (q.category === 'PLAYER_ID') subject = lookup(idx, q.correct_answer, ['player']);
      else if (q.category === 'HIGHER_OR_LOWER') subject = lookup(idx, q.meta?.player, ['player']);
      else if (q.category === 'GUESS_SCORE')
        subject = lookup(idx, q.meta?.home_team, ['team', 'country']) ?? lookup(idx, q.competition);
      else if (q.category === 'TOP_5') subject = lookup(idx, q.competition, ['league', 'trophy']);
      else subject = lookup(idx, q.correct_answer) ?? lookup(idx, q.competition);
      if (!subject) subjectNulls += 1;

      const competition = lookup(idx, q.competition, ['league', 'trophy']);
      if (!competition) competitionNulls += 1;

      // --- tags: subject + competition + nationality + mentions, canonical only ---
      const tagSet = new Set<string>();
      if (subject) tagSet.add(subject.slug);
      if (competition) tagSet.add(competition.slug);
      if (q.nationality) {
        const country = entities.find((e) => e.type === 'country' && e.slug === q.nationality);
        if (country) tagSet.add(country.slug);
      }
      const mentionText = `${q.question_text} ${q.correct_answer} ${q.explanation ?? ''}`;
      for (const e of scanMentions(idx, entities, mentionText)) tagSet.add(e.slug);
      const tags = tagSet.size > 0 ? Array.from(tagSet).sort() : null;

      const question: Record<string, unknown> = {
        question_text: q.question_text,
        correct_answer: q.correct_answer,
        fifty_fifty_hint: q.fifty_fifty_hint,
        fifty_fifty_applicable: q.fifty_fifty_applicable,
        explanation: q.explanation,
        difficulty_factors: q.difficulty_factors,
      };
      if (q.wrong_choices) question.wrong_choices = q.wrong_choices;
      if (q.meta) question.meta = q.meta;

      rows.push({
        draft_id: q.id, // report-only; stripped before insert
        category: q.category,
        difficulty: q.difficulty,
        used: false,
        allowed_difficulties: result.allowedDifficulties,
        generation_version: GENERATION_VERSION,
        question,
        raw_score: result.raw,
        competition_id: competition?.slug ?? null,
        event_year: q.event_year,
        subject_type: subject?.type ?? null,
        subject_id: subject?.slug ?? null,
        subject_name: subject?.display_name ?? null,
        question_style: QUESTION_STYLE[q.category],
        answer_type: q.answer_type_column,
        concept_id: q.concept_id,
        popularity_score: q.popularity_score,
        nationality: q.nationality ?? null,
        time_sensitive: false,
        tags,
        source_url: q.source_url,
      });
    }
  }

  const outPath = path.join(DRAFT_DIR, 'rows.built.json');
  fs.writeFileSync(outPath, JSON.stringify(rows, null, 2) + '\n', 'utf-8');
  console.log(`${rows.length} rows built -> ${outPath}`);
  console.log(`subject null: ${subjectNulls}, competition_id null: ${competitionNulls}`);
  const noSubject = rows.filter((r) => !r.subject_id).map((r) => r.draft_id);
  if (noSubject.length) console.log(`rows without subject: ${noSubject.join(', ')}`);
  const noComp = rows.filter((r) => !r.competition_id).map((r) => r.draft_id);
  if (noComp.length) console.log(`rows without competition_id: ${noComp.join(', ')}`);
}

main();
