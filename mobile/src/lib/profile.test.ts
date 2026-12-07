import { logoAccuracy, playingSince } from './profile';

test('Logo Quiz accuracy is a whole percent, and null when no crest was answered', () => {
  expect(logoAccuracy(2, 3)).toBe(67);
  expect(logoAccuracy(0, 5)).toBe(0);
  expect(logoAccuracy(5, 5)).toBe(100);
  expect(logoAccuracy(0, 0)).toBeNull();
  expect(logoAccuracy(7, 5)).toBe(100);
});

test('playing since the month and year', () => {
  expect(playingSince('2026-12-07T10:00:00Z')).toBe('Playing since December 2026');
  expect(playingSince('2026-08-01T00:00:00.123456+00:00')).toBe('Playing since August 2026');
  expect(playingSince('2026-13-01T00:00:00Z')).toBeNull();
  expect(playingSince('nope')).toBeNull();
});
