#!/usr/bin/env npx ts-node
/**
 * Validate hand-authored pool-refresh drafts (docs/question-generation-playbook.md Step 4).
 *
 * Runs the REAL DifficultyScorer boot-free (stubbed AnswerTypeModifierService +
 * ThresholdConfigService, per the playbook) over each draft question's
 * difficulty_factors and reports rows whose resolved band differs from the
 * intended `difficulty`. Also runs per-category structural checks (meta shape,
 * wrong_choices arity, GUESS_SCORE answer/meta consistency, HIGHER_OR_LOWER
 * higher/lower consistency, TOP_5 arity + join, PLAYER_ID career shape).
 *
 * Usage:
 *   npx ts-node scripts/validate-pool-refresh.ts seed-data/pool-refresh-2026-08/*.json
 *   npx ts-node scripts/validate-pool-refresh.ts --tune <files...>
 *
 * --tune: for dynamic-category rows whose resolved band misses the intended
 * difficulty (or that the scorer rejects), grid-search the smallest change to
 * the three judgement factors (fame/specificity/combinational — never the
 * factual event_year/competition) that lands the intended band, and rewrite
 * the file in place. Rows that still can't land are left as errors.
 *
 * Exit 1 if any error-level finding (band mismatch counts as error for dynamic
 * categories; fixed-difficulty categories only need the fixed value stored).
 */
import * as fs from 'fs';
import { DifficultyScorer } from '../src/questions/difficulty-scorer.service';
import type { DifficultyFactors } from '../src/questions/question.types';

// Snapshot of answer_type_modifiers seed rows (20260325000000 migration).
// Unknown types resolve to 0 — same fallback as AnswerTypeModifierService.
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

const FIXED: Record<string, string> = {
  PLAYER_ID: 'MEDIUM',
  HIGHER_OR_LOWER: 'MEDIUM',
  TOP_5: 'HARD',
};

interface DraftQuestion {
  id: string;
  category: string;
  difficulty: string;
  question_text: string;
  correct_answer: string;
  wrong_choices?: string[];
  fifty_fifty_hint: string | null;
  fifty_fifty_applicable: boolean;
  explanation: string;
  source_url: string;
  event_year: number;
  competition: string;
  meta?: Record<string, unknown>;
  difficulty_factors: DifficultyFactors;
  answer_type_column: string;
  popularity_score: number;
  nationality: string | null;
  concept_id: string;
  time_sensitive: boolean;
  verification_note: string;
}

type Finding = { level: 'ERROR' | 'WARN'; id: string; msg: string };

function structuralFindings(q: DraftQuestion): Finding[] {
  const out: Finding[] = [];
  const err = (msg: string) => out.push({ level: 'ERROR', id: q.id, msg });
  const warn = (msg: string) => out.push({ level: 'WARN', id: q.id, msg });

  for (const field of [
    'id',
    'category',
    'difficulty',
    'question_text',
    'correct_answer',
    'explanation',
    'source_url',
    'event_year',
    'competition',
    'difficulty_factors',
    'verification_note',
  ] as const) {
    if (q[field] === undefined || q[field] === null || q[field] === '')
      err(`missing ${field}`);
  }
  if (q.event_year && (q.event_year < 2021 || q.event_year > 2026))
    warn(`event_year ${q.event_year} outside the 2021-2026 refresh window`);
  if (q.time_sensitive) warn('time_sensitive=true — refresh batch should be settled facts');
  if (!/^https?:\/\//.test(q.source_url ?? '')) err('source_url is not a URL');

  const wc = q.wrong_choices;
  switch (q.category) {
    case 'HISTORY':
    case 'GEOGRAPHY':
      if (!Array.isArray(wc) || wc.length !== 3)
        err('trivia MCQ needs exactly 3 wrong_choices');
      else if (wc.some((c) => c.trim().toLowerCase() === q.correct_answer.trim().toLowerCase()))
        err('a wrong_choice equals the correct answer');
      if (!q.fifty_fifty_hint) warn('missing fifty_fifty_hint');
      break;
    case 'PLAYER_ID': {
      const career = q.meta?.career as Array<Record<string, unknown>> | undefined;
      if (!Array.isArray(career) || career.length < 3)
        err('meta.career must have >= 3 entries (complete senior career)');
      else
        career.forEach((c, i) => {
          if (!c.club || !c.from || !c.to) err(`career[${i}] missing club/from/to`);
        });
      if (!q.meta?.position) err('meta.position missing');
      if (!q.meta?.nationality) err('meta.nationality missing');
      if (!Array.isArray(wc) || wc.length !== 3) warn('player-id usually ships 3 wrong_choices');
      break;
    }
    case 'GUESS_SCORE': {
      const m = q.meta as
        | { home_score?: number; away_score?: number; home_team?: string; away_team?: string; date?: string }
        | undefined;
      if (!m || m.home_score === undefined || m.away_score === undefined || !m.home_team || !m.away_team || !m.date)
        err('meta must carry date/home_team/away_team/home_score/away_score');
      else if (q.correct_answer !== `${m.home_score}-${m.away_score}`)
        err(`correct_answer "${q.correct_answer}" != meta scores "${m.home_score}-${m.away_score}"`);
      if (wc) err('GUESS_SCORE must not have wrong_choices');
      if (!q.fifty_fifty_hint) warn('missing wrong-score fifty_fifty_hint');
      else if (q.fifty_fifty_hint === q.correct_answer) err('fifty_fifty_hint equals the correct score');
      break;
    }
    case 'HIGHER_OR_LOWER': {
      const m = q.meta as
        | { real_value?: number; shown_value?: number; player?: string; season?: string }
        | undefined;
      if (!m || m.real_value === undefined || m.shown_value === undefined || !m.player || !m.season)
        err('meta must carry player/season/real_value/shown_value');
      else {
        if (m.real_value === m.shown_value) err('shown_value equals real_value');
        const expected = m.real_value > m.shown_value ? 'higher' : 'lower';
        if (q.correct_answer !== expected)
          err(`correct_answer "${q.correct_answer}" but real ${m.real_value} vs shown ${m.shown_value} => "${expected}"`);
        const drift = Math.abs(m.real_value - m.shown_value) / Math.max(1, Math.abs(m.real_value));
        if (drift < 0.1) warn(`shown_value only ${(drift * 100).toFixed(0)}% off — too guessable a gap`);
      }
      if (wc) err('HIGHER_OR_LOWER must not have wrong_choices');
      break;
    }
    case 'TOP_5': {
      const top5 = q.meta?.top5 as Array<{ name?: string; stat?: string }> | undefined;
      if (!Array.isArray(top5) || top5.length !== 5) err('meta.top5 must have exactly 5 entries');
      else {
        top5.forEach((e, i) => {
          if (!e.name || !e.stat) err(`top5[${i}] missing name/stat`);
        });
        const joined = top5.map((e) => e.name).join(', ');
        if (q.correct_answer !== joined)
          err(`correct_answer must be the comma-joined names in order ("${joined}")`);
      }
      if (wc) err('TOP_5 must not have wrong_choices');
      break;
    }
    default:
      err(`unexpected category ${q.category}`);
  }
  return out;
}

/**
 * Smallest-change grid search over the three judgement factors that lands the
 * intended band. Facts (event_year, competition, answer_type) are never touched.
 * Returns the tuned factors or null if no combination lands.
 */
function tuneFactors(
  scorer: DifficultyScorer,
  q: DraftQuestion,
): DifficultyFactors | null {
  const f = q.difficulty_factors;
  const fameMin = q.category === 'GUESS_SCORE' ? 4 : 1;
  let best: { factors: DifficultyFactors; cost: number } | null = null;
  for (let fame = fameMin; fame <= 10; fame++) {
    for (let spec = 1; spec <= 5; spec++) {
      for (let comb = 1; comb <= 8; comb++) {
        const candidate: DifficultyFactors = {
          ...f,
          fame_score: fame,
          specificity_score: spec,
          combinational_thinking_score: comb,
        };
        const r = scorer.score(candidate);
        if ((r as { rejected?: boolean }).rejected) continue;
        if (r.difficulty !== q.difficulty) continue;
        const cost =
          3 * Math.abs(fame - (f.fame_score ?? 5)) +
          Math.abs(spec - (f.specificity_score ?? 3)) +
          Math.abs(comb - (f.combinational_thinking_score ?? 3));
        if (!best || cost < best.cost) best = { factors: candidate, cost };
      }
    }
  }
  return best?.factors ?? null;
}

function main(): void {
  const args = process.argv.slice(2);
  const tune = args.includes('--tune');
  const files = args.filter((a) => a !== '--tune');
  if (files.length === 0) {
    console.error('usage: validate-pool-refresh.ts [--tune] <draft.json> [...]');
    process.exit(2);
  }
  const scorer = new DifficultyScorer(answerTypeStub, thresholdStub);
  let errors = 0;
  let warns = 0;

  for (const file of files) {
    const questions = JSON.parse(fs.readFileSync(file, 'utf-8')) as DraftQuestion[];
    console.log(`\n=== ${file} (${questions.length} questions) ===`);
    const bandCounts: Record<string, number> = {};
    let dirty = false;

    for (const q of questions) {
      const findings = structuralFindings(q);

      if (tune && q.difficulty_factors && !FIXED[q.category]) {
        const r = scorer.score(q.difficulty_factors);
        const missed =
          (r as { rejected?: boolean }).rejected || r.difficulty !== q.difficulty;
        if (missed) {
          const tuned = tuneFactors(scorer, q);
          if (tuned) {
            const o = q.difficulty_factors;
            console.log(
              `  [TUNED] ${q.id}: fame ${o.fame_score}->${tuned.fame_score}, spec ${o.specificity_score}->${tuned.specificity_score}, comb ${o.combinational_thinking_score}->${tuned.combinational_thinking_score}`,
            );
            q.difficulty_factors = tuned;
            dirty = true;
          }
        }
      }

      if (q.difficulty_factors) {
        const result = scorer.score(q.difficulty_factors);
        bandCounts[q.difficulty] = (bandCounts[q.difficulty] ?? 0) + 1;
        const fixed = FIXED[q.category];
        if ((result as { rejected?: boolean }).rejected) {
          findings.push({
            level: 'ERROR',
            id: q.id,
            msg: `scorer REJECTED: ${(result as { rejectReason?: string }).rejectReason}`,
          });
        } else if (fixed) {
          if (q.difficulty !== fixed)
            findings.push({ level: 'ERROR', id: q.id, msg: `fixed-difficulty category must store ${fixed}` });
        } else if (result.difficulty !== q.difficulty) {
          findings.push({
            level: 'ERROR',
            id: q.id,
            msg: `band mismatch: intended ${q.difficulty}, scorer says ${result.difficulty} (raw ${result.raw.toFixed(3)}, allowed ${result.allowedDifficulties.join('/')})`,
          });
        } else if (result.difficulty === 'EXPERT') {
          findings.push({ level: 'ERROR', id: q.id, msg: 'resolves to EXPERT — undrawable, re-tune factors' });
        }
      }

      for (const f of findings) {
        if (f.level === 'ERROR') errors += 1;
        else warns += 1;
        console.log(`  [${f.level}] ${f.id}: ${f.msg}`);
      }
    }
    if (dirty) {
      fs.writeFileSync(file, JSON.stringify(questions, null, 2) + '\n', 'utf-8');
      console.log('  (file rewritten with tuned factors)');
    }
    console.log(`  bands: ${JSON.stringify(bandCounts)}`);
  }

  console.log(`\n${errors} error(s), ${warns} warning(s)`);
  process.exit(errors > 0 ? 1 : 0);
}

main();
