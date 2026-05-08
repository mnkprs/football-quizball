/**
 * Fetch trailing-12-month English Wikipedia pageviews for each mapped team.
 *
 * Reads:  _logo-output/wikidata-mapping.json
 * Writes: _logo-output/team-pageviews.json
 *
 * Resumable: re-running merges with the existing pageviews file.
 *
 * Usage: npx ts-node scripts/fetch-team-pageviews.ts [--limit=N]
 */
import * as fs from 'fs';
import * as path from 'path';
import axios from 'axios';

const ROOT = __dirname;
const OUT_DIR = path.join(ROOT, '_logo-output');
const MAPPING_FILE = path.join(OUT_DIR, 'wikidata-mapping.json');
const PAGEVIEWS_FILE = path.join(OUT_DIR, 'team-pageviews.json');

const PAGEVIEWS_API = 'https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article';
const REQUEST_DELAY_MS = 50;
const USER_AGENT = 'StepOver-LogoQuiz/1.0 (popularity calibration; backfrom1.3@gmail.com)';

interface MappingEntry {
  qid: string;
  title: string;
  confidence: 'high' | 'medium' | 'low';
}

interface PageviewEntry {
  qid: string;
  title: string;
  pageviews_12m: number;
  monthly_avg: number;
  fetched_at: string;
  range: { start: string; end: string };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function getDateRange(): { startStr: string; endStr: string; startISO: string; endISO: string } {
  // Trailing 12 months ending at the start of the current month so we always
  // get full-month buckets (the API rejects partial months at the tail).
  const now = new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const start = new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), 1));
  const fmt = (d: Date) =>
    `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}00`;
  return {
    startStr: fmt(start),
    endStr: fmt(end),
    startISO: start.toISOString(),
    endISO: end.toISOString(),
  };
}

async function fetchPageviews(title: string, startStr: string, endStr: string): Promise<number | null> {
  // Wikimedia REST expects the article title URL-encoded with underscores
  const articleParam = encodeURIComponent(title.replace(/ /g, '_'));
  const url = `${PAGEVIEWS_API}/en.wikipedia/all-access/all-agents/${articleParam}/monthly/${startStr}/${endStr}`;
  try {
    const { data } = await axios.get(url, {
      headers: { 'User-Agent': USER_AGENT },
      timeout: 15000,
    });
    const items = (data?.items ?? []) as Array<{ views: number }>;
    return items.reduce((sum, item) => sum + (item.views ?? 0), 0);
  } catch (err: any) {
    if (err?.response?.status === 404) return 0; // No data = brand new article or rare
    return null;
  }
}

async function main() {
  if (!fs.existsSync(MAPPING_FILE)) {
    console.error(`Mapping file not found: ${MAPPING_FILE}`);
    console.error('Run scripts/map-teams-to-wikidata.ts first.');
    process.exit(1);
  }

  const argv = process.argv.slice(2);
  const limitArg = argv.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? parseInt(limitArg.split('=')[1], 10) : Infinity;

  const mapping: Record<string, MappingEntry> = JSON.parse(fs.readFileSync(MAPPING_FILE, 'utf-8'));
  const pageviews: Record<string, PageviewEntry> = fs.existsSync(PAGEVIEWS_FILE)
    ? JSON.parse(fs.readFileSync(PAGEVIEWS_FILE, 'utf-8'))
    : {};

  const range = getDateRange();
  console.log(`\n  Fetching pageviews for trailing 12 months: ${range.startISO.slice(0, 10)} → ${range.endISO.slice(0, 10)}`);
  console.log(`  Mapped teams: ${Object.keys(mapping).length}, already fetched: ${Object.keys(pageviews).length}\n`);

  let processed = 0;
  let succeeded = 0;
  for (const [slug, m] of Object.entries(mapping)) {
    if (pageviews[slug]) continue;
    if (processed >= limit) break;
    processed++;

    const total = await fetchPageviews(m.title, range.startStr, range.endStr);
    if (total === null) {
      console.log(`  [${processed}] ${slug} (${m.title}) → FAILED (network)`);
    } else {
      pageviews[slug] = {
        qid: m.qid,
        title: m.title,
        pageviews_12m: total,
        monthly_avg: Math.round(total / 12),
        fetched_at: new Date().toISOString(),
        range: { start: range.startISO, end: range.endISO },
      };
      succeeded++;
      if (processed % 50 === 0 || processed <= 5) {
        console.log(`  [${processed}] ${slug} (${m.title}) → ${total.toLocaleString()} views`);
      }
    }

    await sleep(REQUEST_DELAY_MS);

    if (processed % 100 === 0) {
      fs.writeFileSync(PAGEVIEWS_FILE, JSON.stringify(pageviews, null, 2) + '\n');
    }
  }

  fs.writeFileSync(PAGEVIEWS_FILE, JSON.stringify(pageviews, null, 2) + '\n');
  console.log(`\n  Done. Fetched ${succeeded}/${processed} this run. Total in file: ${Object.keys(pageviews).length}.\n`);
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
