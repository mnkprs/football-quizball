import type { LogoAnswerResult, LogoQuestion } from '@/api/logo-quiz';
import { ApiError } from '@/lib/api';

import {
  clueWords,
  initialRun,
  refusal,
  revealLabel,
  revealPattern,
  runReducer,
  saveDeadline,
  submitDelay,
  suggestClubs,
  type RunAction,
  type RunState,
} from './logo-run';

const question: LogoQuestion = { id: 'q1', difficulty: 'HARD', image_url: 'https://cdn.example/q1.png' };

const graded = (over: Partial<LogoAnswerResult>): LogoAnswerResult => ({
  correct: false,
  timed_out: false,
  correct_answer: 'Ajax',
  original_image_url: 'https://cdn.example/q1-full.png',
  elo_before: 1000,
  elo_after: 1000,
  elo_change: 0,
  streak: 0,
  best_streak: 9,
  streak_bonus_xp: 0,
  ...over,
});

const offer = { lost_streak: 6, cost: 30, beats_percent: null };

const reduce = (state: RunState, ...actions: RunAction[]) => actions.reduce(runReducer, state);
const onQuestion = (typed = '') =>
  reduce(
    initialRun,
    { type: 'started', runId: 'run_1234', clubs: ['Ajax', 'Atlético Madrid'], at: 500 },
    { type: 'question', question, at: 1000 },
    { type: 'type', text: typed },
  );
const answer = (typed: string, result: LogoAnswerResult) =>
  reduce(onQuestion(typed), { type: 'submit' }, { type: 'answered', at: 0, result });
const offered = () => answer('Ajx', graded({ streak_save: offer }));

test('correct: shows feedback, counts it and raises the Run Streak', () => {
  const state = answer(' Ajax ', graded({ correct: true, streak: 4, best_streak: 9 }));
  expect(state).toMatchObject({ answered: 1, correct: 1, streak: 4, runBest: 4, best: 9 });
  expect(state.phase).toMatchObject({ name: 'feedback', answer: 'Ajax', result: { correct: true } });
});

test('wrong: feedback keeps the typed answer and the club, the Run Streak resets', () => {
  const state = reduce(answer('Ajax', graded({ correct: true, streak: 2 })), { type: 'next' });
  const wrong = reduce(state, { type: 'question', question, at: 5000 }, { type: 'type', text: 'PSV' }, { type: 'submit' }, {
    type: 'answered', at: 0,
    result: graded({ streak: 0 }),
  });
  expect(wrong).toMatchObject({ answered: 2, correct: 1, streak: 0, runBest: 2 });
  expect(wrong.phase).toMatchObject({ before: 2 });
  expect(wrong.phase).toMatchObject({ name: 'feedback', answer: 'PSV', result: { correct_answer: 'Ajax' } });
});

test('an empty field cannot be submitted; a suggestion submits its club', () => {
  expect(reduce(onQuestion('  '), { type: 'submit' }).phase.name).toBe('question');
  expect(reduce(onQuestion('aja'), { type: 'pick', club: 'Ajax' }).phase).toMatchObject({
    name: 'submitting',
    answer: 'Ajax',
    timedOut: false,
  });
});

test('timeout: sends TIMEOUT when nothing is typed, else the typed text, both timed out', () => {
  expect(reduce(onQuestion(), { type: 'timeout' }).phase).toMatchObject({ answer: 'TIMEOUT', timedOut: true });
  expect(reduce(onQuestion('Feyenoord'), { type: 'timeout' }).phase).toMatchObject({
    answer: 'Feyenoord',
    timedOut: true,
  });
  const state = reduce(onQuestion(), { type: 'timeout' }, { type: 'answered', at: 0, result: graded({ timed_out: true }) });
  expect(state.phase).toMatchObject({ name: 'feedback', result: { timed_out: true } });
});

test('nothing typed or picked after zero is sent: the timeout waiting on a Power use sends what was typed at zero', () => {
  const atZero = reduce(onQuestion('Feye'), { type: 'zero' });
  const after = reduce(atZero, { type: 'type', text: 'Ajax' }, { type: 'pick', club: 'Ajax' }, { type: 'submit' });
  expect(after.phase).toMatchObject({ name: 'question', typed: 'Feye' });
  expect(reduce(after, { type: 'timeout' }).phase).toMatchObject({ name: 'submitting', answer: 'Feye', timedOut: true });
});

test('a second submit while one is being sent is ignored', () => {
  const sending = reduce(onQuestion('Ajax'), { type: 'submit' });
  expect(reduce(sending, { type: 'timeout' })).toBe(sending);
});

test('too fast: resends the same answer, counts nothing', () => {
  const sending = reduce(onQuestion('Ajax'), { type: 'submit' });
  const state = reduce(sending, {
    type: 'answered', at: 0,
    result: graded({ correct_answer: '', original_image_url: undefined, rejected_too_fast: true, streak: 3 }),
  });
  expect(state).toMatchObject({ answered: 0, streak: 0 });
  expect(state.phase).toMatchObject({ name: 'submitting', answer: 'Ajax', resend: true });
  expect(state.phase).not.toBe(sending.phase);
});

test('submits wait out the minimum think time, and resends wait a little', () => {
  const sending = reduce(onQuestion('Ajax'), { type: 'submit' });
  if (sending.phase.name !== 'submitting') throw new Error('not submitting');
  expect(submitDelay(sending.phase, 1200)).toBe(400); // HARD: 600 ms after shownAt 1000
  expect(submitDelay(sending.phase, 9000)).toBe(0);
  expect(submitDelay({ ...sending.phase, resend: true }, 9000)).toBe(300);
});

test('streak break with a Streak Saver: opens the offer', () => {
  const state = offered();
  expect(state.streak).toBe(0);
  expect(state.phase).toMatchObject({ name: 'offer', offer, answer: 'Ajx' });
});

test('the next crest stays blocked while the offer is open or saving', () => {
  const state = offered();
  expect(reduce(state, { type: 'next' })).toBe(state);
  const saving = reduce(state, { type: 'save' });
  expect(saving.phase.name).toBe('saving');
  expect(reduce(saving, { type: 'next' })).toBe(saving);
});

test('save succeeds: restores the Run Streak and returns to feedback', () => {
  const state = reduce(offered(), { type: 'save' }, { type: 'saved', saved: { streak: 6, points_balance: 14 } });
  expect(state).toMatchObject({ streak: 6, runBest: 6 });
  expect(state.phase).toMatchObject({ name: 'feedback', before: 0, note: 'Run Streak of 6 saved. 14 Stepover Points left.' });
  expect(reduce(state, { type: 'next' }).phase).toEqual({ name: 'loading' });
});

test('a save that restored nothing is the expired case, never "saved"', () => {
  const state = reduce(offered(), { type: 'save' }, { type: 'saved', saved: { streak: 0, points_balance: 14 } });
  expect(state).toMatchObject({ streak: 0 });
  expect(state.phase).toMatchObject({
    name: 'feedback',
    note: 'The 10 minutes to save this Run Streak are over. No Stepover Points were spent.',
  });
});

test("the offer runs out at the server's time, never later than 10 minutes after it arrived", () => {
  expect(saveDeadline({ ...offer, expires_at: '1970-01-01T00:05:00.000Z' }, 0)).toBe(300_000);
  expect(saveDeadline({ ...offer, expires_at: '1970-01-01T01:00:00.000Z' }, 0)).toBe(600_000);
  expect(saveDeadline(offer, 1000)).toBe(601_000);
  expect(saveDeadline({ ...offer, expires_at: 'soon' }, 1000)).toBe(601_000);
  expect(offered().phase).toMatchObject({ name: 'offer', expiresAt: 600_000 });
});

test('expiry closes an open offer with the expired note; a save in flight waits for its reply', () => {
  expect(reduce(offered(), { type: 'expired' }).phase).toMatchObject({
    name: 'feedback',
    note: 'The 10 minutes to save this Run Streak are over. No Stepover Points were spent.',
  });
  const saving = reduce(offered(), { type: 'save' });
  expect(reduce(saving, { type: 'expired' })).toBe(saving);
  const unsure = reduce(saving, { type: 'saveFailed', message: 'Network request failed', balance: 110 }, { type: 'expired' });
  expect(unsure.phase).toMatchObject({
    name: 'feedback',
    note: 'Your last try may have saved this Run Streak for 30 Stepover Points. Your next correct answer shows it.',
  });
});

test('a retried answer after a lost reply carries on with the first verdict and its offer', () => {
  const sending = reduce(onQuestion('Ajx'), { type: 'submit' });
  const failed = reduce(sending, { type: 'failed', message: 'Network request failed' });
  const retried = reduce(failed, { type: 'retry' });
  expect(retried.phase).toMatchObject({ name: 'submitting', answer: 'Ajx', question: { id: 'q1' } });
  const state = reduce(retried, { type: 'answered', at: 0, result: graded({ streak_save: offer }) });
  expect(state).toMatchObject({ answered: 1, streak: 0 });
  expect(state.phase).toMatchObject({ name: 'offer', offer });
});

test('save fails for insufficient Points: the offer stays, short at the balance it was sent with', () => {
  const state = reduce(offered(), { type: 'save' }, { type: 'saveFailed', code: 'insufficient_points', message: 'x', balance: 40 });
  expect(state.phase).toMatchObject({ name: 'offer', shortAt: 40 });
  // Sending again (after a pack was credited) clears the mark; the server decides again.
  expect(reduce(state, { type: 'save' }).phase).toMatchObject({ name: 'saving', shortAt: undefined });
});

test('a 409 holds only until the balance moves; then the balance decides again', () => {
  const told = reduce(offered(), { type: 'save' }, { type: 'saveFailed', code: 'insufficient_points', message: 'x', balance: 40 });
  const moved = reduce(told, { type: 'balanceMoved' });
  expect(moved.phase).toMatchObject({ name: 'offer', shortAt: undefined });
  expect(reduce(moved, { type: 'balanceMoved' })).toBe(moved);
  expect(reduce(offered(), { type: 'balanceMoved' })).toEqual(offered());
});

test('an expired offer closes it; nothing was spent unless an earlier save went unanswered', () => {
  const expired = reduce(offered(), { type: 'save' }, { type: 'saveFailed', code: 'no_streak_to_save', message: 'x', balance: 110 });
  expect(expired.phase).toMatchObject({
    name: 'feedback',
    note: 'The 10 minutes to save this Run Streak are over. No Stepover Points were spent.',
  });
  const afterLost = reduce(
    offered(),
    { type: 'save' },
    { type: 'saveFailed', message: 'Network request failed', balance: 110 },
    { type: 'save' },
    { type: 'saveFailed', code: 'no_streak_to_save', message: 'x', balance: 110 },
  );
  // The first save may have landed (the server restored the streak and spent 30): the note says so.
  expect(afterLost.phase).toMatchObject({
    name: 'feedback',
    note: 'Your last try may have saved this Run Streak for 30 Stepover Points. Your next correct answer shows it.',
  });
});

test('save fails on the network: the offer stays with the problem', () => {
  const state = reduce(offered(), { type: 'save' }, { type: 'saveFailed', message: 'Network request failed', balance: 110 });
  expect(state.phase).toMatchObject({ name: 'offer', problem: 'Network request failed', unsure: true });
});

test('offer declined: back to feedback, then the next crest', () => {
  const state = reduce(offered(), { type: 'decline' });
  expect(state.phase).toMatchObject({ name: 'feedback', result: { streak_save: offer } });
  expect(reduce(state, { type: 'next' }).phase).toEqual({ name: 'loading' });
});

test('end: shows the result once; nothing to end before the run starts', () => {
  const ending = reduce(answer('Ajax', graded({ correct: true, streak: 1 })), { type: 'end' });
  expect(ending.phase).toEqual({ name: 'ending' });
  expect(reduce(ending, { type: 'end' })).toBe(ending);
  expect(reduce(ending, { type: 'ended' })).toMatchObject({ answered: 1, correct: 1, runBest: 1, phase: { name: 'result' } });
  expect(reduce(initialRun, { type: 'end' })).toBe(initialRun);
});

test('play again keeps the club names and starts a new run', () => {
  const state = reduce(answer('Ajax', graded({ correct: true, streak: 1 })), { type: 'end' }, { type: 'ended' }, {
    type: 'restart',
    runId: 'run_5678',
    at: 9000,
  });
  expect(state).toEqual({
    ...initialRun,
    runId: 'run_5678',
    clubs: ['Ajax', 'Atlético Madrid'],
    startedAt: 9000,
    phase: { name: 'loading' },
  });
});

const letters = [
  { index: 0, char: 'A' },
  { index: 2, char: 'a' },
];

test('Letter Reveal: the letters stay on the crest through the submit, and leave with it', () => {
  const shown = reduce(onQuestion('Aj'), { type: 'revealed', questionId: 'q1', letters });
  expect(shown.phase).toMatchObject({ name: 'question', typed: 'Aj', revealed: letters });
  const sending = reduce(shown, { type: 'submit' });
  expect(sending.phase).toMatchObject({ name: 'submitting', revealed: letters });
  const next = reduce(sending, { type: 'answered', at: 0, result: graded({ correct: true, streak: 1 }) }, { type: 'next' });
  expect(reduce(next, { type: 'question', question: { ...question, id: 'q2' }, at: 9000 }).phase).not.toHaveProperty('revealed');
});

test('Letter Reveal: a reply for another crest, or after the answer was sent, changes nothing', () => {
  const asking = onQuestion();
  expect(reduce(asking, { type: 'revealed', questionId: 'q0', letters })).toBe(asking);
  const sending = reduce(onQuestion('Ajax'), { type: 'submit' });
  expect(reduce(sending, { type: 'revealed', questionId: 'q1', letters })).toBe(sending);
});

const clue = { league: 'Eredivisie', country: 'Netherlands', national: false };

test('Clue: the clue stays on the crest through the submit, beside the letters, and leaves with it', () => {
  const shown = reduce(onQuestion('Aj'), { type: 'clued', questionId: 'q1', clue }, { type: 'revealed', questionId: 'q1', letters });
  expect(shown.phase).toMatchObject({ name: 'question', typed: 'Aj', clue, revealed: letters });
  const sending = reduce(shown, { type: 'submit' });
  expect(sending.phase).toMatchObject({ name: 'submitting', clue, revealed: letters });
  const next = reduce(sending, { type: 'answered', at: 0, result: graded({ correct: true, streak: 1 }) }, { type: 'next' });
  expect(reduce(next, { type: 'question', question: { ...question, id: 'q2' }, at: 9000 }).phase).not.toHaveProperty('clue');
});

test('Clue: a reply for another crest, or after the answer was sent, changes nothing', () => {
  const asking = onQuestion();
  expect(reduce(asking, { type: 'clued', questionId: 'q0', clue })).toBe(asking);
  const sending = reduce(onQuestion('Ajax'), { type: 'submit' });
  expect(reduce(sending, { type: 'clued', questionId: 'q1', clue })).toBe(sending);
});

test("Clue's words come from the reply alone, in each form", () => {
  expect(clueWords({ league: 'Ligue 1', country: 'France', national: false })).toEqual({
    lead: 'Plays in ',
    text: 'Ligue 1 · France',
    label: 'Clue: plays in Ligue 1, in France',
  });
  expect(clueWords({ league: null, country: 'Portugal', national: false })).toEqual({
    lead: 'Plays in ',
    text: 'Portugal',
    label: 'Clue: plays in Portugal',
  });
  expect(clueWords({ league: 'Europa League', country: null, national: false })).toEqual({
    lead: 'Plays in ',
    text: 'Europa League',
    label: 'Clue: plays in Europa League',
  });
  expect(clueWords({ league: null, country: null, national: true })).toEqual({ lead: '', text: 'National team', label: 'Clue: national team' });
  expect(clueWords({ league: 'Brasileirao Serie A, Copa Libertadores', country: 'Brazil', national: false })?.label).toBe(
    'Clue: plays in Brasileirao Serie A, Copa Libertadores, in Brazil',
  );
  expect(clueWords({ league: null, country: null, national: false })).toBeNull();
});

test('a refused use: no charges opens the sheet, a closed crest is silent, nothing to say only for Clue, the rest retry', () => {
  // The 409s carry { error }; Nest's 400s carry the code as `message` and 'Bad Request' as `error`.
  expect(refusal(new ApiError(409, 'no_charges', 'Request failed (409)'), 'league_clue')).toBe('sheet');
  expect(refusal(new ApiError(409, 'crest_not_open', 'Request failed (409)'), 'letter_reveal')).toBe('silent');
  expect(refusal(new ApiError(400, 'Bad Request', 'power_not_applicable'), 'league_clue')).toBe('notApplicable');
  expect(refusal(new ApiError(400, undefined, 'power_not_applicable'), 'league_clue')).toBe('notApplicable');
  expect(refusal(new ApiError(400, 'Bad Request', 'power_not_applicable'), 'letter_reveal')).toBe('retry');
  expect(refusal(new ApiError(409, 'power_conflict_retry', 'Request failed (409)'), 'league_clue')).toBe('retry');
  expect(refusal(new ApiError(503, undefined, 'Could not use power'), 'league_clue')).toBe('retry');
  expect(refusal(new TypeError('Network request failed'), 'league_clue')).toBe('retry');
});

test('the pill shows the known letters in order, never how many places lie between them', () => {
  expect(revealPattern(letters)).toBe('A…a…');
  expect(revealPattern([{ index: 0, char: 'P' }, { index: 1, char: 's' }])).toBe('Ps…');
  expect(revealLabel([letters[1], letters[0]])).toBe('Letter Reveal: starts with A, then A later');
  expect(revealLabel([{ index: 0, char: 'P' }, { index: 1, char: 's' }])).toBe('Letter Reveal: starts with P, then S');
  // Real Madrid: index 5 is the M after the space, which is the 5th letter, not the 6th.
  const real = [{ index: 5, char: 'M' }, { index: 0, char: 'R' }];
  expect(revealPattern(real)).toBe('R…M…');
  expect(revealLabel(real)).toBe('Letter Reveal: starts with R, then M later');
});

test('a failed request is retried from the same phase; a lost crest loads a new one', () => {
  const sending = reduce(onQuestion('Ajax'), { type: 'submit' });
  const failed = reduce(sending, { type: 'failed', message: 'Network request failed' });
  expect(reduce(failed, { type: 'retry' }).phase).toBe(sending.phase);

  const lost = reduce(sending, { type: 'failed', message: 'gone', lost: true });
  expect(reduce(lost, { type: 'retry' }).phase).toEqual({ name: 'loading' });
});

test('suggestions match from 2 characters, ignoring case and accents', () => {
  const clubs = ['Ajax', 'Atlético Madrid', 'Real Madrid'];
  expect(suggestClubs(clubs, 'a')).toEqual([]);
  expect(suggestClubs(clubs, 'ATLETICO')).toEqual(['Atlético Madrid']);
  expect(suggestClubs(clubs, 'madrid ')).toEqual(['Atlético Madrid', 'Real Madrid']);
});
