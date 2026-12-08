import { api } from '../lib/supabase';
import { endSoloRun, getSoloQuestion, startSoloRun, submitSoloAnswer } from './solo';

jest.mock('../lib/supabase', () => ({ api: jest.fn(async () => ({})) }));
const mockApi = api as jest.Mock;

test('plays one normal-mode run', async () => {
  await startSoloRun();
  await getSoloQuestion('s1');
  await submitSoloAnswer('s1', 'q1', 'Pelé');
  await endSoloRun('s1');
  expect(mockApi.mock.calls).toEqual([
    ['/api/solo/session', { body: { mode: 'normal' } }],
    ['/api/solo/session/s1/next', { deadline: false }],
    ['/api/solo/session/s1/answer', { body: { question_id: 'q1', answer: 'Pelé' } }],
    ['/api/solo/session/s1/end', { method: 'POST' }],
  ]);
});
