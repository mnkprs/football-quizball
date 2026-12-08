import { api } from '../lib/supabase';
import {
  endLogoQuizRun,
  getClubNames,
  getLogoQuestion,
  newLogoQuizRunId,
  saveRunStreak,
  submitLogoAnswer,
} from './logo-quiz';

jest.mock('../lib/supabase', () => ({ api: jest.fn(async () => ({})) }));
const mockApi = api as jest.Mock;

beforeEach(() => mockApi.mockClear());

test('run id matches the server format', () => {
  expect(newLogoQuizRunId()).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
});

test('fetches a crest for the run and the club names', async () => {
  await getLogoQuestion('run_1234');
  await getClubNames();
  expect(mockApi.mock.calls).toEqual([['/api/logo-quiz/question?session_id=run_1234', { deadline: false }], ['/api/logo-quiz/teams']]);
});

test('posts an answer, a Streak Saver and the run end', async () => {
  await submitLogoAnswer('run_1234', 'q1', 'Ajax');
  await saveRunStreak('run_1234');
  await endLogoQuizRun('run_1234', 4, 6);
  expect(mockApi.mock.calls).toEqual([
    ['/api/logo-quiz/answer', { body: { question_id: 'q1', answer: 'Ajax', timed_out: false, session_id: 'run_1234' } }],
    ['/api/logo-quiz/streak/save', { body: { session_id: 'run_1234' } }],
    [
      '/api/logo-quiz/check-achievements',
      { body: { session_correct: 4, session_answered: 6, session_id: 'run_1234' } },
    ],
  ]);
});
