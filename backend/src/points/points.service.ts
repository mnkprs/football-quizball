import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import type {
  PointsMutationResult,
  PointsLedgerEntry,
  PointsReason,
} from '../common/interfaces/points.interface';

/**
 * Stepover Points — the single backend gateway to the points ledger
 * (Monetization v2 Phase 1). Every grant/spend goes through the atomic,
 * idempotent grant_points / spend_points RPCs; no other code path may touch
 * profiles.stepovr_points. Callers own their idempotency-key namespace
 * (e.g. 'streak:{user}:{date}', 'ad:{txn}', 'iap:{txn}') so replays are
 * per-flow no-ops.
 */
@Injectable()
export class PointsService {
  private readonly logger = new Logger(PointsService.name);

  constructor(private readonly supabase: SupabaseService) {}

  grant(
    userId: string,
    amount: number,
    reason: PointsReason,
    idempotencyKey: string,
    refId?: string,
  ): Promise<PointsMutationResult> {
    return this.supabase.grantPoints(
      userId,
      amount,
      reason,
      idempotencyKey,
      refId,
    );
  }

  spend(
    userId: string,
    amount: number,
    reason: PointsReason,
    idempotencyKey: string,
    refId?: string,
  ): Promise<PointsMutationResult> {
    return this.supabase.spendPoints(
      userId,
      amount,
      reason,
      idempotencyKey,
      refId,
    );
  }

  /** Balance + recent history in one call (feeds GET /api/points/ledger). */
  async getLedger(
    userId: string,
    limit = 50,
  ): Promise<{ balance: number; entries: PointsLedgerEntry[] }> {
    const [profile, entries] = await Promise.all([
      this.supabase.getProfile(userId),
      this.supabase.getPointsLedger(userId, limit),
    ]);
    return { balance: profile?.stepovr_points ?? 0, entries };
  }
}
