import { api, supabase } from '../lib/supabase';

/** POST /api/streak/freeze/purchase. 409s: bank_full (with `banked`; the bank holds 2) and insufficient_points. */
export type FreezePurchaseResult = { banked: number; remaining_points: number };

/** Buys one Streak Freeze. Reuse `requestId` on a retry: the server then replays instead of charging again. */
export function purchaseFreeze(requestId: string): Promise<FreezePurchaseResult> {
  return api('/api/streak/freeze/purchase', { body: { requestId } });
}

/** The player's own user_streak_freezes row (no endpoint returns it). A missing row means none held. */
export async function getStreakFreezes(userId: string): Promise<{ banked: number; last_freeze_used_on: string | null }> {
  const { data, error } = await supabase
    .from('user_streak_freezes')
    .select('banked, last_freeze_used_on')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ?? { banked: 0, last_freeze_used_on: null };
}
