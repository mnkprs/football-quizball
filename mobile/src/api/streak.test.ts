import { api, supabase } from '../lib/supabase';
import { getStreakFreezes, purchaseFreeze } from './streak';

const query = { select: jest.fn(), eq: jest.fn(), maybeSingle: jest.fn() };
jest.mock('../lib/supabase', () => ({ api: jest.fn(async () => ({})), supabase: { from: jest.fn() } }));
const mockApi = api as jest.Mock;
const mockFrom = supabase.from as jest.Mock;

beforeEach(() => {
  mockFrom.mockReturnValue(query);
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
});

test('buys a Streak Freeze with the request id', async () => {
  await purchaseFreeze('rabcdefgh');
  expect(mockApi).toHaveBeenCalledWith('/api/streak/freeze/purchase', { body: { requestId: 'rabcdefgh' } });
});

test("reads the player's own freeze row, and a missing row means none", async () => {
  query.maybeSingle.mockResolvedValueOnce({ data: { banked: 2, last_freeze_used_on: '2026-12-01' }, error: null });
  await expect(getStreakFreezes('u1')).resolves.toEqual({ banked: 2, last_freeze_used_on: '2026-12-01' });
  expect(mockFrom).toHaveBeenCalledWith('user_streak_freezes');
  expect(query.eq).toHaveBeenCalledWith('user_id', 'u1');

  query.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
  await expect(getStreakFreezes('u1')).resolves.toEqual({ banked: 0, last_freeze_used_on: null });
});

test('a failed read throws instead of reporting none', async () => {
  query.maybeSingle.mockResolvedValueOnce({ data: null, error: { message: 'offline' } });
  await expect(getStreakFreezes('u1')).rejects.toThrow('offline');
});
