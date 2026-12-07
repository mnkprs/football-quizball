import { ordinal, scoreSide } from './profile-score-card';

// Only the words are tested here: reanimated's native init fails under jest.
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'View' } }));
jest.mock('@/lib/motion', () => ({ useMotion: () => ({}) }));
jest.mock('./art', () => ({ art: {} }));

test('ordinals', () => {
  expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual([
    '1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th',
  ]);
});

test('a place shows only when given; otherwise the runs and best', () => {
  expect(scoreSide({ score: 340, place: 3, sessions: 4, best: 120 })).toEqual({
    top: '#3',
    bottom: 'On the Board',
    placed: true,
    label: 'Score this week 340, 3rd on the Board',
  });
  expect(scoreSide({ score: 340, place: null, sessions: 4, best: 120 })).toEqual({
    top: '4 runs',
    bottom: 'Best 120',
    placed: false,
    label: 'Score this week 340, 4 runs, best 120',
  });
  expect(scoreSide({ score: 80, place: null, sessions: 1, best: 80 }).top).toBe('1 run');
});

test('a Score past 999 is read with its comma', () => {
  expect(scoreSide({ score: 1200, place: null, sessions: 9, best: 1050 })).toMatchObject({
    bottom: 'Best 1,050',
    label: 'Score this week 1,200, 9 runs, best 1,050',
  });
});

test('a brand-new player reads 0 runs and a dash, never Best 0', () => {
  expect(scoreSide({ score: 0, place: null, sessions: 0, best: 0 })).toEqual({
    top: '0 runs',
    bottom: 'Best –',
    placed: false,
    label: 'Score this week 0, no runs yet',
  });
});
