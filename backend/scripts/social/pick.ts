/**
 * Content selection for social batches.
 *
 * Questions come from `question_pool`, crests from the vendored footy-logos.json.
 * A local ledger records what has already been rendered so a batch never repeats
 * itself. (Promote the ledger to a Supabase table once rendering moves to cron.)
 */
import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { createClient } from '@supabase/supabase-js';
import type { LogoCard, QuestionCard } from './templates';

export const OUT_ROOT = path.join(__dirname, '..', '..', 'social-out');
const LEDGER_PATH = path.join(OUT_ROOT, '.posted.json');

/**
 * Below this many plays a solve rate is noise, not a stat worth putting on a
 * card. Stepover is pre-launch, so expect most questions to render without one.
 */
const MIN_PLAYS_FOR_SOLVE_RATE = 25;

/** Categories whose `question` jsonb is a plain MCQ the card template can show. */
const MCQ_CATEGORIES = ['HISTORY', 'GEOGRAPHY', 'PLAYER_ID', 'GOSSIP', 'GUESS_SCORE'];

interface Ledger {
  questions: string[];
  logos: string[];
}

export function readLedger(): Ledger {
  if (!fs.existsSync(LEDGER_PATH)) return { questions: [], logos: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    return { questions: parsed.questions ?? [], logos: parsed.logos ?? [] };
  } catch {
    return { questions: [], logos: [] };
  }
}

export function appendLedger(questionIds: string[], logoSlugs: string[]): void {
  const ledger = readLedger();
  ledger.questions = Array.from(new Set([...ledger.questions, ...questionIds]));
  ledger.logos = Array.from(new Set([...ledger.logos, ...logoSlugs]));
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  fs.writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2));
}

function supabase() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (backend/.env)');
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

export async function pickQuestions(count: number): Promise<QuestionCard[]> {
  const ledger = readLedger();
  const db = supabase();

  // Over-fetch: popularity ordering is coarse and the ledger prunes as we go.
  const { data, error } = await db
    .from('question_pool')
    .select(
      'id, category, difficulty, question, subject_name, popularity_score, times_shown, times_correct',
    )
    .in('category', MCQ_CATEGORIES)
    .order('popularity_score', { ascending: false, nullsFirst: false })
    .limit(Math.max(count * 40, 600));

  if (error) throw new Error(`question_pool query failed: ${error.message}`);

  // Popularity ordering clusters the same few superstars together, which makes a
  // batch read as "six Ronaldo questions". Enforce variety on three axes.
  const seenSubjects = new Set<string>();
  const seenAnswers = new Set<string>();
  const seenSignatures = new Set<string>();

  const picked: QuestionCard[] = [];
  for (const row of data ?? []) {
    if (picked.length >= count) break;
    if (ledger.questions.includes(row.id)) continue;

    const q = row.question as Record<string, unknown> | null;
    const questionText = typeof q?.question_text === 'string' ? q.question_text : null;
    const correctAnswer = typeof q?.correct_answer === 'string' ? q.correct_answer : null;
    const wrongChoices = Array.isArray(q?.wrong_choices)
      ? (q!.wrong_choices as unknown[]).filter((c): c is string => typeof c === 'string')
      : [];

    // The card template is built for exactly 4 options.
    if (!questionText || !correctAnswer || wrongChoices.length !== 3) continue;

    const subject = (row.subject_name ?? '').trim().toLowerCase();
    if (subject && seenSubjects.has(subject)) continue;

    // Same answer twice in a batch reads as a repeat even when the wording differs.
    const answerKey = correctAnswer.trim().toLowerCase();
    if (seenAnswers.has(answerKey)) continue;

    // Catches near-duplicate phrasings of the same fact.
    const signature = questionText
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, '')
      .split(/\s+/)
      .filter((w) => w.length > 3)
      .slice(0, 6)
      .join(' ');
    if (seenSignatures.has(signature)) continue;

    if (subject) seenSubjects.add(subject);
    seenAnswers.add(answerKey);
    seenSignatures.add(signature);

    const shown = row.times_shown ?? 0;
    const solveRate =
      shown >= MIN_PLAYS_FOR_SOLVE_RATE ? (row.times_correct ?? 0) / shown : null;

    picked.push({
      id: row.id,
      category: row.category,
      difficulty: row.difficulty ?? 'MEDIUM',
      questionText,
      correctAnswer,
      wrongChoices,
      explanation: typeof q?.explanation === 'string' ? q.explanation : null,
      solveRate,
    });
  }

  return picked;
}

interface RawLogo {
  team_name: string;
  slug: string;
  real_image_url: string;
  image_url: string;
  hard_image_url: string;
  difficulty?: string;
  league?: string;
  country?: string;
  team_popularity?: number;
  league_popularity?: number;
}

/**
 * The crest set mixes clubs with competition marks, tournament editions and
 * national teams. The card asks "Which CLUB is this?", so anything that isn't a
 * club has to go. (National teams are good content but need their own headline —
 * worth adding as a separate variant rather than mislabelling them here.)
 */
function isClub(logo: RawLogo): boolean {
  const name = logo.team_name;
  if (/national team/i.test(name)) return false;
  if (/^(uefa|fifa|concacaf|conmebol|afc|caf)\b/i.test(name)) return false;
  if (/\b(cup|trophy|supercup|super\s?cup|playoffs?)\b/i.test(name)) return false;
  if (/\b(league|liga|serie|bundesliga|eredivisie|championship|division|conference)\b/i.test(name))
    return false;
  if (/edition/i.test(logo.league ?? '')) return false;
  // Some buckets repeat the competition's own name as a "team".
  if (logo.league && logo.league.toLowerCase() === name.toLowerCase()) return false;
  return true;
}

/**
 * `tier` chooses which erasure to show: 'easy' is the lightly-obscured crest
 * (best for a cold audience), 'hard' the heavily-eroded one.
 */
export function pickLogos(count: number, tier: 'easy' | 'hard' = 'easy'): LogoCard[] {
  const ledger = readLedger();
  const jsonPath = path.join(__dirname, '..', '..', '..', 'footy-logos.json');
  const byCompetition = JSON.parse(fs.readFileSync(jsonPath, 'utf8')).by_competition as Record<
    string,
    RawLogo[]
  >;

  // Each bucket also contains the competition's OWN crest (slug === bucket key),
  // and there are tournament-edition marks. "Which club is this?" must not show
  // either, so drop them and de-duplicate clubs listed under two competitions.
  const bySlug = new Map<string, RawLogo>();
  for (const [competitionKey, list] of Object.entries(byCompetition)) {
    for (const logo of list) {
      if (logo.slug === competitionKey) continue;
      if (!isClub(logo)) continue;
      if (!bySlug.has(logo.slug)) bySlug.set(logo.slug, logo);
    }
  }

  // team_popularity is a normalised RANK: 0 is the most recognisable club,
  // 1 the least. Ascending order puts Man United / Real Madrid first — a crest
  // nobody recognises gets no comments.
  const ranked = [...bySlug.values()]
    .filter((l) => !ledger.logos.includes(l.slug))
    .filter((l) => l.real_image_url && (tier === 'hard' ? l.hard_image_url : l.image_url))
    .sort(
      (a, b) =>
        (a.team_popularity ?? 1) - (b.team_popularity ?? 1) ||
        (a.league_popularity ?? 1) - (b.league_popularity ?? 1),
    );

  return ranked.slice(0, count).map((l) => ({
    slug: l.slug,
    teamName: l.team_name,
    league: l.league ?? '',
    country: l.country,
    obscuredUrl: tier === 'hard' ? l.hard_image_url : l.image_url,
    realUrl: l.real_image_url,
  }));
}
