import { ErrorCode } from 'expo-iap';

import type { PackCredit } from '../api/iap';
import { ApiError } from './api';
import { PACKS, isEarlierPurchase, isPack, packConfirmation, packState, retryWait, storeErrorState } from './packs';

const credit = (over: Partial<PackCredit> = {}): PackCredit => ({
  success: true,
  purchaseType: 'consumable',
  points_granted: 550,
  remaining_points: 600,
  idempotent: false,
  ...over,
});
const failed = (status: number, code?: string) => ({ error: new ApiError(status, code, 'x') });
const pack550 = PACKS[2];

test('five packs in price order, each split adding up to its Stepover Points', () => {
  expect(PACKS.map((p) => p.id)).toEqual([
    'stepovr_points_100',
    'stepovr_points_210',
    'stepovr_points_550',
    'stepovr_points_1200',
    'stepovr_points_2800',
  ]);
  expect(PACKS.map((p) => [p.points, p.bonus])).toEqual([[100, 0], [210, 10], [550, 50], [1200, 200], [2800, 800]]);
  for (const p of PACKS) expect(p.base + p.bonus).toBe(p.points);
});

test('only the five packs pass the guard', () => {
  expect(isPack('stepovr_points_1200')).toBe(true);
  expect(isPack('stepovr_pro_yearly')).toBe(false);
  expect(isPack('stepovr_points_250')).toBe(false);
});

test('credited and already credited finish the purchase', () => {
  expect(packConfirmation({ credit: credit() })).toEqual({ status: 'entitled', alreadyGranted: false });
  expect(packConfirmation({ credit: credit({ points_granted: 0, idempotent: true }) })).toEqual({
    status: 'entitled',
    alreadyGranted: true,
  });
});

test('claimed by another account finishes it: the ledger already holds the credit', () => {
  expect(packConfirmation(failed(409, 'TRANSACTION_ALREADY_CLAIMED'))).toEqual({
    status: 'ownership_conflict',
    alreadyGranted: true,
  });
});

test('every answer that is not a credit keeps the purchase unfinished', () => {
  // Still being validated: the server holds its lock for 60 seconds.
  expect(packConfirmation(failed(409, 'VALIDATION_IN_PROGRESS'))).toEqual({ status: 'verification_delayed', retryAfterMs: 60_000 });
  // Rejected by Apple, or not yet known to Apple.
  expect(packConfirmation(failed(400))).toEqual({ status: 'verification_delayed', retryAfterMs: 10_000 });
  // Server errors, an expired session, a network failure.
  for (const answer of [failed(503), failed(500), failed(401), { error: new TypeError('Network request failed') }]) {
    expect(packConfirmation(answer)).toEqual({ status: 'verification_delayed', retryAfterMs: 30_000 });
  }
  // A success that carries no credit (the server's Pro reply shape).
  const notAPack = { success: true, purchaseType: 'lifetime', idempotent: true } as unknown as PackCredit;
  expect(packConfirmation({ credit: notAPack })).toEqual({ status: 'verification_delayed', retryAfterMs: 30_000 });
});

test('what the Shop draws after the flow settled a purchase', () => {
  expect(packState(pack550, { status: 'entitled', alreadyGranted: false }, credit(), false)).toEqual({ kind: 'done', points: 550 });
  const replay = credit({ points_granted: 0, idempotent: true });
  expect(packState(pack550, { status: 'entitled', alreadyGranted: true }, replay, false)).toEqual({ kind: 'done', points: 550 });
  expect(packState(pack550, { status: 'entitled', alreadyGranted: true }, undefined, false)).toBeNull();
  expect(packState(pack550, { status: 'store_pending' }, undefined, false)).toEqual({ kind: 'waiting' });
  // A refunded purchase is finished uncredited: nothing to show.
  expect(packState(pack550, { status: 'invalid', reason: 'revoked', recovered: true }, undefined, false)).toEqual({ kind: 'idle' });
  expect(packState(pack550, { status: 'ownership_conflict', alreadyGranted: true }, undefined, false)).toMatchObject({
    kind: 'failed',
    retry: false,
  });
  // The same purchase, already shown credited to the previous player: the next player's pack is left alone.
  expect(packState(pack550, { status: 'ownership_conflict', alreadyGranted: true }, undefined, true)).toBeNull();
  for (const status of [
    { status: 'verification_delayed', retryAfterMs: 60_000 } as const,
    { status: 'failed', error: new Error('timeout') } as const,
  ]) {
    expect(packState(pack550, status, undefined, false)).toMatchObject({ kind: 'failed', retry: false });
    // A purchase already shown credited (a finish retry that met the server's lock) keeps its credited look.
    expect(packState(pack550, status, undefined, true)).toBeNull();
  }
});

test('a cancel is no error and Ask to Buy waits', () => {
  expect(storeErrorState({ code: ErrorCode.UserCancelled })).toEqual({ kind: 'idle' });
  expect(storeErrorState({ code: ErrorCode.DeferredPayment })).toEqual({ kind: 'waiting' });
  expect(storeErrorState({ code: ErrorCode.Pending })).toEqual({ kind: 'waiting' });
  expect(storeErrorState({ code: ErrorCode.NetworkError })).toMatchObject({ kind: 'failed', retry: true });
  expect(storeErrorState(new Error('x'))).toMatchObject({ kind: 'failed', retry: true });
});

test('an older purchase of a pack does not settle the one just started', () => {
  const tap = 1_800_000_000_000;
  expect(isEarlierPurchase(tap - 60 * 60_000, tap)).toBe(true);
  // Device clocks run ahead of the store's purchase time.
  expect(isEarlierPurchase(tap - 5 * 60_000, tap)).toBe(false);
  expect(isEarlierPurchase(tap + 2_000, tap)).toBe(false);
});

test('a credit StoreKit could not finish is tried again, like a delayed or failed one', () => {
  // Not before the server's 60-second validation lock on that purchase has passed.
  expect(retryWait({ status: 'entitled', alreadyGranted: false, finishError: new Error('finish') })).toBe(60_000);
  expect(retryWait({ status: 'verification_delayed', retryAfterMs: 10_000 })).toBe(10_000);
  expect(retryWait({ status: 'failed', error: new Error('timeout') })).toBe(30_000);
  expect(retryWait({ status: 'entitled', alreadyGranted: false })).toBeNull();
  expect(retryWait({ status: 'store_pending' })).toBeNull();
});
