import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { FeatureFlagsService } from '../config/feature-flags.service';
import {
  POWER_BUNDLES,
  POWER_BUNDLES_BY_ID,
  PowerBundleLine,
} from './power-bundles.constants';

/** What GET /api/powers/bundles serves per bundle — requiresDuelFlag stays
 *  server-side (the availability decision is already applied). */
export interface PublicPowerBundle {
  id: string;
  name: string;
  tag: string;
  contents: ReadonlyArray<PowerBundleLine>;
  listPrice: number;
  price: number;
  savePercent: number;
}

/**
 * Combined power bundles (Shop v2). One Points spend → several charge lines,
 * all inside the purchase_power_bundle RPC's single transaction. This service
 * owns the server side of the contract:
 *   • catalog (prices + contents) is code-side — the client only names an id
 *     and a per-tap requestId (the recharge idempotency contract)
 *   • bundles containing `skip` (duel-only power) are gated on the
 *     `powers.duel` feature flag BOTH in the GET catalog and — server-side,
 *     not just UI-hidden — with a 403 at purchase
 */
@Injectable()
export class PowerBundlesService {
  private readonly logger = new Logger(PowerBundlesService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly featureFlags: FeatureFlagsService,
  ) {}

  /** Catalog, filtered: duel bundles are listed only while powers.duel is ON. */
  async getBundles(): Promise<{ bundles: PublicPowerBundle[] }> {
    const duelOn = await this.featureFlags.powersEnabled('duel');
    const bundles = POWER_BUNDLES.filter(
      (bundle) => duelOn || !bundle.requiresDuelFlag,
    ).map(({ id, name, tag, contents, listPrice, price, savePercent }) => ({
      id,
      name,
      tag,
      contents,
      listPrice,
      price,
      savePercent,
    }));
    return { bundles };
  }

  /**
   * Purchase a bundle. Price and contents come from the code-side catalog —
   * never the client — and move atomically in SQL (one ledger spend + all
   * grants in the same transaction; replays return the prior outcome).
   */
  async purchase(
    userId: string,
    bundleId: string,
    requestId: string,
  ): Promise<{
    success: true;
    newBalance: number;
    granted: ReadonlyArray<PowerBundleLine>;
    charges: Record<string, number>;
  }> {
    const def = POWER_BUNDLES_BY_ID.get(bundleId);
    if (!def) throw new BadRequestException('unknown_bundle');

    // Server-side flag gate (the GET filter alone is decoration — a modded
    // client would simply POST anyway). Same verdict string as the duel
    // power path.
    if (def.requiresDuelFlag && !(await this.featureFlags.powersEnabled('duel'))) {
      throw new ForbiddenException('duel_powers_disabled');
    }

    const { data, error } = await this.supabase.client.rpc(
      'purchase_power_bundle',
      {
        p_user_id: userId,
        p_bundle_id: def.id,
        p_price: def.price,
        p_contents: def.contents,
        p_request_id: requestId,
      },
    );
    if (error) {
      this.logger.error(`purchase_power_bundle failed: ${error.message}`);
      throw new ServiceUnavailableException('Could not purchase bundle');
    }
    const result = (data ?? {}) as {
      success?: boolean;
      error?: string;
      available?: number;
      required?: number;
      charges?: Record<string, number>;
      new_balance?: number;
      remaining_points?: number;
    };
    if (!result.success) {
      // insufficient_points is the buy-flow 409, with { available, required }
      // for the client sheet — same mapping as recharge/cosmetics purchase.
      throw new ConflictException({
        error: result.error ?? 'purchase_failed',
        available: result.available ?? 0,
        required: result.required ?? def.price,
      });
    }
    return {
      success: true,
      newBalance: result.new_balance ?? result.remaining_points ?? 0,
      granted: def.contents,
      charges: result.charges ?? {},
    };
  }
}
