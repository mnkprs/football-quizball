#!/usr/bin/env npx ts-node
/* eslint-disable no-undef, no-console */
/**
 * TEMPORARY-EVENT-QUIZ generator (reusable across events).
 *
 * Produces the curated static set a temporary event-quiz mode plays
 * (frontend/public/<event>-questions.json). It uses the existing web-search-
 * grounded LLM path (Gemini + Google Search) so facts about a just-finished
 * tournament are pulled LIVE rather than recalled from a stale training cutoff.
 *
 *   npm run event-quiz:generate ucl2026          # target = event default
 *   npm run event-quiz:generate ucl2026 90       # target ~90
 *
 * Event definitions (anchor facts + themes + target) live in event-quiz.config.ts.
 *
 * Requires Gemini via Vertex AI (VERTEX_AI_KEY or GOOGLE_CLOUD_PROJECT) — web
 * search grounding is Gemini-only. The output file is the runtime source of
 * truth; the mode never calls this at request time. ALWAYS verify the JSON for
 * factual accuracy before committing (see the verify-event-quiz workflow).
 */
import * as fs from 'fs';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { LlmService } from '../src/llm/llm.service';
import { EVENTS, EventGenConfig, EventTheme } from './event-quiz.config';

interface GeneratedQuestion {
  question_text: string;
  options: string[];
  correct_answer: string;
  explanation: string;
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
}

interface OutputQuestion extends GeneratedQuestion {
  id: string;
}

function outputPathFor(outputKey: string): string {
  return path.join(__dirname, '..', '..', 'frontend', 'public', `${outputKey}-questions.json`);
}

function normalizeKey(q: GeneratedQuestion): string {
  return `${q.question_text.trim().toLowerCase()}|||${q.correct_answer.trim().toLowerCase()}`;
}

function isValid(q: GeneratedQuestion): boolean {
  if (!q || typeof q.question_text !== 'string' || !q.question_text.trim()) return false;
  if (!Array.isArray(q.options) || q.options.length !== 4) return false;
  if (q.options.some((o) => typeof o !== 'string' || !o.trim())) return false;
  if (new Set(q.options.map((o) => o.trim())).size !== 4) return false;
  if (typeof q.correct_answer !== 'string' || !q.options.includes(q.correct_answer)) return false;
  if (!['EASY', 'MEDIUM', 'HARD'].includes(q.difficulty)) return false;
  return true;
}

async function generateForTheme(
  llm: LlmService,
  systemPrompt: string,
  theme: EventTheme,
  count: number,
  avoid: string[],
): Promise<GeneratedQuestion[]> {
  const avoidBlock = avoid.length
    ? `\n\nDo NOT repeat or paraphrase these already-used questions:\n- ${avoid.slice(-40).join('\n- ')}`
    : '';
  const userPrompt = `Generate ${count} multiple-choice questions focused on: ${theme.focus}${avoidBlock}\n\nReturn ONLY the JSON object described in the system instructions.`;

  try {
    const res = await llm.generateStructuredJsonWithWebSearch<{
      questions: GeneratedQuestion[];
    }>(systemPrompt, userPrompt, { useWebSearch: true, maxRetries: 3 });
    return Array.isArray(res?.questions) ? res.questions : [];
  } catch (err) {
    console.warn(`[event-quiz] theme "${theme.key}" failed: ${(err as Error).message}`);
    return [];
  }
}

async function generate(cfg: EventGenConfig, target: number): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule);
  const llm = app.get(LlmService);

  const totalWeight = cfg.themes.reduce((s, t) => s + t.weight, 0);
  const accepted: OutputQuestion[] = [];
  const seen = new Set<string>();
  let seq = 0;

  console.log(
    `[event-quiz] ${cfg.outputKey}: generating ~${target} questions across ${cfg.themes.length} themes (web-grounded)...`,
  );

  for (const theme of cfg.themes) {
    // Over-request ~40% to absorb dedupe/validation losses.
    const want = Math.ceil(((target * theme.weight) / totalWeight) * 1.4);
    const batch = await generateForTheme(
      llm,
      cfg.systemPrompt,
      theme,
      want,
      accepted.map((q) => q.question_text),
    );
    let kept = 0;
    for (const q of batch) {
      if (!isValid(q)) continue;
      const key = normalizeKey(q);
      if (seen.has(key)) continue;
      seen.add(key);
      seq += 1;
      accepted.push({ id: `${cfg.idPrefix}-${String(seq).padStart(3, '0')}`, ...q });
      kept += 1;
    }
    console.log(
      `[event-quiz] ${theme.key}: requested ${want}, got ${batch.length}, kept ${kept} (total ${accepted.length})`,
    );
  }

  const final = accepted.slice(0, target);
  const outPath = outputPathFor(cfg.outputKey);
  fs.writeFileSync(outPath, `${JSON.stringify(final, null, 2)}\n`, 'utf8');
  console.log(`[event-quiz] Wrote ${final.length} questions → ${outPath}`);
  console.log('[event-quiz] ⚠ Verify the file for factual accuracy before committing (verify-event-quiz workflow).');

  await app.close();
}

async function main(): Promise<void> {
  const eventKey = process.argv[2];
  if (!eventKey || !EVENTS[eventKey]) {
    console.error(
      `[event-quiz] Unknown or missing event key "${eventKey ?? ''}".\n` +
        `Available: ${Object.keys(EVENTS).join(', ') || '(none)'}\n` +
        `Usage: npm run event-quiz:generate <event> [target]`,
    );
    process.exit(1);
  }
  const cfg = EVENTS[eventKey];
  const targetArg = parseInt(process.argv[3] ?? '', 10);
  const target = Number.isNaN(targetArg)
    ? cfg.defaultTarget
    : Math.min(120, Math.max(20, targetArg));

  await generate(cfg, target);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
