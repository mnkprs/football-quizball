import { api, supabase } from '../lib/supabase';

/**
 * The fields of GET /api/solo/profile/:userId the app may show. The reply carries much more (ELO, XP, other modes):
 * never read those.
 */
export type PlayerProfile = {
  username: string;
  /** Stored value, stale after missed days: show it through liveDailyStreak. */
  current_daily_streak: number;
  last_active_date: string | null;
  /** Best Logo Quiz Run Streak (normal mode). */
  logo_quiz_best_streak: number;
  /** Crests named (normal mode). Never use logo_quiz_correct, which is inflated for old players. */
  logo_quiz_normal_correct: number;
  /** Crests answered: one per answer. */
  logo_quiz_games_played: number;
  /** Solo runs. */
  games_played: number;
};

/** null when the server has no profile for that id. */
export async function getProfile(userId: string): Promise<PlayerProfile | null> {
  const { profile } = await api<{ profile: PlayerProfile | null }>(`/api/solo/profile/${encodeURIComponent(userId)}`);
  return profile;
}

/** The player's own name and Board standing. No endpoint returns these, so they are read from the profiles row. */
export type Standing = {
  username: string;
  /** The player chose the name (a Guest's generated `player_…` name is not chosen). */
  nameChosen: boolean;
  /** Joined the Board: agreed that the name and Score are public. */
  joined: boolean;
  /** Stored as is and sent back on joining, so joining wipes neither. */
  country_code: string | null;
  bio: string | null;
  created_at: string;
};

export async function getStanding(userId: string): Promise<Standing> {
  const { data, error } = await supabase
    .from('profiles')
    .select('username, username_set, leaderboard_consent_at, country_code, bio, created_at')
    .eq('id', userId)
    .single();
  if (error) throw new Error(error.message);
  return {
    username: data.username,
    nameChosen: data.username_set === true,
    joined: data.leaderboard_consent_at !== null,
    country_code: data.country_code,
    bio: data.bio,
    created_at: data.created_at,
  };
}

/**
 * The access token of `userId`; throws unless that is still the signed-in player. The calls send this token, so a
 * switch landing while the form is open never renames or joins the other player.
 */
async function tokenOf(userId: string): Promise<string> {
  const session = (await supabase.auth.getSession()).data.session;
  if (!session || session.user.id !== userId) throw new Error('The player changed');
  return session.access_token;
}

/**
 * Sets `userId`'s name and joins the Board, once per account. The server overwrites country and bio on this call, so
 * the stored ones go back as read by getStanding. Failures: sort with nameError.
 */
export async function joinBoard(userId: string, username: string, stored: Pick<Standing, 'country_code' | 'bio'>): Promise<void> {
  await api('/api/profile/onboarding-complete', {
    method: 'PATCH',
    body: { username: username.trim(), country_code: stored.country_code, bio: stored.bio, leaderboard_consent: true },
    empty: true,
    token: await tokenOf(userId),
  });
}

/** Changes `userId`'s name; leaves the Board standing as it is. Failures: sort with nameError. */
export async function rename(userId: string, username: string): Promise<void> {
  await api('/api/profile/username', { method: 'PATCH', body: { username: username.trim() }, empty: true, token: await tokenOf(userId) });
}
