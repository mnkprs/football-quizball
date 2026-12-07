import { api } from '../lib/supabase';

/** POST /api/subscription/validate-receipt's answer for a Stepover Points pack. `points_granted` is 0 when this purchase was credited before (`idempotent`). */
export type PackCredit = {
  success: true;
  purchaseType: 'consumable';
  points_granted: number;
  remaining_points: number;
  idempotent: boolean;
};

/** Asks the server to credit one App Store pack purchase; it fetches the transaction from Apple and credits it once. */
export function creditPack(productId: string, transactionId: string): Promise<PackCredit> {
  return api('/api/subscription/validate-receipt', { body: { platform: 'ios', productId, transactionId } });
}
