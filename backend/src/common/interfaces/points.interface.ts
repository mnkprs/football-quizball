/**
 * Stepover Points ledger types (Monetization v2 Phase 1).
 * Mirrors the JSONB shapes returned by the grant_points / spend_points RPCs
 * in supabase/migrations/20260703000000_points_ledger.sql.
 */

/** Ledger reason codes — keep in sync with the migration's comment block. */
export type PointsReason =
  | 'streak_claim'
  | 'ad_reward'
  | 'achievement'
  | 'tier_promotion'
  | 'quiz_drip'
  | 'power_recharge'
  | 'streak_freeze'
  | 'quiz_unlock'
  | 'logo_unlock'
  | 'duel_bonus'
  | 'pack_purchase'
  | 'refund'
  | 'admin_adjust'
  /** One-time tiered grant when Pro is first activated (20260825 migration). */
  | 'pro_welcome'
  /** Pro's +50% on an earned faucet credit — its own row beside the base grant. */
  | 'pro_bonus'
  /** Buying back a broken logo-quiz streak (20261204 migration). */
  | 'streak_save';

/** JSONB verdict of grant_points / spend_points. */
export interface PointsMutationResult {
  success: boolean;
  /** Set on replayed idempotency keys — the original outcome, nothing moved. */
  idempotent?: boolean;
  granted?: number;
  spent?: number;
  remaining_points?: number;
  error?:
    | 'invalid_amount'
    | 'user_not_found'
    | 'insufficient_points'
    | 'rpc_failed'
    | 'unknown';
  available?: number;
  required?: number;
}

/** One points_ledger row as read back for the user-facing history. */
export interface PointsLedgerEntry {
  id: number;
  delta: number;
  balance_after: number;
  reason: string;
  ref_id: string | null;
  created_at: string;
}
