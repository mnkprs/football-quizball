import { Injectable } from '@nestjs/common';
import { GeneratedQuestion, Top5Entry } from '../question.types';
import type { ValidationResult } from '../../common/interfaces/validation.interface';

export type { ValidationResult };

/**
 * Validates question quality before inserting into the pool.
 * Catches LLM output bugs and malformed data.
 */
@Injectable()
export class QuestionValidator {
  private readonly MAX_QUESTION_LENGTH = 500;
  private readonly MAX_ANSWER_LENGTH = 300;
  private readonly MAX_PLAYABLE_ANSWER_LENGTH = 60;
  private readonly SCORE_REGEX = /^\d{1,2}-\d{1,2}$/;

  /**
   * Detects LLM hallucination patterns where the model generates a question about
   * a fictitious event and then says "this didn't happen" in the answer.
   */
  private readonly HALLUCINATION_PATTERNS = [
    /^No\s+(prominent|Italian|German|French|English|Spanish|Brazilian|Dutch|Argentine|Portuguese|manager|player|football|high-profile|credible|definitive|specific|club)/i,
    /premise.*(incorrect|wrong|false)/i,
    /^(Yes|No),?\s+.{50,}/i,
    /\bdid\s+not\s+(depart|happen|occur|take\s+place|announce|officially)\b/i,
    /\bhas\s+not\s+(officially|actually|been\s+confirmed)\b/i,
  ];

  validate(question: GeneratedQuestion): ValidationResult {
    if (!question.question_text?.trim()) {
      return { valid: false, reason: 'question_text is empty' };
    }
    if (!question.correct_answer?.trim()) {
      return { valid: false, reason: 'correct_answer is empty' };
    }
    if (!question.id?.trim()) {
      return { valid: false, reason: 'id is missing' };
    }
    if (question.question_text.length > this.MAX_QUESTION_LENGTH) {
      return { valid: false, reason: `question_text too long (${question.question_text.length})` };
    }
    if (question.correct_answer.length > this.MAX_ANSWER_LENGTH) {
      return { valid: false, reason: `correct_answer too long (${question.correct_answer.length})` };
    }

    // Reject hallucinated questions (LLM said "this didn't happen" as the answer)
    const answer = question.correct_answer.trim();
    for (const pattern of this.HALLUCINATION_PATTERNS) {
      if (pattern.test(answer)) {
        return { valid: false, reason: `correct_answer matches hallucination pattern: "${answer.slice(0, 60)}..."` };
      }
    }

    // Reject answers too long to be playable (>60 chars), except TOP_5 which uses comma-separated names
    if (question.category !== 'TOP_5' && answer.length > this.MAX_PLAYABLE_ANSWER_LENGTH) {
      return { valid: false, reason: `correct_answer too long to be playable (${answer.length} chars): "${answer.slice(0, 60)}..."` };
    }

    // Reject choices that repeat the correct answer or each other (two tiles, same text)
    if (Array.isArray(question.wrong_choices) && question.wrong_choices.length > 0) {
      const normChoices = question.wrong_choices
        .filter((choice): choice is string => typeof choice === 'string')
        // NFC: a precomposed and a decomposed "é" render identically but compare unequal
        .map((choice) => choice.trim().toLowerCase().normalize('NFC'));
      if (normChoices.includes(answer.toLowerCase().normalize('NFC'))) {
        return { valid: false, reason: 'correct_answer appears in wrong_choices' };
      }
      if (new Set(normChoices).size !== normChoices.length) {
        return { valid: false, reason: 'wrong_choices contain a repeated choice' };
      }
    }

    if (question.fifty_fifty_applicable && typeof question.fifty_fifty_hint === 'string' && question.fifty_fifty_hint.trim()) {
      const normCorrect = question.correct_answer.trim().toLowerCase();
      const normHint = question.fifty_fifty_hint.trim().toLowerCase();
      if (normCorrect === normHint) {
        return { valid: false, reason: 'fifty_fifty_hint equals correct_answer' };
      }
      // MC-4-shaped questions (non-empty wrong_choices): the hint is served
      // as the lifeline decoy, so it must be a real wrong_choices entry or
      // the two-option view shows a value the normal four-option view never
      // does (production regression, question_pool bf80aa64-2c3e-445d-9277-
      // 9be76359cf6b — hint "6" for wrong_choices ["3","4","2"]).
      if (Array.isArray(question.wrong_choices) && question.wrong_choices.length > 0) {
        const hintInWrongChoices = question.wrong_choices.some(
          (choice) => typeof choice === 'string' && choice.trim().toLowerCase() === normHint,
        );
        if (!hintInWrongChoices) {
          return { valid: false, reason: 'fifty_fifty_hint is not one of wrong_choices' };
        }
      }
    }

    const answerInQuestion = this.answerAppearsInQuestion(question);
    if (answerInQuestion) {
      return {
        valid: false,
        reason: 'question_text contains the correct_answer (answer leaked in question)',
      };
    }

    const multiAnswer = this.rejectsMultiAnswerQuestion(question);
    if (multiAnswer) {
      return { valid: false, reason: multiAnswer };
    }

    switch (question.category) {
      case 'HIGHER_OR_LOWER':
        return this.validateHigherOrLower(question);
      case 'GUESS_SCORE':
        return this.validateGuessScore(question);
      case 'TOP_5':
        return this.validateTop5(question);
      default:
        return { valid: true };
    }
  }

  /**
   * Rejects questions that ask for multiple answers (e.g. "which two cities") when the category
   * expects a single answer. TOP_5 explicitly allows multiple; others do not.
   */
  private rejectsMultiAnswerQuestion(question: GeneratedQuestion): string | null {
    if (question.category === 'TOP_5') return null;

    const q = question.question_text.trim().toLowerCase();
    const a = question.correct_answer.trim();

    const asksForMultiple =
      /\b(which|what|name|list|identify)\s+(two|both|the\s+two|2)\b/i.test(q) ||
      /\b(two|both)\s+(?:of\s+)?(?:the\s+)?(?:cities?|countries?|teams?|players?|answers?)\b/i.test(q);

    const hasMultipleParts =
      /\s+and\s+/i.test(a) || /\s*,\s*/.test(a) || /\s*&\s*/.test(a);

    if (asksForMultiple && hasMultipleParts) {
      return 'question asks for multiple answers but category expects a single answer';
    }
    return null;
  }

  /**
   * Returns true if the correct answer appears in the question text (invalid — gives away the answer).
   * Handles GUESS_SCORE variants (7-1, 7 - 1, 7:1) and skips HIGHER_OR_LOWER (both options appear by design).
   */
  private answerAppearsInQuestion(question: GeneratedQuestion): boolean {
    const q = question.question_text.trim().toLowerCase();
    const a = question.correct_answer.trim().toLowerCase();

    if (question.category === 'HIGHER_OR_LOWER') {
      return false;
    }

    if (question.category === 'GUESS_SCORE') {
      const scoreMatch = a.match(/^(\d{1,2})-(\d{1,2})$/);
      if (scoreMatch) {
        const [, x, y] = scoreMatch;
        const patterns = [`${x}-${y}`, `${x} - ${y}`, `${x} – ${y}`, `${x}:${y}`];
        return patterns.some((p) => q.includes(p));
      }
    }

    if (a.length < 2) return false;
    return q.includes(a);
  }

  private validateHigherOrLower(q: GeneratedQuestion): ValidationResult {
    const ans = q.correct_answer.trim().toLowerCase();
    if (ans !== 'higher' && ans !== 'lower') {
      return { valid: false, reason: `HIGHER_OR_LOWER answer must be "higher" or "lower", got "${ans}"` };
    }
    return { valid: true };
  }

  private validateGuessScore(q: GeneratedQuestion): ValidationResult {
    const ans = q.correct_answer.trim().replace(/\s/g, '');
    if (!this.SCORE_REGEX.test(ans)) {
      return { valid: false, reason: `GUESS_SCORE answer must be "X-Y" format, got "${q.correct_answer}"` };
    }
    return { valid: true };
  }

  private validateTop5(q: GeneratedQuestion): ValidationResult {
    const top5 = q.meta?.top5 as Top5Entry[] | undefined;
    if (!Array.isArray(top5) || top5.length !== 5) {
      return { valid: false, reason: `TOP_5 must have meta.top5 with 5 entries, got ${top5?.length ?? 0}` };
    }
    for (let i = 0; i < top5.length; i++) {
      const entry = top5[i];
      if (!entry || typeof entry !== 'object' || !entry.name?.trim()) {
        return { valid: false, reason: `TOP_5 entry ${i + 1} missing name` };
      }
    }
    const expectedNames = top5.map((e) => e.name.trim().toLowerCase());
    const actualNames = q.correct_answer
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (expectedNames.length !== actualNames.length) {
      return { valid: false, reason: 'TOP_5 correct_answer count does not match meta.top5' };
    }
    const match = expectedNames.every((exp, i) => exp === actualNames[i]);
    if (!match) {
      return { valid: false, reason: 'TOP_5 correct_answer does not match meta.top5 names' };
    }
    return { valid: true };
  }
}
