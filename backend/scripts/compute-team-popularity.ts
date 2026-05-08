/**
 * Convert raw Wikipedia pageviews into a 0..1 popularity score per team.
 *
 * Reads:  _logo-output/team-pageviews.json
 * Writes: _logo-output/team-popularity.json
 *         (also prints distribution stats so the scoring function can be tuned)
 *
 * Convention: 0.0 = most popular, 1.0 = least popular — matches the input
 * convention of the composite-difficulty seed script. Lower score → easier
 * question (smaller question_elo).
 *
 * Usage: npx ts-node scripts/compute-team-popularity.ts
 */
import * as fs from 'fs';
import * as path from 'path';

const ROOT = __dirname;
const OUT_DIR = path.join(ROOT, '_logo-output');
const PAGEVIEWS_FILE = path.join(OUT_DIR, 'team-pageviews.json');
const POPULARITY_FILE = path.join(OUT_DIR, 'team-popularity.json');

interface PageviewEntry {
  qid: string;
  title: string;
  pageviews_12m: number;
  monthly_avg: number;
}

interface PopularityEntry {
  qid: string;
  title: string;
  pageviews_12m: number;
  popularity_score: number; // 0.0 = most popular, 1.0 = least
  log_views: number;
  rank: number;
  total_ranked: number;
}

// ─────────────────────────────────────────────────────────────────
// SCORING FUNCTION — meaningful product decision lives here.
//
// Inputs: a team's log10(pageviews+1) and its rank index (0 = most popular).
// Output: popularity_score in [0, 1] where 0 = easiest (most famous).
//
// Approaches to weigh:
//   1) Pure rank-percentile:    rank / (n - 1)
//      Pros: distributes scores evenly, robust to pageview outliers
//      Cons: ignores absolute fame gap (top-10 teams cluster at ~0.005 each)
//
//   2) Log-min-max:             1 - (logViews - minLog) / (maxLog - minLog)
//      Pros: preserves relative gaps — Real Madrid sits much lower than #50
//      Cons: a single outlier (likely Real Madrid ~30M views) flattens everyone else
//
//   3) Log-percentile blend:    0.5 * percentile + 0.5 * (1 - logZ)
//      Pros: balances both — keeps the long tail spread, anchors top to fame
//      Cons: arbitrary 50/50 weighting, harder to reason about
//
//   4) Anchor-based:            interpolate between named anchors
//      (e.g. Real Madrid = 0.0, mid-table Premier League = 0.4, obscure = 1.0)
//      Pros: predictable, hand-tunable
//      Cons: defeats the purpose of going data-driven
//
// TODO(user): choose an approach and implement. The function receives the
// sorted array of (slug, logViews) pairs (descending by views) and should
// return a Map from slug → popularity_score in [0, 1].
//
// Scaffolding below already prints distribution stats so you can see the
// shape of the data before deciding.
// ─────────────────────────────────────────────────────────────────

function computePopularityScores(
  sorted: Array<{ slug: string; logViews: number }>,
): Map<string, number> {
  // TODO(user): implement scoring. Default placeholder = pure rank-percentile.
  const scores = new Map<string, number>();
  const n = sorted.length;
  for (let i = 0; i < n; i++) {
    scores.set(sorted[i].slug, n > 1 ? i / (n - 1) : 0);
  }
  return scores;
}

// ─────────────────────────────────────────────────────────────────

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(sortedAsc.length - 1, Math.floor(sortedAsc.length * p));
  return sortedAsc[idx];
}

function main() {
  if (!fs.existsSync(PAGEVIEWS_FILE)) {
    console.error(`Pageviews file not found: ${PAGEVIEWS_FILE}`);
    console.error('Run scripts/fetch-team-pageviews.ts first.');
    process.exit(1);
  }

  const pageviews: Record<string, PageviewEntry> = JSON.parse(
    fs.readFileSync(PAGEVIEWS_FILE, 'utf-8'),
  );

  const entries = Object.entries(pageviews);
  console.log(`\n  Loaded pageviews for ${entries.length} teams`);

  // Sort descending by pageviews (most popular first)
  const sorted = entries
    .map(([slug, p]) => ({ slug, logViews: Math.log10(p.pageviews_12m + 1), views: p.pageviews_12m }))
    .sort((a, b) => b.logViews - a.logViews);

  // Distribution stats (print before scoring so the function can be tuned)
  const allViews = sorted.map((s) => s.views).sort((a, b) => a - b);
  const allLogs = sorted.map((s) => s.logViews).sort((a, b) => a - b);
  console.log(`\n  Pageview distribution (raw):`);
  console.log(`    Min: ${allViews[0]?.toLocaleString()}`);
  console.log(`    P25: ${percentile(allViews, 0.25).toLocaleString()}`);
  console.log(`    P50: ${percentile(allViews, 0.5).toLocaleString()}`);
  console.log(`    P75: ${percentile(allViews, 0.75).toLocaleString()}`);
  console.log(`    P90: ${percentile(allViews, 0.9).toLocaleString()}`);
  console.log(`    P99: ${percentile(allViews, 0.99).toLocaleString()}`);
  console.log(`    Max: ${allViews[allViews.length - 1]?.toLocaleString()}`);

  console.log(`\n  log10(views+1) distribution:`);
  console.log(`    Min: ${allLogs[0]?.toFixed(2)}  P25: ${percentile(allLogs, 0.25).toFixed(2)}  P50: ${percentile(allLogs, 0.5).toFixed(2)}  P75: ${percentile(allLogs, 0.75).toFixed(2)}  Max: ${allLogs[allLogs.length - 1]?.toFixed(2)}`);

  console.log(`\n  Top 10 most-viewed:`);
  for (const s of sorted.slice(0, 10)) {
    console.log(`    ${s.slug.padEnd(35)}  ${s.views.toLocaleString().padStart(12)} views  log=${s.logViews.toFixed(2)}`);
  }
  console.log(`\n  Bottom 10:`);
  for (const s of sorted.slice(-10)) {
    console.log(`    ${s.slug.padEnd(35)}  ${s.views.toLocaleString().padStart(12)} views  log=${s.logViews.toFixed(2)}`);
  }

  // Apply the scoring function (currently the rank-percentile placeholder)
  const scores = computePopularityScores(sorted);

  const popularity: Record<string, PopularityEntry> = {};
  sorted.forEach((s, i) => {
    const pv = pageviews[s.slug];
    popularity[s.slug] = {
      qid: pv.qid,
      title: pv.title,
      pageviews_12m: pv.pageviews_12m,
      popularity_score: scores.get(s.slug) ?? 1.0,
      log_views: s.logViews,
      rank: i,
      total_ranked: sorted.length,
    };
  });

  fs.writeFileSync(POPULARITY_FILE, JSON.stringify(popularity, null, 2) + '\n');

  console.log(`\n  Score distribution sanity check:`);
  const sampleSlugs = ['real-madrid', 'fc-barcelona', 'manchester-united', 'manchester-city', 'liverpool-fc', 'arsenal', 'tsv-havelse'];
  for (const slug of sampleSlugs) {
    const e = popularity[slug];
    if (e) console.log(`    ${slug.padEnd(25)}  score=${e.popularity_score.toFixed(3)}  views=${e.pageviews_12m.toLocaleString()}`);
  }
  console.log(`\n  → ${POPULARITY_FILE}\n`);
}

main();
