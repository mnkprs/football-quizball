import { num } from './format';

test('thousands get a comma, smaller numbers do not', () => {
  expect(num(2800)).toBe('2,800');
  expect(num(999)).toBe('999');
  expect(num(-1200)).toBe('-1,200');
});
