import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { google } from 'googleapis';
import { SupabaseService } from '../supabase/supabase.service';
import { RedisService } from '../redis/redis.service';
import { SubscriptionService } from './subscription.service';
import { createGoogleAuth } from './google-auth.util';

/**
 * Google Play Voided Purchases API poller — the safety net for refunds that
 * never arrive via RTDN (Play support refunds, chargebacks, and any RTDN
 * message lost while the webhook was down). RTDN remains the primary path
 * (subscription.service.ts handleGoogleOneTimeProductNotification); this
 * poller sweeps `purchases.voidedpurchases.list` on a schedule and applies
 * the same two clawbacks:
 *
 *   1. Consumable Points pack → refund_iap_consumption(purchaseToken)
 *      (idempotent; negative ledger row; balance may go below zero).
 *   2. Lifetime Pro → revoke exactly like the RTDN CANCELED lifetime path
 *      (isPro false, proLifetimeOwned false, proExpiresAt null).
 *
 * The voided payload carries purchaseToken/orderId but NO sku, so the branch
 * is decided by lookup: a consumption-row hit means Points pack (and we then
 * NEVER touch Pro for that token); otherwise a profiles hit on
 * iap_original_transaction_id means lifetime; otherwise log-and-count.
 * Subscriptions are excluded (`type` defaults to 0 = in-app products only) —
 * subscription voids are handled by RTDN REVOKED/EXPIRED.
 *
 * Durability: the poll window end (ms epoch) is persisted in
 * app_settings['google_voided_purchases_watermark_ms'] only after a run with
 * zero item failures; each poll re-opens the window WATERMARK_OVERLAP_MS
 * before the watermark (clamped to the API's 30-day floor), so boundary
 * items are re-seen rather than gapped. Reprocessing is safe: a Redis SET NX
 * dedupe key per purchaseToken short-circuits repeats, and both clawbacks
 * are idempotent underneath it anyway.
 */

/** app_settings key holding the last fully-processed window end (ms epoch). */
export const VOIDED_WATERMARK_SETTING_KEY =
  'google_voided_purchases_watermark_ms';

/** Re-open the window this far before the stored watermark on every poll. */
export const WATERMARK_OVERLAP_MS = 60 * 60 * 1000; // 1 hour

/**
 * The API rejects startTime older than 30 days; clamp to 29 to keep clear of
 * the boundary. First run (no watermark) sweeps this whole span.
 */
export const MAX_LOOKBACK_MS = 29 * 24 * 60 * 60 * 1000;

/**
 * Redis dedupe TTL per processed purchaseToken. Voided purchases are only
 * listable for 30 days, so 45 days comfortably outlives every window that
 * could re-surface a token. Second idempotency layer only — the RPC and the
 * Pro revoke are both idempotent if Redis loses the key.
 */
export const VOIDED_DEDUPE_TTL_SEC = 45 * 24 * 60 * 60;

/**
 * Fenced-lock lease. The poll is a handful of HTTP pages + one RPC per item,
 * so minutes at the very worst — 15 min comfortably OUTLIVES the work it
 * protects (bot-config.ts lease-sizing precedent: a lease that expires under
 * a still-running holder invites the exact overlap it exists to prevent),
 * while a crashed holder delays at most one poll by 15 min, not 2× the
 * 6-hour interval.
 */
export const VOIDED_LOCK_TTL_SEC = 15 * 60;

/**
 * Poll cadence — env-tunable cron expression, default every 6 hours.
 * Wall-clock @Cron rather than @Interval so frequent redeploys can't starve
 * a long interval that only fires N ms after boot. Read at module load
 * (decorator argument), same pattern as bot-config.ts env knobs.
 */
export const VOIDED_POLL_CRON =
  process.env.VOIDED_PURCHASES_POLL_CRON ?? CronExpression.EVERY_6_HOURS;

/** Shape of one entry from purchases.voidedpurchases.list. */
interface VoidedPurchase {
  purchaseToken?: string | null;
  orderId?: string | null;
  voidedTimeMillis?: string | null;
  voidedReason?: number | null;
  voidedSource?: number | null;
}

type VoidedOutcome =
  | 'pack_refund'
  | 'lifetime_revoked'
  | 'no_match'
  | 'skipped'
  | 'failed';

@Injectable()
export class VoidedPurchasesService {
  private readonly logger = new Logger(VoidedPurchasesService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly supabaseService: SupabaseService,
    private readonly redisService: RedisService,
    private readonly subscriptionService: SubscriptionService,
  ) {}

  @Cron(VOIDED_POLL_CRON)
  async poll(): Promise<void> {
    // Not configured (local dev, preview envs) → quiet no-op, mirroring how
    // IapValidationService degrades without GOOGLE_SERVICE_ACCOUNT_KEY.
    const serviceAccountKey =
      this.configService.get<string>('GOOGLE_SERVICE_ACCOUNT_KEY') ?? '';
    if (!serviceAccountKey) {
      this.logger.debug(
        'GOOGLE_SERVICE_ACCOUNT_KEY not set — skipping voided-purchases poll',
      );
      return;
    }

    // @Cron fires in every cluster worker (and every replica once we scale
    // out) — one fenced token lock keeps it to a single sweep per tick.
    const lockKey = 'lock:cron:voided-purchases';
    const token = await this.redisService.acquireLockToken(
      lockKey,
      VOIDED_LOCK_TTL_SEC,
    );
    if (!token) return;
    try {
      await this.sweep(serviceAccountKey);
    } catch (err) {
      // Cron must never throw — auth/network failure of the whole sweep
      // leaves the watermark untouched, so the next tick retries the window.
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`voided-purchases sweep failed: ${message}`);
    } finally {
      await this.redisService.releaseLockToken(lockKey, token);
    }
  }

  /** One full sweep: window computation → paginated list → per-item apply. */
  private async sweep(serviceAccountKey: string): Promise<void> {
    const auth = await createGoogleAuth(serviceAccountKey);
    const androidPublisher = google.androidpublisher({ version: 'v3', auth });
    const packageName =
      this.configService.get<string>('GOOGLE_PACKAGE_NAME') ??
      this.configService.get<string>('APPLE_BUNDLE_ID') ??
      'com.stepovr.app';

    const endTimeMs = Date.now();
    const floorMs = endTimeMs - MAX_LOOKBACK_MS;
    const rawWatermark = await this.supabaseService.getSetting(
      VOIDED_WATERMARK_SETTING_KEY,
    );
    const watermarkMs = rawWatermark ? Number(rawWatermark) : NaN;
    const startTimeMs = Number.isFinite(watermarkMs)
      ? Math.max(watermarkMs - WATERMARK_OVERLAP_MS, floorMs)
      : floorMs;

    const counts: Record<VoidedOutcome, number> = {
      pack_refund: 0,
      lifetime_revoked: 0,
      no_match: 0,
      skipped: 0,
      failed: 0,
    };
    let fetched = 0;
    let pageToken: string | undefined;

    do {
      // startTime/endTime are ignored by the API once a pagination token is
      // set — the token pins the window, so passing them every page is safe.
      // `type` is left at its default (0 = in-app products only): one-time
      // products are exactly the consumable-pack + lifetime universe this
      // poller owns; subscription voids stay with RTDN.
      const response = await androidPublisher.purchases.voidedpurchases.list({
        packageName,
        startTime: String(startTimeMs),
        endTime: String(endTimeMs),
        ...(pageToken ? { token: pageToken } : {}),
      });
      const purchases = (response.data.voidedPurchases ??
        []) as VoidedPurchase[];
      fetched += purchases.length;
      for (const voided of purchases) {
        const outcome = await this.processVoidedPurchase(voided);
        counts[outcome] += 1;
      }
      pageToken = response.data.tokenPagination?.nextPageToken ?? undefined;
    } while (pageToken);

    // Advance the durable watermark only when every item landed (or was
    // deliberately skipped as a known duplicate / no-match) — a failed item
    // keeps the whole window open for the next tick, and the dedupe keys of
    // the items that DID land make the retry cheap.
    if (counts.failed === 0) {
      await this.supabaseService.setSetting(
        VOIDED_WATERMARK_SETTING_KEY,
        String(endTimeMs),
      );
    }

    const summary =
      `voided-purchases sweep: window=[${new Date(startTimeMs).toISOString()}..` +
      `${new Date(endTimeMs).toISOString()}] fetched=${fetched} ` +
      `pack_refunds=${counts.pack_refund} lifetime_revoked=${counts.lifetime_revoked} ` +
      `no_match=${counts.no_match} skipped_dedupe=${counts.skipped} ` +
      `failed=${counts.failed} watermark_advanced=${counts.failed === 0}`;
    if (counts.failed > 0) {
      this.logger.warn(summary);
    } else if (fetched > 0) {
      this.logger.log(summary);
    } else {
      this.logger.debug(summary);
    }
  }

  /**
   * Apply one voided purchase. The payload has no sku, so branch by lookup:
   * consumption row first (Points pack — Pro is NEVER touched on this
   * branch), then lifetime via the profiles transaction binding, else count
   * as no-match. Failures never abort the batch — they report 'failed' and
   * release their dedupe key so the retry isn't blind-spotted.
   */
  private async processVoidedPurchase(
    voided: VoidedPurchase,
  ): Promise<VoidedOutcome> {
    const purchaseToken = voided.purchaseToken ?? '';
    if (!purchaseToken) {
      this.logger.warn(
        `voided purchase without purchaseToken (orderId=${voided.orderId ?? 'none'}) — skipping`,
      );
      return 'no_match';
    }

    const dedupeKey = `google:voided:${purchaseToken}`;
    const firstSeen = await this.redisService.setNX(
      dedupeKey,
      1,
      VOIDED_DEDUPE_TTL_SEC,
    );
    if (!firstSeen) return 'skipped';

    try {
      // Android consumptions are keyed by purchaseToken (PR #384), the same
      // id this payload carries. Success (incl. idempotent replay) proves it
      // was a Points pack.
      const refund =
        await this.supabaseService.refundIapConsumption(purchaseToken);
      if (refund.success) {
        this.logger.warn(
          `voided Points pack clawed back: user=${refund.user_id ?? 'unknown'} ` +
            `orderId=${voided.orderId ?? 'none'} idempotent=${refund.idempotent === true}`,
        );
        return 'pack_refund';
      }
      if (refund.error !== 'not_found') {
        // rpc_failed etc. — transient, NOT proof there is no consumption row.
        // Falling through here could revoke nothing (or worse, misclassify);
        // fail the item so the window stays open.
        throw new Error(
          `refund_iap_consumption error=${refund.error ?? 'unknown'}`,
        );
      }

      // No consumption row → same lookup the RTDN handlers use.
      const userId =
        await this.subscriptionService.findUserByTransactionId(purchaseToken);
      if (userId) {
        // Mirror of the RTDN one-time CANCELED lifetime revoke.
        await this.supabaseService.setProStatus(userId, {
          isPro: false,
          proLifetimeOwned: false,
          proExpiresAt: null,
        });
        // Mirror of the RTDN CANCELED welcome clawback (no-op if none).
        await this.subscriptionService.revokeProWelcome(
          userId,
          'lifetime',
          'voided lifetime',
        );
        this.logger.warn(
          `voided lifetime revoked: user=${userId} orderId=${voided.orderId ?? 'none'}`,
        );
        return 'lifetime_revoked';
      }

      this.logger.warn(
        `voided purchase matched nothing (no consumption row, no profile binding): ` +
          `orderId=${voided.orderId ?? 'none'} voidedTime=${voided.voidedTimeMillis ?? 'none'}`,
      );
      return 'no_match';
    } catch (err) {
      // Release the dedupe key so the retry (same window, next tick) is not
      // silently skipped past the failure.
      await this.redisService.del(dedupeKey).catch(() => undefined);
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `voided purchase processing failed (orderId=${voided.orderId ?? 'none'}): ${message}`,
      );
      return 'failed';
    }
  }
}
