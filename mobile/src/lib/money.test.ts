import { readAfter, withReply } from './money';

jest.mock('./supabase', () => ({ api: jest.fn(), supabase: {} }));
jest.mock('./session', () => ({ useSession: () => ({ session: null }) }));

const wallet = (userId: string) => ({
  userId,
  points: 0,
  charges: { fifty_fifty: 2 },
  catalog: null,
  freezes: 0,
  freezeUsedOn: null,
});

test("a reply that lands after a sign-out or switch never reaches the next player's wallet", () => {
  const guest = wallet('guest');
  expect(withReply(guest, 'a', { points: 250, freezes: 1 })).toBe(guest);
  expect(withReply(guest, undefined, { points: 250 })).toBe(guest);
  expect(withReply(guest, 'guest', { points: 250, freezes: 1, charges: { fifty_fifty: -1 } })).toEqual({ ...guest, points: 250, freezes: 1 });
});

test('every count reply is followed by a read, so an older reply cannot leave a used charge shown', () => {
  expect(readAfter({ charges: { fifty_fifty: 0 } })).toBe(true);
  expect(readAfter({ points: 10 })).toBe(true);
  expect(readAfter({ freezes: 2 })).toBe(false);
});
