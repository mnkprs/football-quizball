import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import {
  COSMETICS_CATALOG,
  CosmeticDef,
  CosmeticKind,
} from './cosmetics.constants';

export interface OwnedCosmetic {
  cosmetic_id: string;
  kind: CosmeticKind;
  equipped: boolean;
  purchased_at: string;
}

export interface CosmeticsOverview {
  catalog: readonly CosmeticDef[];
  owned: OwnedCosmetic[];
  /** Caller's hardcore ELO — lets the client render locked/unlocked gates. */
  elo: number;
}

/**
 * Prestige cosmetics (Monetization v3 Phase 5 — advisory §2). The catalog is
 * code-side and server-authoritative (cosmetics.constants.ts); every Points
 * movement goes through the ledger inside the purchase_cosmetic RPC.
 *
 * Refund-and-keep guard (advisory §7): a row with suspended=true counts as
 * owned only while the balance is >= 0 — this service filters
 * suspended-while-negative rows out of every read, and equip_cosmetic refuses
 * them in SQL. Suspension therefore lifts by itself the moment the balance is
 * restored; there is no un-suspend write anywhere.
 */
@Injectable()
export class CosmeticsService {
  private readonly logger = new Logger(CosmeticsService.name);

  constructor(private readonly supabase: SupabaseService) {}

  /** Catalog + the caller's owned/equipped cosmetics (suspension-filtered). */
  async getCosmetics(userId: string): Promise<CosmeticsOverview> {
    const [rowsRes, profileRes] = await Promise.all([
      this.supabase.client
        .from('user_cosmetics')
        .select('cosmetic_id, kind, equipped, suspended, purchased_at')
        .eq('user_id', userId),
      this.supabase.client
        .from('profiles')
        .select('stepovr_points, elo')
        .eq('id', userId)
        .maybeSingle(),
    ]);
    if (rowsRes.error) {
      this.logger.error(`user_cosmetics read failed: ${rowsRes.error.message}`);
      throw new ServiceUnavailableException('Could not load cosmetics');
    }
    const profile = (profileRes.data ?? null) as {
      stepovr_points?: number;
      elo?: number;
    } | null;
    // FAIL CLOSED: if the balance read errored we cannot prove the refund
    // guard doesn't apply — treat suspended rows as not-owned rather than
    // letting a transient error unlock refund-frozen entitlements.
    const balanceKnown = !profileRes.error && profile !== null;
    const balance = balanceKnown ? (profile?.stepovr_points ?? 0) : -1;
    const rows = (rowsRes.data ?? []) as Array<{
      cosmetic_id: string;
      kind: CosmeticKind;
      equipped: boolean;
      suspended: boolean;
      purchased_at: string;
    }>;
    // Refund-and-keep: suspended rows are owned only while balance >= 0.
    const owned = rows
      .filter((r) => !(r.suspended && balance < 0))
      .map(({ cosmetic_id, kind, equipped, purchased_at }) => ({
        cosmetic_id,
        kind,
        equipped,
        purchased_at,
      }));
    return { catalog: COSMETICS_CATALOG, owned, elo: profile?.elo ?? 0 };
  }

  /**
   * Purchase a cosmetic. Cost / kind / ELO gate come from the code-side
   * catalog — the client only names the id + a per-tap requestId (idempotency,
   * mirrors the powers recharge contract).
   */
  async purchase(
    userId: string,
    cosmeticId: string,
    requestId: string,
  ): Promise<{ cosmetic_id: string; remaining_points: number }> {
    const def = COSMETICS_CATALOG.find((c) => c.id === cosmeticId);
    if (!def) throw new BadRequestException('unknown_cosmetic');

    const { data, error } = await this.supabase.client.rpc(
      'purchase_cosmetic',
      {
        p_user_id: userId,
        p_cosmetic_id: def.id,
        p_kind: def.kind,
        p_cost: def.cost,
        p_required_elo: def.requiredElo,
        p_request_id: requestId,
      },
    );
    if (error) {
      this.logger.error(`purchase_cosmetic failed: ${error.message}`);
      throw new ServiceUnavailableException('Could not purchase cosmetic');
    }
    const result = (data ?? {}) as {
      success?: boolean;
      error?: string;
      available?: number;
      required?: number;
      elo?: number;
      required_elo?: number;
      remaining_points?: number;
    };
    if (!result.success) {
      // insufficient_points / elo_gate / already_owned are 409 buy-flow states,
      // each with its distinct payload for the client sheet.
      throw new ConflictException({
        error: result.error ?? 'purchase_failed',
        available: result.available,
        required: result.required,
        elo: result.elo,
        required_elo: result.required_elo,
      });
    }
    return {
      cosmetic_id: def.id,
      remaining_points: result.remaining_points ?? 0,
    };
  }

  /** Equip an owned cosmetic (one per kind; SQL swaps siblings atomically). */
  async equip(
    userId: string,
    cosmeticId: string,
  ): Promise<{ cosmetic_id: string; kind: CosmeticKind }> {
    const def = COSMETICS_CATALOG.find((c) => c.id === cosmeticId);
    if (!def) throw new BadRequestException('unknown_cosmetic');

    const { data, error } = await this.supabase.client.rpc('equip_cosmetic', {
      p_user_id: userId,
      p_cosmetic_id: def.id,
    });
    if (error) {
      this.logger.error(`equip_cosmetic failed: ${error.message}`);
      throw new ServiceUnavailableException('Could not equip cosmetic');
    }
    const result = (data ?? {}) as {
      success?: boolean;
      error?: string;
      kind?: CosmeticKind;
    };
    if (!result.success) {
      if (result.error === 'not_owned') {
        throw new NotFoundException('not_owned');
      }
      // 'suspended': owned but refund-frozen while the balance is negative —
      // restoring the balance makes the same call succeed.
      throw new ConflictException({ error: result.error ?? 'equip_failed' });
    }
    return { cosmetic_id: def.id, kind: result.kind ?? def.kind };
  }
}
