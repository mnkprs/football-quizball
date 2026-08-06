/**
 * Renders a batch of 2-slide social carousels into backend/social-out/<batch>/.
 *
 * Usage:
 *   npm run social:batch -- --logos 5 --questions 5
 *   npm run social:batch -- --logos 10 --tier hard --format story
 *   npm run social:batch -- --questions 3 --dry            # render, don't record
 *
 * --tier controls crest erasure: 'auto' (default) gives household names the
 * heavy erasure and the long tail the light one; 'easy'/'hard' force one level.
 *
 * Each item gets its own folder with slide-1.png, slide-2.png and caption.txt.
 * manifest.json describes the batch for the publishing step.
 */
import * as fs from 'fs';
import * as path from 'path';
import { logoCaptions, questionCaptions, type Captions } from './captions';
import { OUT_ROOT, pickLogos, pickQuestions, type LogoTier } from './pick';
import { appendLedger, loadLedger, supabaseClient } from './storage';
import { createRenderContext, SlideRenderer } from './render';
import { logoSlides, questionSlides, type Format } from './templates';

interface Args {
  logos: number;
  questions: number;
  format: Format;
  tier: LogoTier;
  dry: boolean;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const format = (get('--format') ?? 'feed') as Format;
  const tier = (get('--tier') ?? 'auto') as LogoTier;

  if (format !== 'feed' && format !== 'story') {
    throw new Error(`--format must be 'feed' or 'story' (got '${format}')`);
  }
  if (tier !== 'easy' && tier !== 'hard' && tier !== 'auto') {
    throw new Error(`--tier must be 'easy', 'hard' or 'auto' (got '${tier}')`);
  }

  return {
    logos: Number(get('--logos') ?? 0),
    questions: Number(get('--questions') ?? 0),
    format,
    tier,
    dry: argv.includes('--dry'),
  };
}

interface ManifestItem {
  kind: 'logo' | 'question';
  /** question_pool id, or logo slug. */
  sourceId: string;
  dir: string;
  slides: string[];
  captions: Captions;
  /** Short human label for scanning the batch. */
  label: string;
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.logos <= 0 && args.questions <= 0) {
    throw new Error('Nothing to do — pass --logos N and/or --questions N');
  }

  // Batch id is date + a counter so repeated same-day runs don't collide.
  const day = new Date().toISOString().slice(0, 10);
  let batchId = day;
  for (let n = 2; fs.existsSync(path.join(OUT_ROOT, batchId)); n++) batchId = `${day}-${n}`;
  const batchDir = path.join(OUT_ROOT, batchId);

  process.stdout.write(`Batch ${batchId} → ${batchDir}\n`);

  const db = supabaseClient();
  const ledger = await loadLedger(db);
  process.stdout.write(
    `Ledger: ${ledger.logos.length} crests, ${ledger.questions.length} questions already used\n`,
  );
  process.stdout.write('Preparing fonts…\n');

  const ctx = await createRenderContext(args.format);
  const renderer = new SlideRenderer(args.format);
  await renderer.start();

  const items: ManifestItem[] = [];
  const usedQuestionIds: string[] = [];
  const usedLogoSlugs: string[] = [];

  try {
    if (args.logos > 0) {
      const logos = pickLogos(args.logos, ledger, args.tier);
      process.stdout.write(`Rendering ${logos.length} logo carousels…\n`);

      for (const [i, logo] of logos.entries()) {
        const dir = path.join(batchDir, `logo-${String(i + 1).padStart(2, '0')}-${logo.slug}`);
        const [s1, s2] = logoSlides(logo, ctx);
        await renderer.render(s1, path.join(dir, 'slide-1.png'));
        await renderer.render(s2, path.join(dir, 'slide-2.png'));

        const captions = logoCaptions(logo);
        fs.writeFileSync(path.join(dir, 'caption.txt'), captionFile(captions));

        items.push({
          kind: 'logo',
          sourceId: logo.slug,
          dir: path.relative(batchDir, dir),
          slides: ['slide-1.png', 'slide-2.png'],
          captions,
          label: logo.teamName,
        });
        usedLogoSlugs.push(logo.slug);
        process.stdout.write(`  ✓ ${logo.teamName} (${logo.tierUsed} erasure)\n`);
      }
    }

    if (args.questions > 0) {
      const questions = await pickQuestions(args.questions, ledger);
      process.stdout.write(`Rendering ${questions.length} question carousels…\n`);

      for (const [i, q] of questions.entries()) {
        const dir = path.join(
          batchDir,
          `question-${String(i + 1).padStart(2, '0')}-${slugify(q.correctAnswer)}`,
        );
        const slides = questionSlides(q, ctx);
        const slideNames = slides.map((_, n) => `slide-${n + 1}.png`);
        for (const [n, html] of slides.entries()) {
          await renderer.render(html, path.join(dir, slideNames[n]));
        }

        const captions = questionCaptions(q);
        fs.writeFileSync(path.join(dir, 'caption.txt'), captionFile(captions));

        items.push({
          kind: 'question',
          sourceId: q.id,
          dir: path.relative(batchDir, dir),
          slides: slideNames,
          captions,
          label: q.questionText.slice(0, 60),
        });
        usedQuestionIds.push(q.id);
        process.stdout.write(`  ✓ ${q.questionText.slice(0, 60)}…\n`);
      }
    }
  } finally {
    await renderer.stop();
  }

  fs.writeFileSync(
    path.join(batchDir, 'manifest.json'),
    JSON.stringify({ batchId, format: args.format, tier: args.tier, items }, null, 2),
  );

  if (args.dry) {
    process.stdout.write('\n--dry: ledger not updated, these items can be picked again.\n');
  } else {
    await appendLedger(db, usedQuestionIds, usedLogoSlugs);
  }

  process.stdout.write(`\nDone — ${items.length} carousels in ${batchDir}\n`);
}

function captionFile(c: Captions): string {
  return `=== INSTAGRAM ===\n${c.instagram}\n\n=== TIKTOK ===\n${c.tiktok}\n`;
}

main().catch((err) => {
  process.stderr.write(`\n${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
