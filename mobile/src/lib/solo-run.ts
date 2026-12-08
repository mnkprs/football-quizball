import type { SoloAnswerResult, SoloDifficulty, SoloQuestion, SoloRunEndResult } from '@/api/solo';

/** The server rejects an answer sent sooner than this after the question was served (MIN_THINK_MS in the backend). */
export const MIN_THINK_MS: Record<SoloDifficulty, number> = { EASY: 800, MEDIUM: 1000, HARD: 1200 };
/** Wait before resending an answer the server called too fast. */
const RESEND_MS = 300;

/** Each phase that talks to the server has one request; the screen sends it when the phase starts. */
export type Phase =
  | { name: 'starting' }
  | { name: 'loading' }
  /** `removed`: the two wrong options a 50/50 took away (empty until one is used on this question). */
  | { name: 'question'; question: SoloQuestion; shownAt: number; removed: string[] }
  | { name: 'submitting'; question: SoloQuestion; shownAt: number; removed: string[]; choice: string; resend: boolean }
  | { name: 'feedback'; question: SoloQuestion; removed: string[]; choice: string; result: SoloAnswerResult }
  | { name: 'empty' }
  | { name: 'ending' }
  /** `end` is null when the server had already closed the run. */
  | { name: 'result'; end: SoloRunEndResult | null }
  | { name: 'failed'; message: string; retry: Phase };

export type RunState = {
  sessionId: string | null;
  score: number;
  answered: number;
  correct: number;
  /** When the start reply arrived (ms): the ledger's daily reward for this run is written after it. */
  startedAt: number;
  /** A 2x is armed: the next correct answer scores double. It can carry over from an earlier run. */
  double: boolean;
  phase: Phase;
};

export type RunAction =
  | { type: 'started'; sessionId: string; doubleArmed: boolean; at: number }
  | { type: 'question'; question: SoloQuestion; at: number }
  /** An option verbatim, or 'TIMEOUT'. */
  | { type: 'choose'; choice: string }
  | { type: 'answered'; result: SoloAnswerResult }
  /** A 50/50 reply. It only counts while its question is still open. */
  | { type: 'removed'; questionId: string; removed: string[] }
  /** A 2x reply: armed. The server's arm is run-level, so it counts in any phase of the run it was used in. */
  | { type: 'doubled'; sessionId: string }
  | { type: 'next' }
  /** No question can be drawn right now (503 no_mcq_questions_available). */
  | { type: 'empty' }
  | { type: 'end' }
  | { type: 'ended'; end: SoloRunEndResult | null }
  | { type: 'failed'; message: string }
  | { type: 'retry' }
  | { type: 'restart' };

export const initialRun: RunState = {
  sessionId: null,
  score: 0,
  answered: 0,
  correct: 0,
  startedAt: 0,
  double: false,
  phase: { name: 'starting' },
};

const asking = (phase: Phase, questionId: string): phase is Extract<Phase, { name: 'question' }> =>
  phase.name === 'question' && phase.question.question_id === questionId;

export function runReducer(state: RunState, action: RunAction): RunState {
  const { phase } = state;
  switch (action.type) {
    case 'started':
      if (phase.name !== 'starting') return state;
      return {
        ...state,
        sessionId: action.sessionId,
        startedAt: action.at,
        double: action.doubleArmed,
        phase: { name: 'loading' },
      };
    case 'question':
      if (phase.name !== 'loading') return state;
      return {
        ...state,
        score: action.question.session_score,
        phase: { name: 'question', question: action.question, shownAt: action.at, removed: [] },
      };
    case 'choose':
      if (phase.name !== 'question') return state;
      return { ...state, phase: { ...phase, name: 'submitting', choice: action.choice, resend: false } };
    case 'answered': {
      if (phase.name !== 'submitting') return state;
      const { result } = action;
      // Nothing was graded: send the same answer again (a new phase object re-runs the request).
      if (result.rejected_too_fast) return { ...state, phase: { ...phase, resend: true } };
      // An earlier attempt of this submit was graded but its reply was lost; the next question brings the Score.
      if (result.already_answered) return { ...state, phase: { name: 'loading' } };
      return {
        ...state,
        score: result.session_score ?? state.score,
        answered: result.questions_answered,
        correct: result.correct_answers,
        // An armed 2x always fires on a correct answer, so after one it is spent (double_fired) or was never armed.
        double: result.correct ? false : state.double,
        phase: { name: 'feedback', question: phase.question, removed: phase.removed, choice: phase.choice, result },
      };
    }
    case 'removed':
      return asking(phase, action.questionId) ? { ...state, phase: { ...phase, removed: action.removed } } : state;
    case 'doubled':
      if (state.sessionId !== action.sessionId || phase.name === 'starting' || phase.name === 'result') return state;
      // The answer reply already spent it; a correct answer without double_fired was graded before the use arrived.
      if (phase.name === 'feedback' && phase.result.double_fired) return state;
      return { ...state, double: true };
    case 'next':
      return phase.name === 'feedback' ? { ...state, phase: { name: 'loading' } } : state;
    case 'empty':
      return phase.name === 'loading' ? { ...state, phase: { name: 'empty' } } : state;
    case 'end':
      if (!state.sessionId || phase.name === 'ending' || phase.name === 'result') return state;
      return { ...state, phase: { name: 'ending' } };
    case 'ended':
      return phase.name === 'ending' ? { ...state, phase: { name: 'result', end: action.end } } : state;
    case 'failed':
      if (phase.name === 'failed' || phase.name === 'result') return state;
      return { ...state, phase: { name: 'failed', message: action.message, retry: phase } };
    case 'retry':
      return phase.name === 'failed' ? { ...state, phase: phase.retry } : state;
    case 'restart':
      return initialRun;
  }
}

/** How long to hold a submit so the server never sees it before the minimum think time. */
export function submitDelay(phase: Extract<Phase, { name: 'submitting' }>, now: number): number {
  const early = MIN_THINK_MS[phase.question.difficulty] - (now - phase.shownAt);
  return Math.max(early, phase.resend ? RESEND_MS : 0, 0);
}
