import type { BoardRow, MyScore } from '../api/board';
import { ApiError } from './api';
import { NAME_HINT, nameError, nameProblem, nextReset, ordinal, resetWords, runsWords, yourPlace } from './board';

const RESET = '2026-12-14T00:00:00.000Z';
const before = (ms: number) => Date.parse(RESET) - ms;
const M = 60_000;
const H = 60 * M;
const D = 24 * H;

test('reset words step down from days to hours to minutes to soon', () => {
  expect(resetWords(RESET, before(6 * D + 4 * H + 30 * M))).toBe('Resets in 6d 4h');
  expect(resetWords(RESET, before(D))).toBe('Resets in 1d 0h');
  expect(resetWords(RESET, before(4 * H + 12 * M + 5000))).toBe('Resets in 4h 12m');
  expect(resetWords(RESET, before(12 * M + 30_000))).toBe('Resets in 12m');
  expect(resetWords(RESET, before(30_000))).toBe('Resets soon');
  expect(resetWords(RESET, before(0))).toBe('Resets soon');
  expect(resetWords(RESET, before(-H))).toBe('Resets soon');
  expect(resetWords('not a date', 0)).toBe('Resets soon');
});

const row = (id: string, place: number, score: number): BoardRow => ({ id, username: id, score, sessions: 1, best_session: score, place });
const rows = [row('a', 1, 300), row('me', 2, 120)];
const mine = (over: Partial<MyScore> = {}): MyScore => ({ week_score: 80, sessions: 2, best_session: 50, rank: 14, ...over });

test("a joined player gets the own read's place and Score; the Board's row stands in while it loads", () => {
  // The Board can be a minute old: the fresh own read wins over the player's row.
  expect(yourPlace({ joined: true, mine: mine(), rows, userId: 'me' })).toEqual({ kind: 'placed', place: 14, score: 80 });
  // The place was not counted this time: the row's position stands in.
  expect(yourPlace({ joined: true, mine: mine({ rank: null }), rows, userId: 'me' })).toEqual({ kind: 'placed', place: 2, score: 80 });
  // The row alone is enough while the Score is still loading.
  expect(yourPlace({ joined: true, mine: null, rows, userId: 'me' })).toEqual({ kind: 'placed', place: 2, score: 120 });
  expect(yourPlace({ joined: true, mine: mine(), rows, userId: 'other' })).toEqual({ kind: 'placed', place: 14, score: 80 });
  expect(yourPlace({ joined: true, mine: mine(), rows: null, userId: 'other' })).toEqual({ kind: 'placed', place: 14, score: 80 });
  // The server could not count the place: still on the Board, place unknown.
  expect(yourPlace({ joined: true, mine: mine({ rank: null }), rows, userId: 'other' })).toEqual({ kind: 'placed', place: null, score: 80 });
});

test('a Score of 0 from a finished run counts as a Score', () => {
  const zero = mine({ week_score: 0, sessions: 1, rank: 3 });
  expect(yourPlace({ joined: true, mine: zero, rows: [], userId: 'me' })).toEqual({ kind: 'placed', place: 3, score: 0 });
  expect(yourPlace({ joined: false, mine: zero, rows: [], userId: 'me' })).toEqual({ kind: 'join', score: 0 });
});

test('a joined player with no run this week is not on the Board yet', () => {
  const none = mine({ week_score: 0, sessions: 0, rank: null });
  expect(yourPlace({ joined: true, mine: none, rows, userId: 'other' })).toEqual({ kind: 'noRun' });
  // Just after Monday 00:00 UTC the Board can still list last week: the player's own Score wins over a stale row.
  expect(yourPlace({ joined: true, mine: none, rows, userId: 'me' })).toEqual({ kind: 'noRun' });
});

test('a player who has not joined never gets a place, even when the server sends one', () => {
  expect(yourPlace({ joined: false, mine: mine({ rank: 3 }), rows, userId: 'me' })).toEqual({ kind: 'join', score: 80 });
  expect(yourPlace({ joined: false, mine: mine({ week_score: 0, sessions: 0, rank: null }), rows, userId: 'x' })).toEqual({ kind: 'noScore' });
});

test('unknown while the standing or the Score is loading', () => {
  expect(yourPlace({ joined: null, mine: mine(), rows, userId: 'me' })).toEqual({ kind: 'unknown' });
  expect(yourPlace({ joined: true, mine: null, rows, userId: 'other' })).toEqual({ kind: 'unknown' });
  expect(yourPlace({ joined: true, mine: null, rows: null, userId: null })).toEqual({ kind: 'unknown' });
  expect(yourPlace({ joined: false, mine: null, rows, userId: 'me' })).toEqual({ kind: 'unknown' });
});

test('runs words', () => {
  expect(runsWords(3, 120)).toBe('3 runs · best 120');
  expect(runsWords(1, 40)).toBe('1 run · best 40');
  expect(runsWords(2, 2800)).toBe('2 runs · best 2,800');
});

test('a name is 3 to 20 letters, numbers or underscores, after trimming', () => {
  for (const ok of ['abc', ' messi_10 ', 'a'.repeat(20), 'player_3f9a1c2e']) expect(nameProblem(ok)).toBeNull();
  for (const bad of ['', 'ab', 'a'.repeat(21), 'messi 10', 'mêssi', 'messi-10', '   ']) expect(nameProblem(bad)).toBe(NAME_HINT);
  expect(NAME_HINT).toBe('3 to 20 letters, numbers or underscores');
});

test('sorts a failed join or rename', () => {
  const err = (status: number, message: string) => new ApiError(status, undefined, message);
  expect(nameError(err(409, 'Username already taken'))).toEqual({ kind: 'taken', words: 'That name is taken. Try another.' });
  for (const m of ['This username is reserved', 'Please choose a different username', 'Username must be 3–20 characters']) {
    expect(nameError(err(400, m))).toEqual({ kind: 'refused', words: 'Choose a different name.' });
  }
  expect(nameError(err(429, 'ThrottlerException: Too Many Requests'))).toEqual({ kind: 'tooMany', words: 'Too many tries. Try again in an hour.' });
  const failed = { kind: 'failed', words: 'That did not go through. Try again.' };
  expect(nameError(err(400, 'bio must not exceed 160 characters'))).toEqual(failed);
  expect(nameError(err(500, 'Internal server error'))).toEqual(failed);
  expect(nameError(new TypeError('Network request failed'))).toEqual(failed);
});

test('the reset is the next Monday 00:00 UTC', () => {
  // 2026-12-14 is a Monday.
  expect(nextReset(Date.parse('2026-12-09T15:30:00Z'))).toBe(RESET);
  expect(nextReset(Date.parse('2026-12-13T23:59:59Z'))).toBe(RESET);
  // At the reset itself a new week has started: the next reset is a week away.
  expect(nextReset(Date.parse(RESET))).toBe('2026-12-21T00:00:00.000Z');
  expect(nextReset(Date.parse('2026-12-07T00:00:00Z'))).toBe(RESET);
  // Across a month and a year.
  expect(nextReset(Date.parse('2026-12-31T12:00:00Z'))).toBe('2027-01-04T00:00:00.000Z');
});

test('ordinals for VoiceOver', () => {
  expect([1, 2, 3, 4, 10, 11, 12, 13, 14, 21, 22, 23, 101, 111].map(ordinal)).toEqual([
    '1st', '2nd', '3rd', '4th', '10th', '11th', '12th', '13th', '14th', '21st', '22nd', '23rd', '101st', '111th',
  ]);
});
