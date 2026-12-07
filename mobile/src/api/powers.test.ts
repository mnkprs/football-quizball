import { api } from '../lib/supabase';
import { activatePower, getPowers, offered, rechargePower, type PowerDef, type Powers } from './powers';

jest.mock('../lib/supabase', () => ({ api: jest.fn(async () => ({})) }));
const mockApi = api as jest.Mock;

test('reads, uses and recharges Powers', async () => {
  await getPowers();
  await activatePower({ power: 'fifty_fifty', mode: 'solo', questionId: 'q1' });
  await activatePower({ power: 'league_clue', mode: 'logo_quiz', questionId: 'c1' });
  await rechargePower({ power: 'letter_reveal', bundle: 5, requestId: 'rabcdefgh' });
  expect(mockApi.mock.calls).toEqual([
    ['/api/powers'],
    ['/api/powers/use', { body: { power: 'fifty_fifty', mode: 'solo', questionId: 'q1' } }],
    ['/api/powers/use', { body: { power: 'league_clue', mode: 'logo_quiz', questionId: 'c1' } }],
    ['/api/powers/recharge', { body: { power: 'letter_reveal', bundle: 5, requestId: 'rabcdefgh' } }],
  ]);
});

const def = (over: Partial<PowerDef> = {}): PowerDef => ({ bundles: { 1: 25, 5: 105, 15: 260 }, available: true, modes: ['logo_quiz'], ...over });

test('Clue is offered only when the catalog lists it, available, for Logo Quiz', () => {
  // Today's server: no league_clue in the catalog.
  const before: Powers['catalog'] = { letter_reveal: def({ bundles: { 1: 35, 5: 150, 15: 370 }, modes: ['logo_quiz', 'duel_logo'] }) };
  expect(offered(before, 'league_clue', 'logo_quiz')).toBe(false);
  expect(offered(before, 'letter_reveal', 'logo_quiz')).toBe(true);
  expect(offered({ ...before, league_clue: def() }, 'league_clue', 'logo_quiz')).toBe(true);
  expect(offered({ league_clue: def({ available: false }) }, 'league_clue', 'logo_quiz')).toBe(false);
  expect(offered({ league_clue: def() }, 'league_clue', 'solo')).toBe(false);
  expect(offered(null, 'league_clue', 'logo_quiz')).toBe(false);
});
