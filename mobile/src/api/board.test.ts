import { api } from '../lib/supabase';
import { getBoard, getMyScore } from './board';

jest.mock('../lib/supabase', () => ({ api: jest.fn(async () => ({})) }));
const mockApi = api as jest.Mock;

const row = (id: string, score: number) => ({ id, username: id, country_code: 'GR', score, sessions: 2, best_session: score });

test('the Board takes the weekly rows in order, numbers them from 1 and drops the country', async () => {
  mockApi.mockResolvedValueOnce({
    solo: [row('x', 1)],
    soloWeekly: [row('a', 120), row('b', 0)],
    soloWeeklyResetsAt: '2026-12-14T00:00:00.000Z',
    failedBoards: ['duel'],
  });
  await expect(getBoard()).resolves.toEqual({
    rows: [
      { id: 'a', username: 'a', score: 120, sessions: 2, best_session: 120, place: 1 },
      { id: 'b', username: 'b', score: 0, sessions: 2, best_session: 0, place: 2 },
    ],
    resetsAt: '2026-12-14T00:00:00.000Z',
  });
  expect(mockApi).toHaveBeenLastCalledWith(expect.stringMatching(/^\/api\/leaderboard\?at=\d+$/));
});

test('an empty week is an empty Board', async () => {
  mockApi.mockResolvedValueOnce({ soloWeekly: [], soloWeeklyResetsAt: 'x', failedBoards: [] });
  await expect(getBoard()).resolves.toEqual({ rows: [], resetsAt: 'x' });
});

test('a failed Board throws instead of coming back empty', async () => {
  mockApi.mockResolvedValueOnce({ soloWeekly: [], soloWeeklyResetsAt: 'x', failedBoards: ['soloWeekly'] });
  await expect(getBoard()).rejects.toThrow('The Board did not load');
  mockApi.mockResolvedValueOnce({ soloWeeklyResetsAt: 'x', failedBoards: [] });
  await expect(getBoard()).rejects.toThrow('The Board did not load');
});

test("reads the player's own Score", async () => {
  await getMyScore();
  expect(mockApi).toHaveBeenLastCalledWith('/api/solo/score/me');
});
