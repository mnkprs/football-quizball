import { api } from '../lib/supabase';

/**
 * DELETE /api/profile/account: deletes the player for good (profile, Stepover Points, Score, streaks; a Guest may call it).
 * 204 on success; throws an ApiError otherwise. Use `deleteAccount` in lib/sign-in, which also ends the session.
 * `token`: the access token of the player to delete, never whoever is signed in when the request goes.
 */
export async function deletePlayer(token: string): Promise<void> {
  await api('/api/profile/account', { method: 'DELETE', empty: true, token });
}
