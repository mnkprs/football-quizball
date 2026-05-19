// Typed builder for `profiles` table rows. Keeps fixture identity stable
// across specs so frontend and backend can agree on the same fake user.

export interface ProfileFixture {
  id: string;
  username: string;
  username_set: boolean;
  elo: number;
  games_played: number;
  questions_answered: number;
  correct_answers: number;
  duel_wins: number;
  logo_quiz_games_played: number;
  logo_quiz_correct: number;
  logo_quiz_hardcore_games_played: number;
  logo_quiz_hardcore_correct: number;
  max_blitz_score: number;
  country_code: string | null;
  avatar_url: string | null;
  is_pro: boolean;
  created_at: string;
}

const DEFAULT: ProfileFixture = {
  id: '00000000-0000-0000-0000-000000000001',
  username: 'test-user',
  username_set: true,
  elo: 1000,
  games_played: 0,
  questions_answered: 0,
  correct_answers: 0,
  duel_wins: 0,
  logo_quiz_games_played: 0,
  logo_quiz_correct: 0,
  logo_quiz_hardcore_games_played: 0,
  logo_quiz_hardcore_correct: 0,
  max_blitz_score: 0,
  country_code: null,
  avatar_url: null,
  is_pro: false,
  created_at: '2026-01-01T00:00:00.000Z',
};

export function makeProfile(overrides: Partial<ProfileFixture> = {}): ProfileFixture {
  return { ...DEFAULT, ...overrides };
}
