#!/usr/bin/env npx ts-node
/* eslint-disable no-undef */
/**
 * One-shot empirical test of QuestionIntegrityService.verify() against a single
 * known-bad question. Use to confirm prompt changes either reject or correct it
 * before deploy.
 *
 * Defaults to question 7af257e6-bc9a-46f3-9a80-8bfcf498b1cb (Steaua "Italian club"
 * vs Spanish answer Barcelona). Pass --id <uuid> to test any other pool question.
 *
 * Requires ENABLE_INTEGRITY_VERIFICATION=true and Vertex AI credentials in .env.
 *
 * Usage:
 *   npx ts-node backend/scripts/test-integrity-verifier.ts
 *   npx ts-node backend/scripts/test-integrity-verifier.ts --id <uuid>
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { QuestionIntegrityService } from '../src/questions/validators/question-integrity.service';
import { SupabaseService } from '../src/supabase/supabase.service';
import type {
  GeneratedQuestion,
  QuestionCategory,
} from '../src/common/interfaces/question.interface';

const DEFAULT_ID = '7af257e6-bc9a-46f3-9a80-8bfcf498b1cb';

function parseArgs(): { id: string } {
  const argv = process.argv.slice(2);
  let id = DEFAULT_ID;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--id' && argv[i + 1]) {
      id = argv[i + 1];
      i++;
    }
  }
  return { id };
}

async function main() {
  const { id } = parseArgs();

  const app = await NestFactory.createApplicationContext(AppModule);
  const integrity = app.get(QuestionIntegrityService);
  const supabase = app.get(SupabaseService);

  if (!integrity.isEnabled) {
    console.error(
      '[test-integrity-verifier] ENABLE_INTEGRITY_VERIFICATION is not true — verifier is a no-op. Set it in .env.',
    );
    await app.close();
    process.exit(1);
  }

  const { data, error } = await supabase.client
    .from('question_pool')
    .select('id, category, generation_version, question, source_url')
    .eq('id', id)
    .maybeSingle();

  if (error || !data) {
    console.error(
      `[test-integrity-verifier] Could not load question ${id}: ${error?.message ?? 'not found'}`,
    );
    await app.close();
    process.exit(1);
  }

  const q = data.question as {
    question_text: string;
    correct_answer: string;
    explanation: string;
    fifty_fifty_hint?: string | null;
    fifty_fifty_applicable?: boolean;
  };

  const wrapped: GeneratedQuestion = {
    id: data.id,
    category: data.category as QuestionCategory,
    difficulty: 'MEDIUM',
    points: 0,
    question_text: q.question_text,
    correct_answer: q.correct_answer,
    fifty_fifty_hint: q.fifty_fifty_hint ?? null,
    fifty_fifty_applicable: q.fifty_fifty_applicable ?? false,
    explanation: q.explanation,
    image_url: null,
    source_url: data.source_url,
  };

  console.log('=== INPUT ===');
  console.log(`id:                 ${data.id}`);
  console.log(`category:           ${data.category}`);
  console.log(`generation_version: ${data.generation_version}`);
  console.log(`question_text:      ${wrapped.question_text}`);
  console.log(`correct_answer:     ${wrapped.correct_answer}`);
  console.log(`explanation:        ${wrapped.explanation}`);
  console.log('');
  console.log(
    '=== RUNNING VERIFIER (Vertex AI Gemini + Google Search grounding) ===',
  );

  const startedAt = Date.now();
  const result = await integrity.verify(wrapped);
  const tookMs = Date.now() - startedAt;

  console.log('');
  console.log(`=== RESULT (in ${tookMs} ms) ===`);
  console.log(JSON.stringify(result, null, 2));
  console.log('');

  if (!result.valid) {
    console.log('VERDICT: rejected — patched prompt caught it.');
  } else if (
    result.correctedQuestionText ||
    result.correctedAnswer ||
    result.correctedExplanation
  ) {
    console.log(
      'VERDICT: corrected — patched prompt caught it and proposes a fix.',
    );
  } else {
    console.log(
      'VERDICT: passed without correction — prompt patch did NOT catch this case.',
    );
  }

  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
