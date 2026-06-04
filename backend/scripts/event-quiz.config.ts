/* eslint-disable no-useless-escape */
/**
 * TEMPORARY-EVENT-QUIZ generation registry.
 *
 * One entry per event (UCL 2026, Mundial 2026, …). `generate-event-quiz.ts`
 * reads an entry by key, runs the web-search-grounded LLM over its themes, and
 * writes the validated set to frontend/public/<outputKey>-questions.json.
 *
 * Adding an event = add an entry here (anchor facts in the system prompt +
 * themes) and run `npm run event-quiz:generate <key>`. Removing one = delete its
 * entry + its dataset file.
 */

export interface EventTheme {
  /** Short label for logs. */
  key: string;
  /** What this batch should focus on. */
  focus: string;
  /** Relative share of the target count. */
  weight: number;
}

export interface EventGenConfig {
  /** Output filename base → frontend/public/<outputKey>-questions.json. */
  outputKey: string;
  /** Question id prefix, e.g. 'ucl26' → ids like ucl26-001. */
  idPrefix: string;
  /** Default number of questions to target when no count arg is given. */
  defaultTarget: number;
  /**
   * System prompt — embeds the season's ANCHOR FACTS (so a search miss can't
   * flip the headline result) plus the non-negotiable MCQ + Google-Search rules.
   */
  systemPrompt: string;
  /** Thematic batches the generator iterates over. */
  themes: EventTheme[];
}

const UCL_2026_SYSTEM_PROMPT = `You are a meticulous football historian writing multiple-choice trivia about the 2025-26 UEFA Champions League — the season whose final was played on 30 May 2026 at the Puskás Aréna in Budapest, where Paris Saint-Germain beat Arsenal 4-3 on penalties after a 1-1 draw, retaining the trophy (PSG's second straight title).

NON-NEGOTIABLE RULES:
- Use Google Search to CONFIRM every fact about this specific 2025-26 season. Your own memory is unreliable for events after your training cutoff — verify against authoritative sources (uefa.com; Wikipedia "2025-26 UEFA Champions League" and "2026 UEFA Champions League final"; ESPN).
- Every question must be specific to the 2025-26 season (NOT answerable for other seasons) and have ONE unambiguous, source-confirmed answer.
- Exactly 4 options; exactly one correct. The "correct_answer" field MUST be copied byte-for-byte from one of the 4 "options". The 3 distractors must be the SAME type as the answer (club vs club, player vs player, number vs number, city vs city) and plausible but clearly wrong.
- Keep "question_text" concise. "explanation" is ONE factual sentence.
- "difficulty" is "EASY" (headline facts a casual fan knows), "MEDIUM", or "HARD" (deep detail).
- If you cannot verify a fact, DO NOT invent a question about it. Certainty over quantity.
- Output ONLY a JSON object, no prose and no markdown fences:
  {"questions":[{"question_text":"...","options":["..","..","..",".."],"correct_answer":"..","explanation":"..","difficulty":"EASY"}]}`;

const UCL_2026_THEMES: EventTheme[] = [
  {
    key: 'final',
    weight: 1.2,
    focus:
      'the final itself — result, the 4-3 penalty shootout, both finalists, goalscorers and minutes (Arsenal opener, PSG equaliser), venue, date, and PSG retaining the title (back-to-back).',
  },
  {
    key: 'knockouts',
    weight: 1.2,
    focus:
      'the knockout bracket — who PSG and Arsenal beat in the semi-finals and quarter-finals, the round of 16, and notable knockout scorelines en route to Budapest.',
  },
  {
    key: 'leaguephase',
    weight: 1,
    focus:
      'the 36-team Swiss-model league phase — which club finished top of the 36-team table, who qualified directly vs via play-offs, and any surprise eliminations of big clubs.',
  },
  {
    key: 'scorers',
    weight: 1,
    focus:
      "goals and individual stats — the season's top scorer(s) and their tally, top assists, hat-tricks, and scoring records.",
  },
  {
    key: 'awards-people',
    weight: 0.8,
    focus:
      "managers (PSG's and Arsenal's), the final's man of the match, UEFA awards / player of the season, and standout individual performers.",
  },
  {
    key: 'records-misc',
    weight: 0.8,
    focus:
      'records and milestones — PSG joining the short list of back-to-back winners, any first-ever runs to the final/semis, the host city and stadium, and the competition format.',
  },
];

export const EVENTS: Record<string, EventGenConfig> = {
  ucl2026: {
    outputKey: 'ucl2026',
    idPrefix: 'ucl26',
    defaultTarget: 70,
    systemPrompt: UCL_2026_SYSTEM_PROMPT,
    themes: UCL_2026_THEMES,
  },
  // Add future events here, e.g.:
  // mundial2026: { outputKey: 'mundial2026', idPrefix: 'wc26', defaultTarget: 80,
  //   systemPrompt: '…anchor facts + rules…', themes: [ … ] },
};
