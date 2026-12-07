import { ErrorCode, isUserCancelledError, type PurchaseConfirmation, type PurchaseFlowStatus } from 'expo-iap';
import { PURCHASE_REQUEST_CLOCK_SKEW_MS } from 'expo-iap/build/purchase-flow-core';

import type { PackCredit } from '../api/iap';
import { ApiError } from './api';

/** The five Stepover Points packs, cheapest first. `points` is what the server's POINTS_PACKS credits; `base + bonus` is the same total, split for display. */
export const PACKS = [
  { id: 'stepovr_points_100', points: 100, base: 100, bonus: 0 },
  { id: 'stepovr_points_210', points: 210, base: 200, bonus: 10 },
  { id: 'stepovr_points_550', points: 550, base: 500, bonus: 50 },
  { id: 'stepovr_points_1200', points: 1200, base: 1000, bonus: 200 },
  { id: 'stepovr_points_2800', points: 2800, base: 2000, bonus: 800 },
] as const;

export type Pack = (typeof PACKS)[number];
export type PackId = Pack['id'];

/** The only product ids the app may ask the App Store for or send the server. */
export const isPack = (productId: string): productId is PackId => PACKS.some((p) => p.id === productId);

/**
 * The server's answer to one pack purchase, as the purchase flow reads it. Only `entitled` and
 * `ownership_conflict` with `alreadyGranted` finish the transaction; every other answer keeps it
 * unfinished, so the App Store delivers it again and no paid purchase goes uncredited.
 */
export function packConfirmation(answer: { credit: PackCredit } | { error: unknown }): PurchaseConfirmation {
  if ('credit' in answer) {
    const { success, purchaseType, remaining_points, idempotent } = answer.credit;
    return success === true && purchaseType === 'consumable' && typeof remaining_points === 'number'
      ? { status: 'entitled', alreadyGranted: idempotent === true }
      : { status: 'verification_delayed', retryAfterMs: 30_000 };
  }
  const { error } = answer;
  if (!(error instanceof ApiError)) return { status: 'verification_delayed', retryAfterMs: 30_000 };
  // The ledger already credited this transaction to another account (a Guest lost on reinstall): finishing loses nothing.
  if (error.code === 'TRANSACTION_ALREADY_CLAIMED') return { status: 'ownership_conflict', alreadyGranted: true };
  // The server keeps its 60-second lock even after a success, so the next try gets the idempotent replay.
  if (error.code === 'VALIDATION_IN_PROGRESS') return { status: 'verification_delayed', retryAfterMs: 60_000 };
  // Apple can answer "not found" for a moment right after a purchase; a real rejection stays unfinished, never thrown away.
  if (error.status === 400) return { status: 'verification_delayed', retryAfterMs: 10_000 };
  return { status: 'verification_delayed', retryAfterMs: 30_000 };
}

/** What the Shop draws for one pack. `done.points` is the Stepover Points this purchase credited. */
export type PackState =
  | { kind: 'idle' }
  | { kind: 'buying' }
  /** Ask to Buy: the App Store holds the purchase until someone approves it. */
  | { kind: 'waiting' }
  | { kind: 'done'; points: number }
  /** `retry`: whether tapping the pack again makes sense. False when the player may already have paid. */
  | { kind: 'failed'; reason: string; retry: boolean };

const notCreditedYet: PackState = {
  kind: 'failed',
  reason: 'Payment received. Your Stepover Points will be added as soon as the purchase is confirmed.',
  retry: false,
};

/**
 * The pack's state after the purchase flow settled it; null for a repeat delivery of a purchase already shown.
 * `credited`: this transaction was already shown credited, so a later answer that is not a credit changes nothing.
 */
export function packState(pack: Pack, status: PurchaseFlowStatus, credit: PackCredit | undefined, credited: boolean): PackState | null {
  switch (status.status) {
    case 'entitled':
      // A replay credits nothing new; this purchase was credited the full pack before.
      return credit ? { kind: 'done', points: credit.idempotent ? pack.points : credit.points_granted } : null;
    case 'store_pending':
      return { kind: 'waiting' };
    case 'ownership_conflict':
      // Shown credited to the player before this one (its StoreKit finish failed): theirs, so this player's pack stays as it is.
      return credited ? null : { kind: 'failed', reason: 'This purchase was already added to another Stepover account.', retry: false };
    // Refunded by Apple: finished without a credit, so nothing was paid for.
    case 'invalid':
      return { kind: 'idle' };
    default:
      return credited ? null : notCreditedYet;
  }
}

/**
 * How long until the flow tries a purchase again; null when it is settled. A credit whose StoreKit finish failed is
 * retried too: the server replays it without crediting again, and the flow finishes it then.
 */
export function retryWait(status: PurchaseFlowStatus): number | null {
  if (status.status === 'verification_delayed') return status.retryAfterMs;
  if ('finishError' in status && status.finishError !== undefined) {
    // The server keeps its 60-second validation lock (iap:validate:<platform>:<user>:<transaction>) after a credit; sooner is "in progress".
    return 60_000;
  }
  return status.status === 'failed' ? 30_000 : null;
}

/** Whether a purchase is older than the one the player started at `startedAt`, by expo-iap's own request-matching rule. */
export const isEarlierPurchase = (transactionDate: number, startedAt: number) =>
  transactionDate < startedAt - PURCHASE_REQUEST_CLOCK_SKEW_MS;

/** The pack's state after the App Store refused or stopped a purchase request. */
export function storeErrorState(error: unknown): PackState {
  if (isUserCancelledError(error)) return { kind: 'idle' };
  const code = (error as { code?: unknown } | null)?.code;
  if (code === ErrorCode.DeferredPayment || code === ErrorCode.Pending) return { kind: 'waiting' };
  return { kind: 'failed', reason: 'The App Store could not complete the purchase.', retry: true };
}
