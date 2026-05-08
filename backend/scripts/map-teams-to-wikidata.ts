/**
 * Resolve every team in footy-logos.json to a Wikidata Q-ID and its English
 * Wikipedia article title. The Q-ID is the canonical bridge — Wikipedia titles
 * change, Q-IDs do not.
 *
 * Strategy per team:
 *   1. wbsearchentities for the team name → up to 7 candidates
 *   2. Fetch entity claims for each; keep only candidates whose P31 (instance-of)
 *      matches a football entity type (club / national team / women's variants)
 *   3. Tiebreak by P17 (country) when the team's `country` field is populated
 *   4. Extract enwiki sitelink (article title) from the chosen candidate
 *
 * Output:
 *   _logo-output/wikidata-mapping.json   — slug → { qid, title, confidence }
 *   _logo-output/wikidata-unmapped.json  — slugs needing manual review
 *
 * Resumable: re-running merges new resolutions into the existing mapping file.
 *
 * Usage: npx ts-node scripts/map-teams-to-wikidata.ts [--limit=50] [--slug=foo]
 */
import * as fs from 'fs';
import * as path from 'path';
import axios from 'axios';

const ROOT = path.join(__dirname, '..');
const LOGOS_JSON = path.join(ROOT, '..', 'footy-logos.json');
const OUT_DIR = path.join(__dirname, '_logo-output');
const MAPPING_FILE = path.join(OUT_DIR, 'wikidata-mapping.json');
const UNMAPPED_FILE = path.join(OUT_DIR, 'wikidata-unmapped.json');

const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const WIKIDATA_ENTITY = 'https://www.wikidata.org/wiki/Special:EntityData';
const REQUEST_DELAY_MS = 40;
const USER_AGENT = 'StepOver-LogoQuiz/1.0 (popularity calibration; backfrom1.3@gmail.com)';

// Primary signal: P641 (sport) = Q2736 (association football). Catches both
// pure football clubs and multisports parents like FC Barcelona / Real Madrid.
const ASSOCIATION_FOOTBALL_QID = 'Q2736';

// Fallback signal: P31 (instance-of) when P641 is missing.
const FOOTBALL_INSTANCE_QIDS = new Set([
  'Q476028',    // association football club
  'Q22269697',  // national association football team
  'Q23905052',  // women's national association football team
  'Q15944511',  // women's association football club
  'Q6979593',   // football team (generic)
  'Q14752149',  // amateur sports club (some lower-division clubs)
]);

interface TeamLogo {
  team_name: string;
  slug: string;
  league?: string;
  country?: string;
}

interface MappingEntry {
  qid: string;
  title: string;
  confidence: 'high' | 'medium' | 'low';
  matched_country?: string;
  resolved_at: string;
}

interface SearchHit {
  id: string;
  label?: string;
  description?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function searchWikidata(name: string): Promise<SearchHit[]> {
  const { data } = await axios.get(WIKIDATA_API, {
    params: {
      action: 'wbsearchentities',
      search: name,
      language: 'en',
      type: 'item',
      format: 'json',
      limit: 7,
    },
    headers: { 'User-Agent': USER_AGENT },
    timeout: 15000,
  });
  return (data?.search ?? []) as SearchHit[];
}

async function fetchEntity(qid: string): Promise<any | null> {
  try {
    const { data } = await axios.get(`${WIKIDATA_ENTITY}/${qid}.json`, {
      headers: { 'User-Agent': USER_AGENT },
      timeout: 15000,
    });
    return data?.entities?.[qid] ?? null;
  } catch {
    return null;
  }
}

function getInstanceOf(entity: any): string[] {
  const claims = entity?.claims?.P31 ?? [];
  return claims
    .map((c: any) => c?.mainsnak?.datavalue?.value?.id)
    .filter(Boolean);
}

function getSports(entity: any): string[] {
  const claims = entity?.claims?.P641 ?? [];
  return claims
    .map((c: any) => c?.mainsnak?.datavalue?.value?.id)
    .filter(Boolean);
}

function getCountryQid(entity: any): string | undefined {
  const claims = entity?.claims?.P17 ?? [];
  return claims[0]?.mainsnak?.datavalue?.value?.id;
}

function getCountryLabel(entity: any): string | undefined {
  // The country claim only gives a Q-ID; we'd need a second fetch to resolve
  // its label. Skip for now — we use the Q-ID for tiebreaking only.
  return getCountryQid(entity);
}

function getEnwikiTitle(entity: any): string | undefined {
  return entity?.sitelinks?.enwiki?.title;
}

// Reject hits that are clearly not the team itself (disambig pages, list
// articles, specific matches, history articles, women's/youth variants when
// the slug doesn't ask for them).
function isRejectableHit(hit: SearchHit, slug: string): boolean {
  const desc = (hit.description ?? '').toLowerCase();
  const label = (hit.label ?? '').toLowerCase();
  const wantsWomen = /women|female|ladies|w-?league|wsl/i.test(slug);
  const wantsYouth = /youth|under-?\d+|u-?\d+|reserves|academy/i.test(slug);

  if (
    desc.startsWith('wikimedia') ||
    desc.includes('disambiguation') ||
    desc.includes('list article') ||
    desc.includes('aspect of history') ||
    desc === 'association football match' ||
    desc.includes('competitive record') ||
    label.startsWith('history of ') ||
    label.includes(' vs ') ||
    label.includes(' v ') ||
    label.includes(' season') ||
    label.includes(' rivalry')
  ) {
    return true;
  }

  // Filter women's variants when the slug doesn't ask for them
  if (
    !wantsWomen &&
    (desc.includes("women's") ||
      desc.includes('women’s') ||
      desc.includes('w-league') ||
      label.includes('(women)') ||
      label.includes('women’s') ||
      label.includes("women's"))
  ) {
    return true;
  }

  // Filter youth/reserve teams when the slug doesn't ask for them
  if (
    !wantsYouth &&
    (label.match(/\bu-?\d+\b/i) ||
      label.match(/\bunder[-\s]?\d+\b/i) ||
      desc.match(/\bunder[-\s]?\d+\b/i) ||
      label.includes('reserves') ||
      label.includes('youth') ||
      label.includes('academy'))
  ) {
    return true;
  }

  return false;
}

// Reject by final enwiki title (catches mismatches between search label and
// resolved article title — e.g. label "S.U. 1º Dezembro" but title "...(women)").
function isRejectableTitle(title: string, slug: string): boolean {
  const t = title.toLowerCase();
  const wantsWomen = /women|female|ladies|w-?league|wsl/i.test(slug);
  const wantsYouth = /youth|under-?\d+|u-?\d+|reserves|academy/i.test(slug);
  if (!wantsWomen && (t.includes('(women)') || t.includes("women's") || t.includes('women’s') || t.includes('w-league'))) {
    return true;
  }
  if (!wantsYouth && (t.match(/\bunder[-\s]?\d+\b/) || t.match(/\bu-?\d+\b/) || t.includes('reserves') || t.includes('youth team') || t.includes('academy'))) {
    return true;
  }
  return false;
}

async function resolveTeam(team: TeamLogo): Promise<MappingEntry | null> {
  // Build queries in order of specificity. National teams need "football"
  // explicitly to disambiguate from olympic/basketball/cricket teams etc.
  const isNationalTeam = team.slug.includes('national-team');
  const queries: string[] = [];
  if (isNationalTeam) {
    // Strip "national team" suffix to get the country name
    const country = team.team_name
      .replace(/\s+national\s+team$/i, '')
      .replace(/\s+national$/i, '')
      .trim();
    queries.push(`${country} national football team`);
    queries.push(`${country} men's national football team`);
  }
  queries.push(team.team_name);
  const slugAsQuery = team.slug.replace(/-/g, ' ');
  if (slugAsQuery.toLowerCase() !== team.team_name.toLowerCase()) {
    queries.push(slugAsQuery);
  }

  // Single-word or short team names (e.g. "Bahia", "Bolivar") collide with
  // cities or unrelated entities. Augment with "football club" to disambiguate.
  const wordCount = team.team_name.trim().split(/\s+/).length;
  if (!isNationalTeam && wordCount <= 2) {
    queries.push(`${team.team_name} football club`);
  }

  // Fallback: drop trailing short tokens like "psg", "fc", "cf", "om" — these
  // are usually duplicate abbreviations stuck onto the canonical name.
  const tokens = team.team_name.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens[tokens.length - 1].length <= 4) {
    const stripped = tokens.slice(0, -1).join(' ');
    if (stripped) queries.push(stripped);
  }
  // And the slug version of the same trim
  const slugTokens = team.slug.split('-').filter(Boolean);
  if (slugTokens.length > 1 && slugTokens[slugTokens.length - 1].length <= 4) {
    queries.push(slugTokens.slice(0, -1).join(' '));
  }

  for (const query of queries) {
    let hits: SearchHit[];
    try {
      hits = await searchWikidata(query);
    } catch {
      await sleep(500);
      continue;
    }
    if (hits.length === 0) continue;

    // Filter rejectable hits first, then fetch all surviving entities in
    // parallel — Wikidata serves these from cache, so concurrency is fine.
    const candidates = hits.filter((h) => !isRejectableHit(h, team.slug));
    if (candidates.length === 0) {
      await sleep(REQUEST_DELAY_MS);
      continue;
    }
    const entities = await Promise.all(candidates.map((h) => fetchEntity(h.id)));

    // Walk candidates in original (relevance) order; pick first football match
    for (let i = 0; i < candidates.length; i++) {
      const hit = candidates[i];
      const entity = entities[i];
      if (!entity) continue;

      const sports = getSports(entity);
      const types = getInstanceOf(entity);
      const playsFootball = sports.includes(ASSOCIATION_FOOTBALL_QID);
      const isFootballType = types.some((t) => FOOTBALL_INSTANCE_QIDS.has(t));
      if (!playsFootball && !isFootballType) continue;

      const title = getEnwikiTitle(entity);
      if (!title) continue;
      if (isRejectableTitle(title, team.slug)) continue;

      const desc = (hit.description ?? '').toLowerCase();
      const descIsFootball =
        desc.includes('football') ||
        desc.includes('soccer') ||
        desc.includes('association football');
      const confidence: MappingEntry['confidence'] =
        playsFootball || descIsFootball ? 'high' : 'medium';

      return {
        qid: hit.id,
        title,
        confidence,
        matched_country: getCountryLabel(entity),
        resolved_at: new Date().toISOString(),
      };
    }

    await sleep(REQUEST_DELAY_MS);
  }

  return null;
}

async function main() {
  const argv = process.argv.slice(2);
  const limitArg = argv.find((a) => a.startsWith('--limit='));
  const slugArg = argv.find((a) => a.startsWith('--slug='));
  const limit = limitArg ? parseInt(limitArg.split('=')[1], 10) : Infinity;
  const onlySlug = slugArg ? slugArg.split('=')[1] : null;

  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

  const data = JSON.parse(fs.readFileSync(LOGOS_JSON, 'utf-8'));

  // Collect distinct teams across competitions (slug is unique enough)
  const allTeams: TeamLogo[] = [];
  const seenSlugs = new Set<string>();
  for (const teams of Object.values(data.by_competition) as TeamLogo[][]) {
    for (const team of teams) {
      if (seenSlugs.has(team.slug)) continue;
      seenSlugs.add(team.slug);
      allTeams.push(team);
    }
  }

  // Load existing mapping (resumable runs)
  const mapping: Record<string, MappingEntry> =
    fs.existsSync(MAPPING_FILE) ? JSON.parse(fs.readFileSync(MAPPING_FILE, 'utf-8')) : {};
  const unmapped: string[] = [];

  console.log(`\n  Mapping ${allTeams.length} teams to Wikidata (already resolved: ${Object.keys(mapping).length})\n`);

  let processed = 0;
  let resolved = 0;
  for (const team of allTeams) {
    if (onlySlug && team.slug !== onlySlug) continue;
    if (mapping[team.slug] && !onlySlug) continue;
    if (processed >= limit) break;

    processed++;
    const entry = await resolveTeam(team);
    if (entry) {
      mapping[team.slug] = entry;
      resolved++;
      if (processed % 25 === 0 || processed <= 10) {
        console.log(`  [${processed}] ${team.slug} → ${entry.qid} (${entry.title}) [${entry.confidence}]`);
      }
    } else {
      unmapped.push(team.slug);
      console.log(`  [${processed}] ${team.slug} → UNMAPPED`);
    }

    // Periodic checkpoint
    if (processed % 50 === 0) {
      fs.writeFileSync(MAPPING_FILE, JSON.stringify(mapping, null, 2) + '\n');
      fs.writeFileSync(UNMAPPED_FILE, JSON.stringify(unmapped, null, 2) + '\n');
    }
  }

  fs.writeFileSync(MAPPING_FILE, JSON.stringify(mapping, null, 2) + '\n');
  fs.writeFileSync(UNMAPPED_FILE, JSON.stringify(unmapped, null, 2) + '\n');

  console.log(`\n  Done. Resolved ${resolved}/${processed}. Unmapped: ${unmapped.length}.`);
  console.log(`  → ${MAPPING_FILE}`);
  console.log(`  → ${UNMAPPED_FILE}\n`);
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
