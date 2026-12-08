import { api, supabase } from '../lib/supabase';
import { getProfile, getStanding, joinBoard, rename } from './profile';

const query = { select: jest.fn(), eq: jest.fn(), single: jest.fn() };
jest.mock('../lib/supabase', () => ({
  api: jest.fn(async () => null),
  supabase: { from: jest.fn(), auth: { getSession: jest.fn(async () => ({ data: { session: { user: { id: 'u1' }, access_token: 't1' } } })) } },
}));
const mockApi = api as jest.Mock;
const mockFrom = supabase.from as jest.Mock;

beforeEach(() => {
  mockFrom.mockReturnValue(query);
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
});

test('reads a profile, and null when the server has none', async () => {
  mockApi.mockResolvedValueOnce({ profile: { username: 'messi', games_played: 3 } });
  await expect(getProfile('u1')).resolves.toEqual({ username: 'messi', games_played: 3 });
  expect(mockApi).toHaveBeenLastCalledWith('/api/solo/profile/u1');
  mockApi.mockResolvedValueOnce({ profile: null });
  await expect(getProfile('u1')).resolves.toBeNull();
});

test("reads the player's own standing from the profiles row", async () => {
  query.single.mockResolvedValueOnce({
    data: { username: 'messi', username_set: true, leaderboard_consent_at: '2026-08-01T00:00:00Z', country_code: 'AR', bio: 'hi', created_at: '2026-08-01T00:00:00Z' },
    error: null,
  });
  await expect(getStanding('u1')).resolves.toEqual({
    username: 'messi',
    nameChosen: true,
    joined: true,
    country_code: 'AR',
    bio: 'hi',
    created_at: '2026-08-01T00:00:00Z',
  });
  expect(mockFrom).toHaveBeenCalledWith('profiles');
  expect(query.select).toHaveBeenCalledWith('username, username_set, leaderboard_consent_at, country_code, bio, created_at');
  expect(query.eq).toHaveBeenCalledWith('id', 'u1');

  query.single.mockResolvedValueOnce({
    data: { username: 'player_3f9a1c2e', username_set: false, leaderboard_consent_at: null, country_code: null, bio: null, created_at: 'x' },
    error: null,
  });
  await expect(getStanding('u1')).resolves.toMatchObject({ nameChosen: false, joined: false });
});

test('a failed standing read throws instead of reporting not joined', async () => {
  query.single.mockResolvedValueOnce({ data: null, error: { message: 'offline' } });
  await expect(getStanding('u1')).rejects.toThrow('offline');
});

test("joining sends the stored country and bio back, so nothing is wiped, with the checked player's token", async () => {
  await joinBoard('u1', ' messi10 ', { country_code: 'AR', bio: null });
  expect(mockApi).toHaveBeenLastCalledWith('/api/profile/onboarding-complete', {
    method: 'PATCH',
    body: { username: 'messi10', country_code: 'AR', bio: null, leaderboard_consent: true },
    empty: true,
    token: 't1',
  });
});

test('renames with the trimmed name', async () => {
  await rename('u1', 'messi10 ');
  expect(mockApi).toHaveBeenLastCalledWith('/api/profile/username', { method: 'PATCH', body: { username: 'messi10' }, empty: true, token: 't1' });
});

test('a join or rename for a player who is no longer signed in is never sent', async () => {
  mockApi.mockClear();
  await expect(joinBoard('guest', 'messi10', { country_code: 'AR', bio: null })).rejects.toThrow();
  await expect(rename('guest', 'messi10')).rejects.toThrow();
  expect(mockApi).not.toHaveBeenCalled();
});
