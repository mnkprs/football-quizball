/**
 * Resolves the wrong-answer decoy to pair with `correct_answer` for the
 * once-per-game "50/50 lifeline" (`GameService.useLifeline` /
 * `OnlineGameService.useLifeline`).
 *
 * The stored `fifty_fifty_hint` is LLM-generated at question-creation time
 * and is not guaranteed to satisfy the serving invariant: for MC-4-shaped
 * questions (a non-empty `wrong_choices`, produced by the GEOGRAPHY/GOSSIP/
 * HISTORY/PLAYER_ID generators) the hint MUST be one of `wrong_choices`, so
 * the two-option lifeline view never shows a value absent from the normal
 * four-option view. Production regression: question_pool row
 * bf80aa64-2c3e-445d-9277-9be76359cf6b has correct_answer "5",
 * wrong_choices ["3","4","2"], fifty_fifty_hint "6" — "6" never appears in
 * the normal MC-4 view, so a lifeline-user who saw {"5","6"} could not have
 * derived "6" from the choices everyone else sees.
 *
 * For free-text-shaped questions with no `wrong_choices` (e.g. GUESS_SCORE,
 * whose decoy is a synthesized alternative score), the hint only needs to
 * differ from `correct_answer` — `QuestionValidator` already enforces that
 * at generation time, so no membership check applies here.
 *
 * Falls back deterministically (first valid `wrong_choices` entry — never
 * random) when the stored hint violates the invariant. Returns null when no
 * valid decoy can be produced at all (nothing to fall back to).
 */
export function resolveFiftyFiftyDecoy(question: {
  correct_answer: string;
  fifty_fifty_hint: string | null;
  wrong_choices?: string[];
}): string | null {
  const normCorrect = (question.correct_answer ?? '').trim().toLowerCase();
  const wrongChoices = (question.wrong_choices ?? []).filter(
    (w): w is string => typeof w === 'string' && w.trim().length > 0,
  );

  const hint = question.fifty_fifty_hint?.trim();
  const normHint = hint?.toLowerCase();
  const hintValid =
    !!hint &&
    normHint !== normCorrect &&
    (wrongChoices.length === 0 ||
      wrongChoices.some((w) => w.trim().toLowerCase() === normHint));
  if (hintValid) return hint;

  const fallback = wrongChoices.find(
    (w) => w.trim().toLowerCase() !== normCorrect,
  );
  return fallback ? fallback.trim() : null;
}
