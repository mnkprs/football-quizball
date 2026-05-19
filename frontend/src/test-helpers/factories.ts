// Frontend fixture factories — mirror the backend shapes so a single profile
// id can flow from a backend spec into a frontend spec via shared mocks.

export interface ProfileFixture {
  id: string;
  username: string;
  elo: number;
  games_played: number;
  is_pro: boolean;
}

export interface MatchFixture {
  id: string;
  player1_id: string;
  player2_id: string | null;
  winner_id: string | null;
  player1_score: number;
  player2_score: number;
  match_mode: string;
  played_at: string;
}

export interface QuestionFixture {
  id: string;
  category: string;
  difficulty: number;
  prompt: string;
  correct_answer: string;
  distractors: string[];
}

const PROFILE_DEFAULT: ProfileFixture = {
  id: '00000000-0000-0000-0000-000000000001',
  username: 'test-user',
  elo: 1000,
  games_played: 0,
  is_pro: false,
};

const MATCH_DEFAULT: MatchFixture = {
  id: '00000000-0000-0000-0000-0000000000aa',
  player1_id: '00000000-0000-0000-0000-000000000001',
  player2_id: '00000000-0000-0000-0000-000000000002',
  winner_id: '00000000-0000-0000-0000-000000000001',
  player1_score: 5,
  player2_score: 3,
  match_mode: 'duel',
  played_at: '2026-01-01T00:00:00.000Z',
};

const QUESTION_DEFAULT: QuestionFixture = {
  id: '00000000-0000-0000-0000-0000000000c1',
  category: 'PLAYER',
  difficulty: 1100,
  prompt: 'Which club did Lionel Messi join in 2021?',
  correct_answer: 'Paris Saint-Germain',
  distractors: ['Manchester City', 'Inter Milan', 'Bayern Munich'],
};

export function makeProfile(overrides: Partial<ProfileFixture> = {}): ProfileFixture {
  return { ...PROFILE_DEFAULT, ...overrides };
}

export function makeMatch(overrides: Partial<MatchFixture> = {}): MatchFixture {
  return { ...MATCH_DEFAULT, ...overrides };
}

export function makeQuestion(overrides: Partial<QuestionFixture> = {}): QuestionFixture {
  return { ...QUESTION_DEFAULT, ...overrides };
}
