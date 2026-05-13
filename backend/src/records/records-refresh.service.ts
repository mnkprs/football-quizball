import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SupabaseService } from '../supabase/supabase.service';

/**
 * Periodic refresh of the `records_current` materialized view that backs the
 * Daily Records feature. The matview aggregates from `solo_session_summaries`
 * (solo + logo_solo) and `match_history` (duel + logo_duel) within rolling
 * daily/weekly windows.
 *
 * The matview is built with a UNIQUE index, so REFRESH MATERIALIZED VIEW
 * CONCURRENTLY is safe and non-blocking. A 5-minute cadence keeps the leader
 * board fresh without thrashing the planner — sessions inserted between
 * refreshes simply land in the next window.
 */
@Injectable()
export class RecordsRefreshService {
  private readonly logger = new Logger(RecordsRefreshService.name);

  constructor(private readonly supabaseService: SupabaseService) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async refresh(): Promise<void> {
    try {
      const { error } = await this.supabaseService.client.rpc('refresh_records_current');
      if (error) {
        this.logger.warn(`refresh_records_current failed: ${error.message}`);
        return;
      }
      this.logger.debug('records_current refreshed');
    } catch (err) {
      // supabase-js usually resolves with {error}; network-layer failures
      // can still reject. Cron must never throw — log and move on.
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`refresh_records_current threw: ${message}`);
    }
  }
}
