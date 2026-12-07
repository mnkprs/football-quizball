import { api } from '../lib/supabase';
import { deletePlayer } from './account';

jest.mock('../lib/supabase', () => ({ api: jest.fn(async () => null) }));
const mockApi = api as jest.Mock;

test("deletes the player with a bodiless DELETE sent with that player's token", async () => {
  await deletePlayer('t1');
  expect(mockApi.mock.calls).toEqual([['/api/profile/account', { method: 'DELETE', empty: true, token: 't1' }]]);
});
