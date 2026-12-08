import type { SoloAnswerResult, SoloQuestion } from '@/api/solo';

import { initialRun, runReducer, submitDelay, type RunAction, type RunState } from './solo-run';

const question: SoloQuestion = {
  question_id: 'q1',
  question_text: 'Who won the 2010 World Cup?',
  category: 'HISTORY',
  difficulty: 'MEDIUM',
  points: 5,
  time_limit: 15,
  questions_answered: 0,
  current_elo: 1000,
  options: ['Spain', 'Netherlands', 'Germany', 'Brazil'],
  session_score: 4,
};

const graded = (over: Partial<SoloAnswerResult>): SoloAnswerResult => ({
  correct: false,
  timed_out: false,
  correct_answer: 'Spain',
  explanation: 'Iniesta scored in extra time.',
  elo_before: 1000,
  elo_after: 1000,
  elo_change: 0,
  questions_answered: 1,
  correct_answers: 0,
  ...over,
});

const play = (...actions: RunAction[]) => actions.reduce(runReducer, initialRun);
const start: Extract<RunAction, { type: 'started' }> = { type: 'started', sessionId: 's1', doubleArmed: false, at: 500 };
const onQuestion = (started = start) => play(started, { type: 'question', question, at: 1000 });
const answer = (choice: string, result: SoloAnswerResult) =>
  [onQuestion(), { type: 'choose', choice }, { type: 'answered', result }] as const;
const after = ([state, ...actions]: readonly [RunState, ...RunAction[]]) => actions.reduce(runReducer, state);

test('a question takes the Score the server reports', () => {
  expect(onQuestion()).toMatchObject({ sessionId: 's1', score: 4, phase: { name: 'question', shownAt: 1000 } });
});

test('answer correct: shows feedback and the new Score and counts', () => {
  const state = after(answer('Spain', graded({ correct: true, correct_answers: 1, score_change: 5, session_score: 9 })));
  expect(state).toMatchObject({ score: 9, answered: 1, correct: 1 });
  expect(state.phase).toMatchObject({ name: 'feedback', choice: 'Spain', result: { correct: true } });
});

test('answer wrong: feedback keeps the choice and the correct option', () => {
  const state = after(answer('Brazil', graded({ score_change: -2, session_score: 2 })));
  expect(state).toMatchObject({ score: 2, answered: 1, correct: 0 });
  expect(state.phase).toMatchObject({ name: 'feedback', choice: 'Brazil', result: { correct_answer: 'Spain' } });
});

test('timeout: submits TIMEOUT and shows the timed-out feedback', () => {
  const submitting = runReducer(onQuestion(), { type: 'choose', choice: 'TIMEOUT' });
  expect(submitting.phase).toMatchObject({ name: 'submitting', choice: 'TIMEOUT' });

  const state = runReducer(submitting, {
    type: 'answered',
    result: graded({ timed_out: true, score_change: -2, session_score: 2 }),
  });
  expect(state.phase).toMatchObject({ name: 'feedback', result: { timed_out: true } });
});

test('a second choice while one is being sent is ignored', () => {
  const state = after([onQuestion(), { type: 'choose', choice: 'Spain' }, { type: 'choose', choice: 'TIMEOUT' }]);
  expect(state.phase).toMatchObject({ name: 'submitting', choice: 'Spain' });
});

test('too fast: resends the same choice, no error, no Score change', () => {
  const submitting = after([onQuestion(), { type: 'choose', choice: 'Spain' }]);
  const state = runReducer(submitting, {
    type: 'answered',
    result: graded({ correct_answer: '', explanation: '', questions_answered: 0, rejected_too_fast: true }),
  });
  expect(state).toMatchObject({ score: 4, answered: 0 });
  expect(state.phase).toMatchObject({ name: 'submitting', choice: 'Spain', resend: true });
  expect(state.phase).not.toBe(submitting.phase);
});

test('submits wait out the minimum think time, and resends wait a little', () => {
  const submitting = after([onQuestion(), { type: 'choose', choice: 'Spain' }]);
  if (submitting.phase.name !== 'submitting') throw new Error('not submitting');
  expect(submitDelay(submitting.phase, 1200)).toBe(800); // MEDIUM: 1000 ms after shownAt 1000
  expect(submitDelay(submitting.phase, 5000)).toBe(0);
  expect(submitDelay({ ...submitting.phase, resend: true }, 5000)).toBe(300);
});

test('already answered: skips feedback and loads the next question', () => {
  const state = after(answer('Spain', graded({ correct_answer: '', already_answered: true })));
  expect(state.phase).toEqual({ name: 'loading' });
});

test('next after feedback loads another question', () => {
  const state = after([...answer('Spain', graded({ correct: true })), { type: 'next' }]);
  expect(state.phase).toEqual({ name: 'loading' });
});

test('end: closes the run and shows the result', () => {
  const ending = runReducer(onQuestion(), { type: 'end' });
  expect(ending.phase).toEqual({ name: 'ending' });
  expect(runReducer(ending, { type: 'end' })).toBe(ending);

  const end = { session_score: 4, week_score: 30, questions_answered: 1, correct_answers: 1 } as never;
  expect(runReducer(ending, { type: 'ended', end }).phase).toEqual({ name: 'result', end });
});

test('end before a run exists does nothing', () => {
  expect(runReducer(initialRun, { type: 'end' })).toBe(initialRun);
});

test('a failed request is retried from the same phase', () => {
  const submitting = after([onQuestion(), { type: 'choose', choice: 'Spain' }]);
  const failed = runReducer(submitting, { type: 'failed', message: 'Network request failed' });
  expect(failed.phase).toMatchObject({ name: 'failed', message: 'Network request failed' });
  expect(runReducer(failed, { type: 'retry' }).phase).toBe(submitting.phase);
});

test('no question available, then play again starts over', () => {
  const empty = play(start, { type: 'empty' });
  expect(empty.phase).toEqual({ name: 'empty' });
  expect(runReducer(empty, { type: 'restart' })).toBe(initialRun);
});

test('50/50: the removed options stay on the question into feedback', () => {
  const removed = ['Netherlands', 'Germany'];
  const used = runReducer(onQuestion(), { type: 'removed', questionId: 'q1', removed });
  expect(used.phase).toMatchObject({ name: 'question', removed });

  const state = after([used, { type: 'choose', choice: 'Spain' }, { type: 'answered', result: graded({ correct: true }) }]);
  expect(state.phase).toMatchObject({ name: 'feedback', removed });
});

test('50/50: a reply for another question, or after the answer was chosen, changes nothing', () => {
  const other = onQuestion();
  expect(runReducer(other, { type: 'removed', questionId: 'q0', removed: ['Brazil'] })).toBe(other);

  const submitting = after([onQuestion(), { type: 'choose', choice: 'Spain' }]);
  expect(runReducer(submitting, { type: 'removed', questionId: 'q1', removed: ['Brazil'] })).toBe(submitting);
});

test('2x: armed from the start reply, spent by a correct answer, kept by a wrong one', () => {
  const armed = onQuestion({ ...start, doubleArmed: true });
  expect(armed).toMatchObject({ double: true, startedAt: 500 });

  const wrong = after([armed, { type: 'choose', choice: 'Brazil' }, { type: 'answered', result: graded({}) }]);
  expect(wrong.double).toBe(true);

  const right = after([
    armed,
    { type: 'choose', choice: 'Spain' },
    { type: 'answered', result: graded({ correct: true, double_fired: true, score_change: 10 }) },
  ]);
  expect(right.double).toBe(false);
});

test('2x: a use reply arms it for the run, even after the answer was chosen', () => {
  expect(runReducer(onQuestion(), { type: 'doubled', sessionId: 's1' }).double).toBe(true);

  // Landed while a wrong answer was being sent: the server stays armed, so the token stays on.
  const late = after([onQuestion(), { type: 'choose', choice: 'Brazil' }, { type: 'doubled', sessionId: 's1' }]);
  expect(runReducer(late, { type: 'answered', result: graded({}) }).double).toBe(true);
});

test('2x: a reply during feedback arms it unless that answer already fired it', () => {
  const fired = after(answer('Spain', graded({ correct: true, double_fired: true })));
  expect(runReducer(fired, { type: 'doubled', sessionId: 's1' })).toBe(fired);
  // Graded before the use reached the server, so the arm waits for the next correct answer.
  expect(runReducer(after(answer('Spain', graded({ correct: true }))), { type: 'doubled', sessionId: 's1' }).double).toBe(true);
});

test('play again forgets the 2x, and a late reply from the old run does not arm the new one', () => {
  const armed = runReducer(onQuestion(), { type: 'doubled', sessionId: 's1' });
  expect(runReducer(armed, { type: 'restart' }).double).toBe(false);
  const next = onQuestion({ ...start, sessionId: 's2' });
  expect(runReducer(next, { type: 'doubled', sessionId: 's1' })).toBe(next);
});
