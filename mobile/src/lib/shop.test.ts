import type { PowerDef, Powers } from '../api/powers';
import { ApiError } from './api';
import { PACKS, type PackState } from './packs';
import { amount, bankFull, bonusLine, freezeLook, optionLook, packLook, packShown, powerSections, saverOffer } from './shop';

// lib/shop reads `offered` from the API module, which builds the Supabase client.
jest.mock('./supabase', () => ({ api: jest.fn() }));

test('amounts and bonus lines use thousands separators; no bonus line without a bonus', () => {
  expect(amount(100)).toBe('100');
  expect(amount(2800)).toBe('2,800');
  expect(amount(1234567)).toBe('1,234,567');
  expect(bonusLine({ base: 2000, bonus: 800 })).toBe('2,000 + 800 bonus');
  expect(bonusLine({ base: 100, bonus: 0 })).toBeNull();
});

test('a pack row shows the price button at rest, flat while another pack is bought', () => {
  expect(packLook('ready', { kind: 'idle' }, false, false)).toEqual({ kind: 'price', locked: false, problem: null });
  expect(packLook('ready', { kind: 'idle' }, true, false)).toEqual({ kind: 'price', locked: true, problem: null });
  expect(packLook('loading', { kind: 'idle' }, false, false)).toEqual({ kind: 'loading' });
  expect(packLook('ready', { kind: 'buying' }, false, false)).toEqual({ kind: 'buying' });
});

test('a pack that may already be paid offers no button; a refused one offers it again with the reason', () => {
  expect(packLook('ready', { kind: 'waiting' }, false, false)).toEqual({
    kind: 'note',
    lead: 'Waiting for approval.',
    text: 'Your Stepover Points arrive when it is approved.',
  });
  const paid = 'Payment received. Your Stepover Points will be added as soon as the purchase is confirmed.';
  expect(packLook('ready', { kind: 'failed', reason: paid, retry: false }, false, false)).toEqual({
    kind: 'note',
    lead: 'Payment received.',
    text: 'Your Stepover Points will be added as soon as the purchase is confirmed.',
  });
  const other = 'This purchase was already added to another Stepover account.';
  expect(packLook('ready', { kind: 'failed', reason: other, retry: false }, false, false)).toEqual({ kind: 'note', lead: other, text: '' });
  // Even while the prices reload: the note does not need a price.
  expect(packLook('loading', { kind: 'failed', reason: paid, retry: false }, false, false).kind).toBe('note');
  const refused = 'The App Store could not complete the purchase.';
  expect(packLook('ready', { kind: 'failed', reason: refused, retry: true }, false, false)).toEqual({
    kind: 'price',
    locked: false,
    problem: refused,
  });
});

test('done shows what was credited, then the price button comes back', () => {
  expect(packLook('ready', { kind: 'done', points: 550 }, false, false)).toEqual({ kind: 'done', points: 550 });
  expect(packLook('ready', { kind: 'done', points: 550 }, false, true)).toEqual({ kind: 'price', locked: false, problem: null });
});

test('rows: all five while loading, then only the priced packs', () => {
  expect(packShown('loading', null)).toBe(true);
  expect(packShown('ready', '$4.99')).toBe(true);
  expect(packShown('ready', null)).toBe(false);
  expect(packShown('unavailable', null)).toBe(false);
});

const def = (one: number, modes: string[]): PowerDef => ({ bundles: { 1: one, 5: one * 4, 15: one * 10 }, available: true, modes });
// Today's server: no league_clue.
const today: Powers['catalog'] = {
  fifty_fifty: def(40, ['solo']),
  double_points: def(50, ['solo', 'logo_quiz', 'duel', 'duel_logo']),
  letter_reveal: def(35, ['logo_quiz', 'duel_logo']),
  skip: def(60, ['duel', 'duel_logo']),
  time_plus: { ...def(30, []), available: false },
};

test('Shop Powers: three without Clue, Letter Reveal alone under Logo Quiz; four once the server lists it', () => {
  expect(powerSections(today)).toEqual([
    { tag: 'Solo Powers', powers: [{ power: 'fifty_fifty', price: 40 }, { power: 'double_points', price: 50 }] },
    { tag: 'Logo Quiz Powers', powers: [{ power: 'letter_reveal', price: 35 }] },
  ]);
  expect(powerSections({ ...today, league_clue: def(25, ['logo_quiz']) })).toEqual([
    { tag: 'Solo Powers', powers: [{ power: 'fifty_fifty', price: 40 }, { power: 'double_points', price: 50 }] },
    { tag: 'Logo Quiz Powers', powers: [{ power: 'letter_reveal', price: 35 }, { power: 'league_clue', price: 25 }] },
  ]);
  // A section with nothing available is not drawn.
  expect(powerSections({ ...today, letter_reveal: { ...def(35, ['logo_quiz']), available: false } }).map((s) => s.tag)).toEqual([
    'Solo Powers',
  ]);
});

test('one green at most: 1 charge is green, other covered options are second, the rest short', () => {
  expect(optionLook(1, 40, 450)).toEqual({ kind: 'main' });
  expect(optionLook(5, 170, 450)).toEqual({ kind: 'second' });
  expect(optionLook(15, 420, 450)).toEqual({ kind: 'second' });
  expect(optionLook(5, 170, 120)).toEqual({ kind: 'short', need: 50 });
  expect(optionLook(1, 40, 40)).toEqual({ kind: 'main' });
  expect(optionLook(1, 40, 10)).toEqual({ kind: 'short', need: 30 });
  // Unknown balance: offered, the server decides.
  expect(optionLook(15, 420, null)).toEqual({ kind: 'second' });
});

test('Streak Freeze: full at 2 held, short under 150, busy and bought win over both', () => {
  expect(freezeLook(0, 670, 'rest')).toEqual({ kind: 'get' });
  expect(freezeLook(1, 150, 'rest')).toEqual({ kind: 'get' });
  expect(freezeLook(1, 120, 'rest')).toEqual({ kind: 'short', need: 30 });
  expect(freezeLook(1, null, 'rest')).toEqual({ kind: 'get' });
  expect(freezeLook(2, 670, 'rest')).toEqual({ kind: 'full' });
  expect(freezeLook(2, 520, 'bought')).toEqual({ kind: 'bought' });
  expect(freezeLook(1, 670, 'busy')).toEqual({ kind: 'busy' });
});

test('bank_full gives the count held; anything else is not it', () => {
  expect(bankFull(new ApiError(409, 'bank_full', 'Conflict', { error: 'bank_full', banked: 2 }))).toBe(2);
  expect(bankFull(new ApiError(409, 'bank_full', 'Conflict', { error: 'bank_full' }))).toBeNull();
  expect(bankFull(new ApiError(409, 'insufficient_points', 'Conflict', { available: 10, required: 150 }))).toBeNull();
  expect(bankFull(new Error('offline'))).toBeNull();
});

const store = (states: Partial<Record<string, PackState>> = {}, price: (id: string) => string | null = () => '$0.99') =>
  PACKS.map((p) => ({ ...p, price: price(p.id), state: states[p.id] ?? { kind: 'idle' as const } }));

test('Streak Saver: the smallest pack that covers what is missing, below zero included; none past the largest', () => {
  expect(saverOffer(store(), 'ready', 20, null)?.pack.id).toBe('stepovr_points_100');
  expect(saverOffer(store(), 'ready', 100, null)?.pack.id).toBe('stepovr_points_100');
  // Balance -80 against a price of 30.
  expect(saverOffer(store(), 'ready', 110, null)?.pack.id).toBe('stepovr_points_210');
  expect(saverOffer(store(), 'ready', 2801, null)).toBeNull();
  expect(saverOffer(store(), 'ready', 20, null)?.look).toEqual({ kind: 'price', locked: false, problem: null });
});

test('Streak Saver: no offer without the App Store price of that pack', () => {
  expect(saverOffer(store({}, () => null), 'unavailable', 20, null)).toBeNull();
  expect(saverOffer(store({}, () => null), 'loading', 20, null)).toBeNull();
  // The store returned other packs but not this one.
  expect(saverOffer(store({}, (id) => (id === 'stepovr_points_100' ? null : '$1.99')), 'ready', 20, null)).toBeNull();
});

test("Streak Saver: a done or refused purchase this sheet did not start shows at rest; a received payment never offers paying again", () => {
  const paid = 'Payment received. Your Stepover Points will be added as soon as the purchase is confirmed.';
  const refused = 'The App Store could not complete the purchase.';
  const id = 'stepovr_points_100';
  const rest = { kind: 'price', locked: false, problem: null };
  expect(saverOffer(store({ [id]: { kind: 'done', points: 100 } }), 'ready', 20, null)?.look).toEqual(rest);
  // Paid in the Shop or an earlier offer, not yet confirmed: the note, no button.
  expect(saverOffer(store({ [id]: { kind: 'failed', reason: paid, retry: false } }), 'ready', 20, null)?.look).toEqual({
    kind: 'note',
    lead: 'Payment received.',
    text: 'Your Stepover Points will be added as soon as the purchase is confirmed.',
  });
  expect(saverOffer(store({ [id]: { kind: 'failed', reason: refused, retry: true } }), 'ready', 20, null)?.look).toEqual(rest);
  // Started here: the Shop's mapping, word for word.
  expect(saverOffer(store({ [id]: { kind: 'failed', reason: refused, retry: true } }), 'ready', 20, id)?.look).toEqual({
    ...rest,
    problem: refused,
  });
  expect(saverOffer(store({ [id]: { kind: 'failed', reason: paid, retry: false } }), 'ready', 20, id)?.look).toEqual({
    kind: 'note',
    lead: 'Payment received.',
    text: 'Your Stepover Points will be added as soon as the purchase is confirmed.',
  });
  // Credited but still short (the balance moved): offered again.
  expect(saverOffer(store({ [id]: { kind: 'done', points: 100 } }), 'ready', 20, id)?.look).toEqual(rest);
  expect(saverOffer(store({ [id]: { kind: 'buying' } }), 'ready', 20, id)?.look).toEqual({ kind: 'buying' });
});

test('Streak Saver: Ask to Buy says the Stepover Points stay after the 10 minutes; another purchase locks the button', () => {
  expect(saverOffer(store({ stepovr_points_100: { kind: 'waiting' } }), 'ready', 20, null)?.look).toEqual({
    kind: 'note',
    lead: 'Waiting for approval.',
    text: 'Your Stepover Points arrive when it is approved, and stay yours after the 10 minutes.',
  });
  expect(saverOffer(store({ stepovr_points_550: { kind: 'buying' } }), 'ready', 20, null)?.look).toEqual({
    kind: 'price',
    locked: true,
    problem: null,
  });
});
