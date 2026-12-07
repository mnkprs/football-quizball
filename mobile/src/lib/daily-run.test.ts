import type { DailyAnswerResult, DailyQuestion } from '@/api/daily';

import { dailyReducer, initialDaily, readCounted, streakWas, type DailyAction, type DailyState } from './daily-run';

const question = (n: number): DailyQuestion => ({
  question_text: `Question ${n}`,
  correct_answer: 'Right',
  choices: ['Right', 'Wrong', 'Other'],
  explanation: `Because ${n}.`,
});
const questions = [question(1), question(2)];
const graded = (correct: boolean): DailyAnswerResult => ({ correct, correct_answer: 'Right', explanation: 'Because.' });

const run = (state: DailyState, ...actions: DailyAction[]) => actions.reduce(dailyReducer, state);
const profile = (current_daily_streak: number, last_active_date: string | null) => ({ current_daily_streak, last_active_date });
const loaded = (answered = 0, correct = 0, set = questions, before = profile(4, '2026-12-04')) =>
  run(initialDaily, { type: 'loaded', date: '2026-12-05', questions: set, progress: { answered, correct }, before });

test('a fresh day starts on the first question', () => {
  expect(loaded()).toMatchObject({ date: '2026-12-05', answered: 0, correct: 0, phase: { name: 'question', index: 0 } });
});

test('answer correct: feedback keeps the choice and counts it', () => {
  const state = run(loaded(), { type: 'choose', choice: 'Right' }, { type: 'answered', result: graded(true) });
  expect(state).toMatchObject({ answered: 1, correct: 1 });
  expect(state.phase).toMatchObject({ name: 'feedback', index: 0, choice: 'Right', result: { correct: true } });
});

test('answer wrong: feedback shows the correct option and counts no point', () => {
  const state = run(loaded(), { type: 'choose', choice: 'Wrong' }, { type: 'answered', result: graded(false) });
  expect(state).toMatchObject({ answered: 1, correct: 0 });
  expect(state.phase).toMatchObject({ name: 'feedback', choice: 'Wrong', result: { correct_answer: 'Right' } });
});

test('a second choice while one is being sent is ignored', () => {
  const state = run(loaded(), { type: 'choose', choice: 'Right' }, { type: 'choose', choice: 'Wrong' });
  expect(state.phase).toEqual({ name: 'submitting', index: 0, choice: 'Right' });
});

test('next moves on, and the last question leads to the result with the Daily Streak', () => {
  const answer = (choice: string, correct: boolean): DailyAction[] => [
    { type: 'choose', choice },
    { type: 'answered', result: graded(correct) },
    { type: 'next' },
  ];
  const second = run(loaded(), ...answer('Right', true));
  expect(second.phase).toEqual({ name: 'question', index: 1 });

  const finishing = run(second, ...answer('Wrong', false));
  expect(finishing).toMatchObject({ answered: 2, correct: 1, phase: { name: 'finishing' } });
  expect(run(finishing, { type: 'finished', after: profile(5, '2026-12-05') }).phase).toEqual({ name: 'result', streak: 5, was: 4 });
});

test('results by question: earlier sittings are only known as answered', () => {
  const three = [...questions, question(3)];
  const state = run(loaded(1, 1, three), { type: 'choose', choice: 'Wrong' }, { type: 'answered', result: graded(false) });
  expect(state.results).toEqual(['answered', 'wrong']);
  const next = run(state, { type: 'next' }, { type: 'choose', choice: 'Right' }, { type: 'answered', result: graded(true) });
  expect(next.results).toEqual(['answered', 'wrong', 'correct']);
});

test('already finished today: goes straight to the result, nothing is replayed', () => {
  expect(loaded(2, 2)).toMatchObject({ answered: 2, correct: 2, phase: { name: 'finishing' } });
});

test('left halfway: resumes at the first unanswered question with the counts so far', () => {
  const three = [...questions, question(3)];
  expect(loaded(2, 1, three)).toMatchObject({ answered: 2, correct: 1, phase: { name: 'question', index: 2 } });
});

test('empty set: not ready yet, and retry loads again', () => {
  const empty = loaded(0, 0, []);
  expect(empty.phase).toEqual({ name: 'empty' });
  expect(run(empty, { type: 'retry' }).phase).toEqual({ name: 'loading' });
});

test('null answer response reloads today\'s set', () => {
  const state = run(loaded(), { type: 'choose', choice: 'Right' }, { type: 'answered', result: null });
  expect(state.phase).toEqual({ name: 'loading' });
  // The reload takes the counts from the stored progress of the (possibly new) day.
  expect(run(state, { type: 'loaded', date: '2026-12-06', questions, progress: { answered: 0, correct: 0 }, before: null })).toMatchObject({
    date: '2026-12-06',
    answered: 0,
    phase: { name: 'question', index: 0 },
  });
});

test('a failed request is retried from the same phase', () => {
  const submitting = run(loaded(), { type: 'choose', choice: 'Right' });
  const failed = run(submitting, { type: 'failed', message: 'Network request failed' });
  expect(failed.phase).toMatchObject({ name: 'failed', message: 'Network request failed' });
  expect(run(failed, { type: 'retry' }).phase).toBe(submitting.phase);

  const loadFailed = run(initialDaily, { type: 'failed', message: 'offline' });
  expect(run(loadFailed, { type: 'retry' }).phase).toEqual({ name: 'loading' });
});

test('a choice sent in an earlier sitting without a saved verdict is sent again, not asked afresh', () => {
  const three = [...questions, question(3)];
  const resume = (pending: { index: number; choice: string }) =>
    run(initialDaily, { type: 'loaded', date: '2026-12-05', questions: three, progress: { answered: 1, correct: 1, pending }, before: null });
  expect(resume({ index: 1, choice: 'Wrong' }).phase).toEqual({ name: 'submitting', index: 1, choice: 'Wrong' });
  // A pending choice for another question, or not among the options, is stale.
  expect(resume({ index: 0, choice: 'Wrong' }).phase).toEqual({ name: 'question', index: 1 });
  expect(resume({ index: 1, choice: 'Gone' }).phase).toEqual({ name: 'question', index: 1 });
});

test('the result shows no Daily Streak until the profile counts today', () => {
  const finishing = run(loaded(1, 1, [question(1)]));
  expect(run(finishing, { type: 'finished', after: profile(4, '2026-12-04') }).phase).toEqual({ name: 'result', streak: null, was: null });
  expect(run(finishing, { type: 'finished', after: null }).phase).toEqual({ name: 'result', streak: null, was: null });
});

test('readCounted reads again until today is counted, a bounded number of times', async () => {
  const reads = [profile(4, '2026-12-04'), profile(4, '2026-12-04'), profile(5, '2026-12-05')];
  const read = jest.fn(async () => reads.shift() ?? null);
  await expect(readCounted(read, '2026-12-05', [0, 0, 0])).resolves.toEqual(profile(5, '2026-12-05'));
  expect(read).toHaveBeenCalledTimes(3);

  const never = jest.fn(async () => profile(4, '2026-12-04'));
  await expect(readCounted(never, '2026-12-05', [0, 0])).resolves.toEqual(profile(4, '2026-12-04'));
  expect(never).toHaveBeenCalledTimes(3);
});

describe('streakWas: the Daily Streak before this sitting, only from real reads', () => {
  const today = '2026-12-05';

  test('this sitting made the first play: one up, or started again from a lost streak', () => {
    expect(streakWas(profile(4, '2026-12-04'), profile(5, today), today)).toBe(4);
    // Yesterday missed and a Streak Freeze covered it.
    expect(streakWas(profile(4, '2026-12-03'), profile(5, today), today)).toBe(4);
    expect(streakWas(profile(9, '2026-12-01'), profile(1, today), today)).toBe(0);
    expect(streakWas(profile(0, null), profile(1, today), today)).toBe(0);
  });

  test('not known: played earlier today, the play not counted yet, or a read failed', () => {
    expect(streakWas(profile(5, today), profile(5, today), today)).toBeNull();
    expect(streakWas(profile(4, '2026-12-04'), profile(4, '2026-12-04'), today)).toBeNull();
    expect(streakWas(null, profile(5, today), today)).toBeNull();
    expect(streakWas(profile(4, '2026-12-04'), null, today)).toBeNull();
    expect(streakWas(profile(4, '2026-12-04'), profile(3, today), today)).toBeNull();
  });
});
