import { Injectable, Logger } from '@nestjs/common';
import * as Levenshtein from 'fast-levenshtein';
import { GeneratedQuestion, Top5Entry } from '../question.types';
import { LlmService } from '../../llm/llm.service';

const JUDGE_MIN_SCORE = 0.4;
const JUDGE_MAX_SCORE = 0.75;
const JUDGE_TIMEOUT_MS = 3500;

/** Categories where deterministic rules are sufficient — skip LLM judge. */
const SKIP_JUDGE_CATEGORIES = new Set([
  'HIGHER_OR_LOWER',
  'GUESS_SCORE',
  'PLAYER_ID',
  'TOP_5',
  'LOGO_QUIZ',
]);

@Injectable()
export class AnswerValidator {
  private readonly logger = new Logger(AnswerValidator.name);

  constructor(private readonly llmService: LlmService) {}

  validate(question: GeneratedQuestion, submittedAnswer: string): boolean {
    switch (question.category) {
      case 'HIGHER_OR_LOWER':
        return this.validateHigherOrLower(
          question.correct_answer,
          submittedAnswer,
        );
      case 'GUESS_SCORE':
        return this.validateScore(question.correct_answer, submittedAnswer);
      case 'PLAYER_ID':
        return this.validatePlayerName(
          question.correct_answer,
          submittedAnswer,
        );
      case 'CLUB_COMBO':
        return this.validateClubCombo(question, submittedAnswer);
      default:
        return this.validateFuzzy(question.correct_answer, submittedAnswer);
    }
  }

  private normalize(str: string): string {
    return str
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // Remove accents
      .replace(/[^a-z0-9\s]/g, '')
      .trim()
      .replace(/\s+/g, ' ');
  }

  /**
   * A normalized string that is nothing but digits and spaces ("5", "1993",
   * "71" from "7-1", "4 4 2" from "4-4-2"). Numeric answers are matched by
   * value, never by fuzzy proximity \u2014 every digit is within edit distance 1
   * of every other digit.
   */
  private isNumericAnswer(normal: string): boolean {
    return /\d/.test(normal) && /^[\d\s]+$/.test(normal);
  }

  /** Canonical digit string: spaces removed, leading zeros dropped. */
  private canonicalNumeric(normal: string): string {
    return normal.replace(/\s+/g, '').replace(/^0+(?=\d)/, '');
  }

  /**
   * Single-answer fuzzy validation. Delegates to the unified tier scorer so
   * default-category questions (HISTORY, GEOGRAPHY, GENERAL_KNOWLEDGE, etc.)
   * apply the same matching rules as TOP_5 and PLAYER_ID. See
   * `scoreCandidate` for the full tier table.
   */
  private validateFuzzy(correct: string, submitted: string): boolean {
    return this.scoreCandidate(correct, this.normalize(submitted)) !== Infinity;
  }

  /**
   * PLAYER_ID validation. Same tier engine as `validateFuzzy` and
   * `matchTop5Entry` so a name typed for a single-answer question and the
   * same name typed in a TOP_5 cell always resolve consistently.
   *
   * Behavior tightening from the unification: short last names (≤4 chars)
   * no longer match via fuzzy (e.g. "Lo" no longer matches "Mo Li"). The
   * prior implementation had no length guard on the final lastName fuzzy
   * check, which permitted false positives.
   */
  private validatePlayerName(correct: string, submitted: string): boolean {
    return this.scoreCandidate(correct, this.normalize(submitted)) !== Infinity;
  }

  /**
   * CLUB_COMBO: any player on the generated valid_answers list counts as
   * correct — this is a multi-answer category by design (any of the
   * clubs' shared players is a right answer), unlike single-answer
   * categories that fall through to `validateFuzzy`.
   */
  private validateClubCombo(
    question: GeneratedQuestion,
    submitted: string,
  ): boolean {
    const candidates = question.valid_answers?.length
      ? question.valid_answers
      : [question.correct_answer];
    const normalSubmitted = this.normalize(submitted);
    return candidates.some(
      (c) => this.scoreCandidate(c, normalSubmitted) !== Infinity,
    );
  }

  private validateScore(correct: string, submitted: string): boolean {
    // Accept "2-1", "2 1", "2:1", "2–1"
    const normalizeScore = (s: string) =>
      s
        .trim()
        .replace(/[\s:–—]/g, '-')
        .replace(/[^0-9-]/g, '');

    return normalizeScore(correct) === normalizeScore(submitted);
  }

  private validateHigherOrLower(correct: string, submitted: string): boolean {
    const norm = submitted.toLowerCase().trim();
    if (correct === 'higher')
      return ['higher', 'high', 'h', 'more', 'up'].includes(norm);
    if (correct === 'lower')
      return ['lower', 'low', 'l', 'less', 'down'].includes(norm);
    return false;
  }

  private isMultiWordPrefixMatch(full: string, submitted: string): boolean {
    const submittedParts = submitted.split(' ');
    if (submittedParts.length < 2) return false;
    if (submitted.length < 6) return false;
    return full.startsWith(`${submitted} `);
  }

  /**
   * Returns fuzzy similarity score 0–1 between correct and submitted answers.
   * Used to decide whether to invoke the LLM judge.
   */
  private fuzzyScore(correct: string, submitted: string): number {
    const a = this.normalize(correct);
    const b = this.normalize(submitted);
    if (a === b) return 1;
    if (!a || !b) return 0;
    const maxLen = Math.max(a.length, b.length);
    const dist = Levenshtein.get(a, b);
    return 1 - dist / maxLen;
  }

  /** Calls LLM to judge if submitted is an acceptable alternative for correct. Times out after JUDGE_TIMEOUT_MS. */
  private validateWithJudge(
    question: GeneratedQuestion,
    correct: string,
    submitted: string,
  ): Promise<boolean> {
    const systemPrompt =
      'You are an answer validation judge for a football quiz. Reply with only "yes" or "no".';
    const userPrompt = `Question: ${question.question_text}\nCorrect answer: ${correct}\nUser submitted: ${submitted}\nIs the submitted answer an acceptable alternative for the correct answer?`;

    const judgePromise = this.llmService
      .generateStructuredJson<{ answer: string }>(
        systemPrompt,
        `${userPrompt}\nReturn JSON: {"answer": "yes"} or {"answer": "no"}`,
        1,
      )
      .then((r) => r.answer?.toLowerCase().trim() === 'yes')
      .catch(() => false);

    const timeoutPromise = new Promise<false>((resolve) =>
      setTimeout(() => resolve(false), JUDGE_TIMEOUT_MS),
    );
    return Promise.race([judgePromise, timeoutPromise]);
  }

  /**
   * Async validate: uses LLM judge for borderline fuzzy matches on text-answer categories.
   * Falls back to synchronous validate if not applicable.
   */
  async validateAsync(
    question: GeneratedQuestion,
    submittedAnswer: string,
  ): Promise<boolean> {
    // Sync result first
    const syncResult = this.validate(question, submittedAnswer);
    if (syncResult) return true;

    // Skip LLM judge for deterministic categories
    if (SKIP_JUDGE_CATEGORIES.has(question.category)) return false;

    // Numeric answers are deterministic in every category — never consult
    // the judge. fuzzyScore below has no numeric guard, so a wrong number
    // ("97" vs "96" scores 0.5) would otherwise land in the judge window.
    if (this.isNumericAnswer(this.normalize(question.correct_answer))) {
      return false;
    }

    // CLUB_COMBO: our valid_answers list is inherently non-exhaustive (an LLM
    // can't enumerate every player who ever crossed two clubs), so a wrong
    // guess may still name a real, unlisted player. Fuzzy-scoring against the
    // single correct_answer (the generic gate below) would reject those
    // outright — a totally different but valid name scores near 0 similarity.
    // Skip the string-similarity gate and ask the judge to check the fact
    // directly instead.
    if (question.category === 'CLUB_COMBO') {
      return this.validateClubComboWithJudge(question, submittedAnswer);
    }

    // Only invoke judge if fuzzy score is in the borderline range
    const score = this.fuzzyScore(question.correct_answer, submittedAnswer);
    if (score < JUDGE_MIN_SCORE || score >= JUDGE_MAX_SCORE) return false;

    this.logger.debug(
      `[validateAsync] Invoking LLM judge (score=${score.toFixed(2)}) for "${submittedAnswer}" vs "${question.correct_answer}"`,
    );
    return this.validateWithJudge(
      question,
      question.correct_answer,
      submittedAnswer,
    );
  }

  /**
   * CLUB_COMBO judge: checks the open-domain fact ("did this player play for
   * both clubs?") instead of comparing against our possibly-incomplete
   * valid_answers list. A cheap shape check on the input avoids spending an
   * LLM call on empty/garbage submissions.
   */
  private validateClubComboWithJudge(
    question: GeneratedQuestion,
    submitted: string,
  ): Promise<boolean> {
    const trimmed = submitted.trim();
    if (
      trimmed.length < 2 ||
      trimmed.length > 60 ||
      !/[a-zA-Z]/.test(trimmed)
    ) {
      return Promise.resolve(false);
    }
    const clubs = question.meta?.clubs as [string, string] | undefined;
    const [clubA, clubB] = clubs ?? [];
    if (!clubA || !clubB) return Promise.resolve(false);

    const systemPrompt =
      'You are a football fact-checking judge. Reply with only "yes" or "no".';
    const userPrompt = `Did the footballer "${trimmed}" play a competitive match for BOTH "${clubA}" AND "${clubB}" at any point in their career (loan spells count)? Answer strictly from real-world facts — say "no" if unsure.`;

    const judgePromise = this.llmService
      .generateStructuredJson<{ answer: string }>(
        systemPrompt,
        `${userPrompt}\nReturn JSON: {"answer": "yes"} or {"answer": "no"}`,
        1,
      )
      .then((r) => r.answer?.toLowerCase().trim() === 'yes')
      .catch(() => false);

    const timeoutPromise = new Promise<false>((resolve) =>
      setTimeout(() => resolve(false), JUDGE_TIMEOUT_MS),
    );
    return Promise.race([judgePromise, timeoutPromise]);
  }

  /**
   * Unified tier scorer used by `validateFuzzy`, `validatePlayerName`, and
   * `matchTop5Entry`. Given a candidate string and a (already-normalized)
   * submitted string, returns the strength of the match. Lower number =
   * stronger match. Returns Infinity for no match.
   *
   * Single source of truth for proximity rules across single-answer and
   * Top-5 question flows.
   *
   * Tier table (low → high specificity loss):
   *   0  exact full name             ("Lionel Messi")
   *   1  exact last word (≥3 chars)  ("Messi", "Milan")
   *   2  exact first word (≥3 chars) ("Inter", "Lionel")
   *   3  exact compound suffix       ("de Bruyne", "van Dijk")
   *   4  multi-word prefix           ("Sir Alex" → "Sir Alex Ferguson")
   *   5  reverse-prefix qualifier    ("AS Roma" → "Roma", "FC Bayern" → "Bayern")
   *   6  fuzzy full name             ("Lionel Mesdi", adaptive Levenshtein)
   *   7  fuzzy compound suffix       ("van Dijck")
   *   8  fuzzy last name (≤1 dist)   ("Mesdi", length > 4)
   *   9  fuzzy first word (≤1 dist)  ("Kevim", length > 4)
   *
   * Adaptive fuzzy threshold for tier 6:
   *   length ≤ 2 → 0 (exact only), length ≤ 6 → 1, length ≤ 12 → 2,
   *   otherwise 3.
   *
   * Numeric candidates ("5", "1993", "7-1") bypass every tier: they match
   * only when the canonical digit strings are equal (spaces removed, leading
   * zeros dropped). Digits are all within edit distance 1 of each other, so
   * any fuzzy tolerance would accept wrong numbers (regression 2026-08-19:
   * correct "5" accepted "6").
   */
  private scoreCandidate(candidate: string, normalSubmitted: string): number {
    const normalFull = this.normalize(candidate);
    if (!normalFull || !normalSubmitted) return Infinity;

    // Numeric answers match by canonical value only ("7-1" ≡ "7 1" ≡ "71",
    // "07" ≡ "7") — the tier-6 adaptive threshold would otherwise accept any
    // near-digit ("6" for "5").
    if (this.isNumericAnswer(normalFull)) {
      return this.isNumericAnswer(normalSubmitted) &&
        this.canonicalNumeric(normalFull) ===
          this.canonicalNumeric(normalSubmitted)
        ? 0
        : Infinity;
    }

    const parts = normalFull.split(' ');
    const lastName = parts[parts.length - 1];
    const firstName = parts[0];

    // Tier 0: exact full name
    if (normalFull === normalSubmitted) return 0;

    // Tier 1: exact last word
    if (lastName === normalSubmitted && lastName.length >= 3) return 1;

    // Tier 2: exact first word
    if (firstName === normalSubmitted && firstName.length >= 3) return 2;

    // Tier 3: exact compound suffix (multi-part names)
    if (parts.length >= 3) {
      for (let start = 1; start < parts.length; start++) {
        const suffix = parts.slice(start).join(' ');
        if (suffix.length >= 4 && suffix === normalSubmitted) return 3;
      }
    }

    // Tier 4: safe multi-word prefix
    if (this.isMultiWordPrefixMatch(normalFull, normalSubmitted)) return 4;

    // Tier 5: reverse-prefix — submitted adds qualifier words around candidate.
    // Examples: "AS Roma" → "Roma", "FC Bayern Munich" → "Bayern",
    // "Real Madrid CF" → "Real Madrid". Guards: candidate appears as a
    // whole-word-bounded substring; ≤2 extra words; avg extra-char length ≤4.
    const submittedParts = normalSubmitted.split(' ');
    if (submittedParts.length > parts.length && normalFull.length >= 3) {
      const paddedSubmitted = ` ${normalSubmitted} `;
      const paddedFull = ` ${normalFull} `;
      if (paddedSubmitted.includes(paddedFull)) {
        const extraWords = submittedParts.length - parts.length;
        const extraChars =
          normalSubmitted.length - normalFull.length - extraWords;
        if (extraWords <= 2 && extraChars / Math.max(1, extraWords) <= 4)
          return 5;
      }
    }

    // Tier 6: fuzzy full name (adaptive Levenshtein threshold; ≤2-char
    // answers get no tolerance — a 1-char edit there is a different answer)
    const fullDist = Levenshtein.get(normalFull, normalSubmitted);
    const fullThreshold =
      normalFull.length <= 2
        ? 0
        : normalFull.length <= 6
          ? 1
          : normalFull.length <= 12
            ? 2
            : 3;
    if (fullDist <= fullThreshold) return 6;

    // Tier 7: fuzzy compound suffix
    if (parts.length >= 3) {
      for (let start = 1; start < parts.length; start++) {
        const suffix = parts.slice(start).join(' ');
        if (suffix.length >= 6 && Levenshtein.get(suffix, normalSubmitted) <= 1)
          return 7;
      }
    }

    // Tier 8: fuzzy last name (≤1 dist, length > 4)
    if (lastName.length > 4 && Levenshtein.get(lastName, normalSubmitted) <= 1)
      return 8;

    // Tier 9: fuzzy first word (≤1 dist, length > 4)
    if (
      firstName.length > 4 &&
      Levenshtein.get(firstName, normalSubmitted) <= 1
    )
      return 9;

    return Infinity;
  }

  /** Delegates to `scoreCandidate` so Top-5 entries score on the same engine. */
  private scoreTop5Entry(entry: Top5Entry, normalSubmitted: string): number {
    return this.scoreCandidate(entry.name, normalSubmitted);
  }

  /**
   * Try to match a submitted string against a list of Top5 entries.
   * Returns the 0-based index of the best-scoring match, or -1 if none match.
   *
   * If `filledSlots` is provided, the matcher first considers only UNFILLED
   * entries. If no unfilled entry matches, it falls back to filled entries so
   * the caller can still detect "you guessed something already on the board"
   * (treated as a no-op) versus "totally wrong" (counts as a wrong guess).
   *
   * This two-pass design fixes the "Inter Milan blocks AC Milan" caveat:
   * the second `milan` skips Inter (filled) and resolves to AC Milan.
   *
   * Tie-break across entries at the same tier: first occurrence wins. This
   * preserves prior behavior for genuinely ambiguous inputs (e.g. two players
   * sharing a surname).
   */
  matchTop5Entry(
    entries: Top5Entry[],
    submitted: string,
    filledSlots?: ReadonlyArray<Top5Entry | null>,
  ): number {
    const normalSubmitted = this.normalize(submitted);
    if (!normalSubmitted) return -1;

    const isFilled = (i: number) => Boolean(filledSlots?.[i]);

    const pickBest = (predicate: (i: number) => boolean): number => {
      let bestTier = Infinity;
      let bestIndex = -1;
      for (let i = 0; i < entries.length; i++) {
        if (!predicate(i)) continue;
        const tier = this.scoreTop5Entry(entries[i], normalSubmitted);
        if (tier < bestTier) {
          bestTier = tier;
          bestIndex = i;
        }
      }
      return bestIndex;
    };

    // Pass 1: unfilled entries only (lets the user keep guessing remaining slots).
    const unfilledMatch = pickBest((i) => !isFilled(i));
    if (unfilledMatch !== -1) return unfilledMatch;

    // Pass 2: filled entries (so caller's "already filled" no-op path still triggers).
    if (filledSlots) {
      return pickBest((i) => isFilled(i));
    }

    return -1;
  }
}
