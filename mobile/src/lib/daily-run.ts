import type { DailyAnswerResult, DailyProgress, DailyQuestion } from '@/api/daily';

/** Each phase that talks to the server has one request; the screen sends it when the phase starts. */
export type Phase =
  /** Today's set and this device's progress. */
  | { name: 'loading' }
  /** Today's set is not generated yet. */
  | { name: 'empty' }
  | { name: 'question'; index: number }
  | { name: 'submitting'; index: number; choice: string }
  | { name: 'feedback'; index: number; choice: string; result: DailyAnswerResult }
  /** Every question is answered; fetching the Daily Streak (readCounted). */
  | { name: 'finishing' }
  /**
   * `streak`: today's Daily Streak, null when the profile does not count today yet (never a number from before today).
   * `was`: the Daily Streak before this sitting's play, null when it is not known (streakWas).
   */
  | { name: 'result'; streak: number | null; was: number | null }
  | { name: 'failed'; message: string; retry: Phase };

/** The profile's stored Daily Streak and the UTC day of its last play (GET /api/solo/profile). */
export type StreakSnapshot = { current_daily_streak: number; last_active_date: string | null };

/** One question's result. "answered": answered in an earlier sitting; the device keeps only the counts. */
export type QuestionResult = 'correct' | 'wrong' | 'answered';

export type DailyState = {
  /** The UTC date the set was loaded for. */
  date: string;
  questions: DailyQuestion[];
  answered: number;
  correct: number;
  /** By question index, for the answered questions only. */
  results: QuestionResult[];
  phase: Phase;
  /** The profile read with the set, before this sitting's first answer; null when the read failed. */
  before: StreakSnapshot | null;
};

export type DailyAction =
  | { type: 'loaded'; date: string; questions: DailyQuestion[]; progress: DailyProgress; before: StreakSnapshot | null }
  | { type: 'choose'; choice: string }
  /** Null: today's set or that question is gone (the day rolled over). */
  | { type: 'answered'; result: DailyAnswerResult | null }
  | { type: 'next' }
  /** The profile read after the last answer. */
  | { type: 'finished'; after: StreakSnapshot | null }
  | { type: 'failed'; message: string }
  | { type: 'retry' };

export const initialDaily: DailyState = {
  date: '',
  questions: [],
  answered: 0,
  correct: 0,
  results: [],
  phase: { name: 'loading' },
  before: null,
};

/**
 * The Daily Streak before this sitting's play, for the result's "+1" and "Was": known only when this sitting made the
 * day's first play (not played today before it, played after). The server (updateDailyStreak) then raised it by one, or
 * started it again at 1 when it was already lost (0 before). Anything else is not known: null.
 */
export function streakWas(before: StreakSnapshot | null, after: StreakSnapshot | null, today: string): number | null {
  if (!before || !after || before.last_active_date === today || after.last_active_date !== today) return null;
  if (after.current_daily_streak === before.current_daily_streak + 1) return before.current_daily_streak;
  return after.current_daily_streak === 1 ? 0 : null;
}

/** The next question; a choice sent for it in an earlier sitting is sent again, so the server's first verdict stands. */
function resumed(questions: DailyQuestion[], index: number, pending: DailyProgress['pending']): Phase {
  return pending?.index === index && questions[index].choices.includes(pending.choice)
    ? { name: 'submitting', index, choice: pending.choice }
    : { name: 'question', index };
}

/**
 * Reads the profile until it counts `today`, a few times: the server raises the Daily Streak in the background after
 * the answer, so the first read can come before it. Returns the last read.
 */
export async function readCounted<T extends StreakSnapshot>(
  read: () => Promise<T | null>,
  today: string,
  waits = [500, 1000, 2000],
): Promise<T | null> {
  let after = await read();
  for (const ms of waits) {
    if (!after || after.last_active_date === today) break;
    await new Promise((done) => setTimeout(done, ms));
    after = await read();
  }
  return after;
}

export function dailyReducer(state: DailyState, action: DailyAction): DailyState {
  const { phase } = state;
  switch (action.type) {
    case 'loaded': {
      if (phase.name !== 'loading') return state;
      const { questions, progress, date, before } = action;
      const answered = Math.min(progress.answered, questions.length);
      const next: Phase =
        questions.length === 0
          ? { name: 'empty' }
          : answered === questions.length
            ? { name: 'finishing' }
            : resumed(questions, answered, progress.pending);
      const results: QuestionResult[] = Array(answered).fill('answered');
      return { date, questions, answered, correct: progress.correct, results, phase: next, before };
    }
    case 'choose':
      return phase.name === 'question' ? { ...state, phase: { ...phase, name: 'submitting', choice: action.choice } } : state;
    case 'answered': {
      if (phase.name !== 'submitting') return state;
      const { result } = action;
      if (!result) return { ...state, phase: { name: 'loading' } };
      const results = [...state.results];
      results[phase.index] = result.correct ? 'correct' : 'wrong';
      return {
        ...state,
        results,
        answered: phase.index + 1,
        correct: state.correct + (result.correct ? 1 : 0),
        phase: { ...phase, name: 'feedback', result },
      };
    }
    case 'next': {
      if (phase.name !== 'feedback') return state;
      const index = phase.index + 1;
      return { ...state, phase: index < state.questions.length ? { name: 'question', index } : { name: 'finishing' } };
    }
    case 'finished':
      if (phase.name !== 'finishing') return state;
      return {
        ...state,
        phase: {
          name: 'result',
          streak: action.after?.last_active_date === state.date ? action.after.current_daily_streak : null,
          was: streakWas(state.before, action.after, state.date),
        },
      };
    case 'failed':
      if (phase.name === 'failed' || phase.name === 'result') return state;
      return { ...state, phase: { name: 'failed', message: action.message, retry: phase } };
    case 'retry':
      if (phase.name === 'failed') return { ...state, phase: phase.retry };
      return phase.name === 'empty' ? { ...state, phase: { name: 'loading' } } : state;
  }
}
