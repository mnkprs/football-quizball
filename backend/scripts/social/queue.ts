/**
 * Pushes an uploaded batch to Buffer.
 *
 * Usage:
 *   npm run social:queue                      # drafts for every un-queued item
 *   npm run social:queue -- --limit 5
 *   npm run social:queue -- --schedule        # add to the posting queue instead
 *   npm run social:queue -- --batch 2026-08-06
 *
 * Defaults to drafts: nothing reaches Instagram until a human publishes it.
 * --schedule opts into Buffer's queue, and --auto makes those publish unattended.
 *
 * Idempotent — the Buffer post id is written back into the manifest, so a
 * re-run skips anything already sent rather than double-posting.
 */
import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { BufferClient, type ImageAsset } from './buffer';
import { OUT_ROOT } from './pick';

interface ManifestItem {
  kind: 'logo' | 'question';
  sourceId: string;
  dir: string;
  slides: string[];
  captions: { instagram: string; tiktok: string };
  label: string;
  slideUrls?: string[];
  /** Set once the post exists in Buffer. */
  bufferPostId?: string;
}

interface Manifest {
  batchId: string;
  items: ManifestItem[];
}

interface Args {
  batch?: string;
  limit: number;
  schedule: boolean;
  auto: boolean;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    batch: get('--batch'),
    limit: Number(get('--limit') ?? Number.MAX_SAFE_INTEGER),
    schedule: argv.includes('--schedule'),
    auto: argv.includes('--auto'),
  };
}

function newestBatch(): string {
  const batches = fs
    .readdirSync(OUT_ROOT)
    .filter((d) => fs.existsSync(path.join(OUT_ROOT, d, 'manifest.json')))
    .sort();
  if (!batches.length) throw new Error(`No rendered batches in ${OUT_ROOT}`);
  return batches[batches.length - 1];
}

/**
 * Instagram captions read better without a hashtag wall, and hashtags work the
 * same in the first comment. Split the trailing tag block off the caption.
 */
function splitHashtags(caption: string): { text: string; firstComment?: string } {
  const paragraphs = caption.split('\n\n');
  const last = paragraphs[paragraphs.length - 1]?.trim() ?? '';
  if (!last.startsWith('#')) return { text: caption };
  return { text: paragraphs.slice(0, -1).join('\n\n').trim(), firstComment: last };
}

/** Alt text matters for reach and accessibility; Buffer requires it per image. */
function altTexts(item: ManifestItem): string[] {
  if (item.kind === 'logo') {
    return [
      'A football club crest with its name and detail erased, posed as a quiz.',
      `The revealed crest of ${item.label}.`,
    ];
  }
  return [
    `Football quiz question: ${item.label}`,
    `The same question with the correct answer highlighted.`,
    `An explanation of the answer to: ${item.label}`,
  ];
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const client = new BufferClient(process.env.BUFFER_API_KEY ?? '');

  const batchId = args.batch ?? newestBatch();
  const manifestPath = path.join(OUT_ROOT, batchId, 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error(`No manifest at ${manifestPath}`);
  const manifest: Manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  const pending = manifest.items.filter((i) => !i.bufferPostId).slice(0, args.limit);
  if (!pending.length) {
    process.stdout.write(`Nothing to queue — every item in ${batchId} is already in Buffer.\n`);
    return;
  }

  const missingUrls = pending.filter((i) => !i.slideUrls?.length);
  if (missingUrls.length) {
    throw new Error(
      `${missingUrls.length} item(s) have no public URLs. Run "npm run social:upload" first.`,
    );
  }

  const organizationId = await client.getOrganizationId();
  const channel = await client.findChannel(organizationId, 'instagram');
  // Drafts still carry a mode; Buffer just doesn't act on it until published.
  const saveToDraft = !args.schedule;

  process.stdout.write(
    `Batch ${batchId} → Buffer channel "${channel.name}" ` +
      `as ${saveToDraft ? 'DRAFTS' : args.auto ? 'SCHEDULED (auto-publish)' : 'SCHEDULED (notify)'}\n`,
  );

  let sent = 0;
  let firstCommentUnavailable = false;
  for (const item of pending) {
    const alts = altTexts(item);
    const images: ImageAsset[] = item.slideUrls!.map((url, i) => ({
      url,
      altText: alts[i] ?? alts[alts.length - 1],
    }));
    const { text, firstComment } = splitHashtags(item.captions.instagram);

    const base = {
      channelId: channel.id,
      images,
      saveToDraft,
      mode: 'addToQueue' as const,
      schedulingType: args.auto ? ('automatic' as const) : ('notification' as const),
    };

    try {
      let post;
      try {
        post = await client.createPost({ ...base, text, firstComment });
      } catch (err) {
        // First comments are a paid Buffer feature. On the free plan, fold the
        // hashtags back into the caption rather than dropping the post.
        const message = err instanceof Error ? err.message : String(err);
        if (!firstComment || !/first comment/i.test(message)) throw err;
        firstCommentUnavailable = true;
        post = await client.createPost({ ...base, text: `${text}\n\n${firstComment}` });
      }
      item.bufferPostId = post.id;
      sent++;
      process.stdout.write(`  ✓ ${item.label.slice(0, 58)} → ${post.status}\n`);
    } catch (err) {
      // Keep going: one rejected post shouldn't strand the rest of the batch.
      process.stderr.write(
        `  ✗ ${item.label.slice(0, 58)}: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }

    // Persist after each post so a mid-run failure can't cause double-posting.
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  }

  process.stdout.write(`\nDone — ${sent}/${pending.length} pushed to Buffer.\n`);
  if (firstCommentUnavailable) {
    process.stdout.write(
      'Note: first comments need a paid Buffer plan, so hashtags went into the caption instead.\n',
    );
  }
}

main().catch((err) => {
  process.stderr.write(`\n${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
