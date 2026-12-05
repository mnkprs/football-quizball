/**
 * Second-stage rules for near-duplicate detection.
 *
 * The pgvector search (`find_near_duplicate_candidates`) only proposes
 * candidates: cosine similarity measures topical closeness, not factual
 * identity. "Who won the 2010 World Cup?" and "Who won the 2014 World Cup?"
 * sit at ~0.97 similarity and are different questions — and the answers
 * can't settle it either (the same club can win in two different years,
 * while "Monaco" vs "AS Monaco" is one answer written two ways).
 *
 * So a vector match is confirmed in two steps:
 *   1. `hasYearConflict` — deterministic veto when the two texts name
 *      different years/seasons. No model call.
 *   2. An LLM yes/no verdict (prompt below) on whatever survives.
 *
 * Deliberately NOT used as vetoes (measured on the live pool, 2026-12):
 *   - other numbers in the text: HIGHER_OR_LOWER re-asks the same stat with a
 *     different anchor ("150 goals… higher or lower?" vs "200 goals…"), so a
 *     differing number there is usually the SAME question;
 *   - classifier taxonomy (subject_id / concept_id): on near-identical pairs
 *     those disagree 35% / 73% of the time, so they would wave real
 *     duplicates through.
 * Both are left to the LLM verdict.
 */

/** One pool row proposed by the vector search as a possible duplicate. */
export interface NearDuplicateMatch {
  id: string;
  similarity: number;
  question_text: string | null;
  correct_answer: string | null;
}

type YearToken =
  | { kind: 'year'; year: number }
  | { kind: 'season'; start: number };

const MIN_YEAR = 1850;
const MAX_YEAR = 2099;

const isYear = (n: number): boolean => n >= MIN_YEAR && n <= MAX_YEAR;

/** '94 → 1994, '06 → 2006. Football history starts well after 1930. */
const expandTwoDigitYear = (n: number): number =>
  n >= 30 ? 1900 + n : 2000 + n;

// 2022-23, 2022/23, 2022–23, 2022-2023. The digit guards keep it from biting
// into longer numbers.
const SEASON_RE = /(?<!\d)(\d{4})\s?[-/–]\s?(\d{4}|\d{2})(?!\d)/g;
const FULL_YEAR_RE = /(?<!\d)(\d{4})(?!\d)/g;
// "USA '94", "Euro 96" — the two shorthand forms that actually show up.
const SHORT_YEAR_RE = /(?:['’]|\beuro\s?)(\d{2})(?!\d)/gi;

/**
 * Pulls the years and seasons a question names. A season ("2022-23") is one
 * token, not two years, so consecutive seasons stay distinguishable.
 */
export function extractYearTokens(
  text: string | null | undefined,
): YearToken[] {
  if (!text) return [];
  const tokens: YearToken[] = [];

  let rest = text.replace(SEASON_RE, (whole, a: string, b: string) => {
    const start = Number(a);
    const end =
      b.length === 2 ? Math.floor(start / 100) * 100 + Number(b) : Number(b);
    // 1999-00 wraps the century.
    const wrapped = b.length === 2 && end < start ? end + 100 : end;
    if (isYear(start) && wrapped === start + 1) {
      tokens.push({ kind: 'season', start });
      return ' ';
    }
    // A range such as "1998-2002" is two separate years — leave it for the
    // plain-year pass below.
    return whole.replace(/[-/–]/, ' ');
  });

  rest = rest.replace(FULL_YEAR_RE, (whole, y: string) => {
    const year = Number(y);
    if (!isYear(year)) return whole;
    tokens.push({ kind: 'year', year });
    return ' ';
  });

  for (const m of rest.matchAll(SHORT_YEAR_RE)) {
    tokens.push({ kind: 'year', year: expandTwoDigitYear(Number(m[1])) });
  }

  return tokens;
}

function sameTime(a: YearToken, b: YearToken): boolean {
  if (a.kind === 'season' && b.kind === 'season') return a.start === b.start;
  if (a.kind === 'year' && b.kind === 'year') return a.year === b.year;
  // "the 1993-94 season" and "in 1994" can be the same event.
  const season =
    a.kind === 'season' ? a : (b as { kind: 'season'; start: number });
  const year = a.kind === 'year' ? a : (b as { kind: 'year'; year: number });
  return year.year === season.start || year.year === season.start + 1;
}

/**
 * True when the two texts name different years/seasons: each side mentions
 * one the other does not. A missing year is never a conflict ("Who won the
 * 2010 World Cup?" vs "Which nation lifted the trophy in South Africa?"),
 * and neither is one side merely adding an extra year.
 */
export function hasYearConflict(
  textA: string | null | undefined,
  textB: string | null | undefined,
): boolean {
  const a = extractYearTokens(textA);
  const b = extractYearTokens(textB);
  if (a.length === 0 || b.length === 0) return false;
  const aHasUnmatched = a.some((x) => !b.some((y) => sameTime(x, y)));
  const bHasUnmatched = b.some((y) => !a.some((x) => sameTime(x, y)));
  return aHasUnmatched && bHasUnmatched;
}

export interface NearDuplicateVerdict {
  same_question: boolean;
  reason: string;
}

export const NEAR_DUPLICATE_JUDGE_SYSTEM_PROMPT = `You are a strict quiz-question deduplication judge.

You are given two football quiz questions with similar wording. Decide if they are essentially the SAME QUESTION (i.e. a player who has seen one would feel they had already seen the other).

They are the SAME QUESTION when:
- They ask about the same event/entity/fact, even if worded differently
- The answers are the same fact written differently ("Monaco" vs "AS Monaco")
- They are higher-or-lower questions about the same statistic of the same player or club, even when the number shown differs

They are DIFFERENT QUESTIONS when:
- They reference different years, seasons, matches, competitions or entities (even if the answer happens to coincide)
- They ask about different statistics of the same player (goals vs appearances, one league vs all competitions)
- One asks about a club and the other about a national team
- The wording is a shared template and the answers are different people or teams

Respond with JSON only: {"same_question": boolean, "reason": "one short sentence"}.`;

export function buildNearDuplicateJudgePrompt(
  a: { question_text: string; correct_answer?: string | null },
  b: { question_text: string; correct_answer?: string | null },
): string {
  return `Question A: "${a.question_text}"
Answer A: "${a.correct_answer ?? ''}"

Question B: "${b.question_text}"
Answer B: "${b.correct_answer ?? ''}"

Are these the same question?`;
}
