import { discLetter } from './letter-disc';

test('the first letter or digit, uppercased', () => {
  expect(discLetter('marios_10')).toBe('M');
  expect(discLetter('xX_GoalMachine_99_Xx')).toBe('X');
  expect(discLetter('player_3f9a1c2e')).toBe('P');
  expect(discLetter('_9ine')).toBe('9');
  expect(discLetter('__ñandú')).toBe('Ñ');
});

test('a name with no letter or digit shows its first character; an empty name shows nothing', () => {
  expect(discLetter('___')).toBe('_');
  expect(discLetter('')).toBe('');
});
