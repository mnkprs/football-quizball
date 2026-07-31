import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import {
  AD_FUNDABLE_POWERS,
  AdFundablePower,
  POINTS_VALUES,
} from '../stepovr/stepovr.constants';

export interface PowerIntentResult {
  intent_id: string;
  remaining_today: number;
}

export interface PowerChargeGrantResult {
  granted: boolean;
  duplicate?: boolean;
  cap_reached?: boolean;
  power?: string;
  charges?: number;
  remaining_today?: number;
  error?: string;
}

/**
 * Watch-ad-for-a-power-charge (Monetization v3 Phase 3, advisory §4).
 *
 * The INTENT TOKEN dance: before showing a rewarded ad the client POSTs
 * /api/ads/power-intent naming a power; we record (user, power, 10-min expiry)
 * server-side and hand back only an opaque intent id. AdMob's SSV customData
 * carries that id (or nothing — the grant RPC falls back to the user's most
 * recent live intent), so the power granted is always the one the SERVER
 * recorded, never a client-named string riding customData.
 *
 * Registering an intent grants NOTHING. The +1 charge moves exclusively in
 * grant_power_charge_from_ad, invoked from the signature-verified SSV callback
 * (AdsSsvService.handlePowerCallback) — there is deliberately no
 * client-callable grant path.
 */
@Injectable()
export class AdsPowerService {
  private readonly logger = new Logger(AdsPowerService.name);

  constructor(private readonly supabase: SupabaseService) {}

  /** True when the power may be ad-funded (cheap powers only — advisory §4). */
  isAdFundable(power: string): power is AdFundablePower {
    return (AD_FUNDABLE_POWERS as readonly string[]).includes(power);
  }

  /**
   * How many charge-grant ads the user may still redeem today: the min of the
   * charge-specific cap (2/day) and the SHARED 5-rewarded-ads/day pool.
   * Day boundary comes from the DB (power_ad_remaining_today uses
   * CURRENT_DATE) so it can never disagree with the grant RPCs.
   */
  async remainingToday(userId: string): Promise<number> {
    const { data, error } = await this.supabase.client.rpc(
      'power_ad_remaining_today',
      { p_user_id: userId },
    );
    if (error) {
      this.logger.error(`power_ad_remaining_today RPC failed: ${error.message}`);
      throw new Error(`power_ad_remaining_today failed: ${error.message}`);
    }
    const counts = (data ?? {}) as {
      charge_grants_today?: number;
      ads_today?: number;
    };
    const chargeLeft =
      POINTS_VALUES.POWER_AD_DAILY_CAP - (counts.charge_grants_today ?? 0);
    const poolLeft =
      POINTS_VALUES.AD_REWARD_DAILY_CAP - (counts.ads_today ?? 0);
    return Math.max(Math.min(chargeLeft, poolLeft), 0);
  }

  /**
   * Register an ad-intent for `power`. Returns null when the daily allowance
   * is exhausted (the controller maps that to 409 cap_reached) — no intent is
   * recorded, so the user is told BEFORE watching an ad that can't pay out.
   * The power must already be validated via isAdFundable by the caller.
   */
  async createIntent(
    userId: string,
    power: AdFundablePower,
  ): Promise<PowerIntentResult | null> {
    const remaining = await this.remainingToday(userId);
    if (remaining <= 0) return null;

    // Prune this user's dead intents (consumed, or expired beyond the grant
    // path's 1-hour grace) before inserting: intents are minted per tap with
    // no grant-side bound, so without this a looping client grows the table
    // ~14k rows/day forever and degrades the most-recent-live fallback scan.
    await this.supabase.client
      .from('ad_power_intents')
      .delete()
      .eq('user_id', userId)
      .or(
        'consumed_at.not.is.null,expires_at.lt.' +
          new Date(Date.now() - 3600_000).toISOString(),
      );

    const { data, error } = await this.supabase.client
      .from('ad_power_intents')
      .insert({ user_id: userId, power })
      .select('id')
      .single();
    if (error || !data?.id) {
      this.logger.error(
        `ad_power_intents insert failed: ${error?.message ?? 'no id returned'}`,
      );
      throw new Error('intent_insert_failed');
    }
    return { intent_id: data.id as string, remaining_today: remaining };
  }

  /**
   * Apply the SSV-verified +1 charge grant. Caps and the power allowlist are
   * enforced in SQL; this only relays. Throws on RPC error so the SSV handler
   * returns 500 and AdMob retries a transient failure.
   */
  async grantChargeFromAd(
    userId: string,
    transactionId: string,
    intentId: string | null,
  ): Promise<PowerChargeGrantResult> {
    const { data, error } = await this.supabase.client.rpc(
      'grant_power_charge_from_ad',
      {
        p_user_id: userId,
        p_tx_id: transactionId,
        p_intent_id: intentId,
        p_charge_daily_cap: POINTS_VALUES.POWER_AD_DAILY_CAP,
        p_pool_daily_cap: POINTS_VALUES.AD_REWARD_DAILY_CAP,
      },
    );
    if (error) {
      this.logger.error(`grantPowerChargeFromAd RPC failed: ${error.message}`);
      throw new Error(`grant_power_charge_from_ad failed: ${error.message}`);
    }
    return (data ?? { granted: false, error: 'unknown' }) as PowerChargeGrantResult;
  }
}
