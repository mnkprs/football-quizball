import { api } from '../lib/supabase';
import { getDailyMetadata, getDailyQuestions, loadDailyProgress, saveDailyProgress, submitDailyAnswer, utcDate } from './daily';

jest.mock('../lib/supabase', () => ({ api: jest.fn() }));
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
const mockApi = api as jest.Mock;

test('unwraps the questions, reads the metadata and posts an answer by index', async () => {
  const q = { question_text: 'Q', correct_answer: 'A', choices: ['A', 'B', 'C'], explanation: '' };
  const meta = { count: 10, resetsAt: '2026-12-06T00:00:00.000Z' };
  mockApi.mockResolvedValueOnce({ questions: [q] }).mockResolvedValueOnce(meta).mockResolvedValueOnce(null);

  await expect(getDailyQuestions()).resolves.toEqual([q]);
  await expect(getDailyMetadata()).resolves.toEqual(meta);
  await expect(submitDailyAnswer(0, 'A')).resolves.toBeNull();
  expect(mockApi.mock.calls).toEqual([
    ['/api/daily/questions'],
    ['/api/daily/metadata'],
    ['/api/daily/answer', { body: { question_index: 0, answer: 'A' }, empty: true }],
  ]);
});

test('the day is the UTC date', () => {
  expect(utcDate(new Date('2026-12-05T23:59:59-05:00'))).toBe('2026-12-06');
});

test('progress is kept per player for one day only', async () => {
  await expect(loadDailyProgress('u1', '2026-12-05')).resolves.toEqual({ answered: 0, correct: 0 });

  await saveDailyProgress('u1', '2026-12-05', { answered: 4, correct: 3 });
  await expect(loadDailyProgress('u1', '2026-12-05')).resolves.toEqual({ answered: 4, correct: 3 });
  await expect(loadDailyProgress('u1', '2026-12-06')).resolves.toEqual({ answered: 0, correct: 0 });
  await expect(loadDailyProgress('u2', '2026-12-05')).resolves.toEqual({ answered: 0, correct: 0 });

  // A choice sent but not yet graded is kept until the graded counts overwrite it.
  await saveDailyProgress('u1', '2026-12-05', { answered: 4, correct: 3, pending: { index: 4, choice: 'B' } });
  await expect(loadDailyProgress('u1', '2026-12-05')).resolves.toStrictEqual({ answered: 4, correct: 3, pending: { index: 4, choice: 'B' } });
  await saveDailyProgress('u1', '2026-12-05', { answered: 5, correct: 3 });
  await expect(loadDailyProgress('u1', '2026-12-05')).resolves.toStrictEqual({ answered: 5, correct: 3 });
});
