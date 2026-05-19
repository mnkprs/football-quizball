// Typed builder for `question_pool` rows. Default shape covers a single
// trivia question — specs that exercise logo / guess-score / multi-choice
// flows should override the type-specific fields.

export interface QuestionFixture {
  id: string;
  category: string;
  difficulty: number;
  era: string | null;
  prompt: string;
  correct_answer: string;
  distractors: string[];
  tags: string[];
  times_correct: number;
  times_wrong: number;
  times_timed_out: number;
  response_ms: number | null;
  created_at: string;
}

const DEFAULT: QuestionFixture = {
  id: '00000000-0000-0000-0000-0000000000c1',
  category: 'PLAYER',
  difficulty: 1100,
  era: 'modern',
  prompt: 'Which club did Lionel Messi join in 2021?',
  correct_answer: 'Paris Saint-Germain',
  distractors: ['Manchester City', 'Inter Milan', 'Bayern Munich'],
  tags: ['lionel-messi', 'psg', 'ligue-1'],
  times_correct: 0,
  times_wrong: 0,
  times_timed_out: 0,
  response_ms: null,
  created_at: '2026-01-01T00:00:00.000Z',
};

export function makeQuestion(overrides: Partial<QuestionFixture> = {}): QuestionFixture {
  return { ...DEFAULT, ...overrides };
}
