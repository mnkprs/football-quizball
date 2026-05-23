/**
 * Rolling-window IAP delivery counter — Phase 5 observability.
 *
 * Mirrors the PushService rolling-window pattern (see push.service.ts):
 * SINGLE 5-MINUTE BUCKET, lazy rotation, no setInterval. Counters reset
 * on every increment or getStats() call once now − windowStart > 300 s.
 *
 * Tracked dimensions:
 *   Validation outcomes (POST /api/subscription/validate-receipt):
 *     - attempts                    : total validate-receipt calls in window
 *     - validated_ios               : successful Apple validations
 *     - validated_android           : successful Google validations
 *     - rejected_invalid_signature  : Apple JWS or Google signature failure
 *     - rejected_unknown_product    : productId not in allowlist
 *     - rejected_state              : Google purchase state != PURCHASED
 *     - rejected_other              : catch-all unexpected errors
 *
 *   Server notification outcomes:
 *     - apple_notifications_received      : ASN v2 payloads delivered
 *     - apple_notifications_rejected      : JWS failure, idempotent skip, etc.
 *     - google_notifications_received     : Pub/Sub RTDN payloads delivered
 *     - google_notifications_rejected     : decode failure, idempotent skip, etc.
 *
 * Extension seam: swap the check-and-reset logic in maybeRotateWindow()
 * for a multi-bucket or exponential-decay implementation without touching
 * the call sites. See IapStatsSnapshot for the public contract.
 *
 * Fail-open contract: every increment helper swallows internal errors so
 * counter bookkeeping cannot affect request outcomes.
 *
 * MAX_WORKERS quirk (mirrors push.service.ts B1 doc):
 * This counter is per-process. At MAX_WORKERS=4 (Railway default) each
 * worker independently tracks ~¼ of total IAP traffic. The
 * /api/admin/iap-stats endpoint returns a single worker's snapshot.
 * Revisit when Redis-backed counter is justified.
 */

import { Injectable, Logger } from '@nestjs/common';

/** Snapshot returned by getStats() and the /api/admin/iap-stats endpoint. */
export interface IapStatsSnapshot {
  /** Length of the rolling window in seconds (currently 300 = 5 minutes). */
  window_seconds: number;
  /** Total validate-receipt calls received in the window. */
  attempts: number;
  /** Successful Apple validations in the window. */
  validated_ios: number;
  /** Successful Google validations in the window. */
  validated_android: number;
  /** Validations rejected due to Apple JWS or Google signature failure. */
  rejected_invalid_signature: number;
  /** Validations rejected due to productId not in allowlist. */
  rejected_unknown_product: number;
  /** Validations rejected due to non-PURCHASED Google purchase state. */
  rejected_state: number;
  /** Validations rejected for any other reason (catch-all). */
  rejected_other: number;
  /** Apple ASN v2 notifications received (after structural payload check). */
  apple_notifications_received: number;
  /** Apple ASN v2 notifications rejected (JWS failure, idempotent skip, etc.). */
  apple_notifications_rejected: number;
  /** Google RTDN notifications received (after structural payload check). */
  google_notifications_received: number;
  /** Google RTDN notifications rejected (decode failure, idempotent skip, etc.). */
  google_notifications_rejected: number;
  /**
   * Per-product mix: validate-receipt attempts keyed by productId. Enables the
   * "$4.99 launch offer vs $9.99 anchor uptake" report once a second SKU ships.
   */
  attempts_by_product: Record<string, number>;
  /**
   * Per-product mix: successful validations keyed by productId. Pair with
   * `attempts_by_product` to compute per-product conversion %.
   */
  validated_by_product: Record<string, number>;
  /** ISO 8601 timestamp at which this snapshot was captured. */
  observed_at_iso: string;
}

/** Validation outcome bucket for incrementValidation(). */
export type IapValidationOutcome =
  | 'validated_ios'
  | 'validated_android'
  | 'rejected_invalid_signature'
  | 'rejected_unknown_product'
  | 'rejected_state'
  | 'rejected_other';

/** Notification outcome bucket for incrementNotification(). */
export type IapNotificationOutcome =
  | 'apple_received'
  | 'apple_rejected'
  | 'google_received'
  | 'google_rejected';

const WINDOW_MS = 300_000; // 5 minutes

interface WindowState {
  windowStart: number;
  attempts: number;
  validated_ios: number;
  validated_android: number;
  rejected_invalid_signature: number;
  rejected_unknown_product: number;
  rejected_state: number;
  rejected_other: number;
  apple_notifications_received: number;
  apple_notifications_rejected: number;
  google_notifications_received: number;
  google_notifications_rejected: number;
  attempts_by_product: Record<string, number>;
  validated_by_product: Record<string, number>;
}

function emptyWindow(): WindowState {
  return {
    windowStart: Date.now(),
    attempts: 0,
    validated_ios: 0,
    validated_android: 0,
    rejected_invalid_signature: 0,
    rejected_unknown_product: 0,
    rejected_state: 0,
    rejected_other: 0,
    apple_notifications_received: 0,
    apple_notifications_rejected: 0,
    google_notifications_received: 0,
    google_notifications_rejected: 0,
    attempts_by_product: {},
    validated_by_product: {},
  };
}

@Injectable()
export class IapStatsService {
  private readonly logger = new Logger(IapStatsService.name);

  /** Rolling-window counter state. Reset lazily on window expiry. */
  private window: WindowState = emptyWindow();

  /**
   * Reset the window counters if the current window has expired.
   * Called on every increment path and on getStats(). Lazy — no timer needed.
   */
  private maybeRotateWindow(): void {
    if (Date.now() - this.window.windowStart > WINDOW_MS) {
      this.window = emptyWindow();
    }
  }

  /**
   * Record a validate-receipt attempt (any platform). Fail-open: callers
   * must never depend on this for control flow.
   */
  incrementAttempt(productId?: string): void {
    try {
      this.maybeRotateWindow();
      this.window.attempts += 1;
      if (productId) {
        this.window.attempts_by_product[productId] =
          (this.window.attempts_by_product[productId] ?? 0) + 1;
      }
    } catch (err) {
      // Counter bookkeeping must never throw. Swallow and log warn.
      this.logger.warn(
        `[IapStatsService] incrementAttempt failed: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Record a validate-receipt outcome. Fail-open: callers must never depend
   * on this for control flow. When `productId` is supplied alongside a
   * successful outcome, also increments the per-product mix counter.
   */
  incrementValidation(outcome: IapValidationOutcome, productId?: string): void {
    try {
      this.maybeRotateWindow();
      this.window[outcome] += 1;
      if (
        productId &&
        (outcome === 'validated_ios' || outcome === 'validated_android')
      ) {
        this.window.validated_by_product[productId] =
          (this.window.validated_by_product[productId] ?? 0) + 1;
      }
    } catch (err) {
      this.logger.warn(
        `[IapStatsService] incrementValidation(${outcome}) failed: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Record a server notification outcome. Fail-open: callers must never
   * depend on this for control flow.
   */
  incrementNotification(outcome: IapNotificationOutcome): void {
    try {
      this.maybeRotateWindow();
      switch (outcome) {
        case 'apple_received':
          this.window.apple_notifications_received += 1;
          break;
        case 'apple_rejected':
          this.window.apple_notifications_rejected += 1;
          break;
        case 'google_received':
          this.window.google_notifications_received += 1;
          break;
        case 'google_rejected':
          this.window.google_notifications_rejected += 1;
          break;
      }
    } catch (err) {
      this.logger.warn(
        `[IapStatsService] incrementNotification(${outcome}) failed: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Return a snapshot of the current rolling-window counters.
   *
   * Per-process quirk: at MAX_WORKERS=4 this value reflects ~¼ of true
   * cluster-wide volume. Documented per the push-stats B1 design note;
   * revisit when Redis-backed counter is justified.
   */
  getStats(): IapStatsSnapshot {
    this.maybeRotateWindow();
    return {
      window_seconds: WINDOW_MS / 1000,
      attempts: this.window.attempts,
      validated_ios: this.window.validated_ios,
      validated_android: this.window.validated_android,
      rejected_invalid_signature: this.window.rejected_invalid_signature,
      rejected_unknown_product: this.window.rejected_unknown_product,
      rejected_state: this.window.rejected_state,
      rejected_other: this.window.rejected_other,
      apple_notifications_received: this.window.apple_notifications_received,
      apple_notifications_rejected: this.window.apple_notifications_rejected,
      google_notifications_received: this.window.google_notifications_received,
      google_notifications_rejected: this.window.google_notifications_rejected,
      attempts_by_product: { ...this.window.attempts_by_product },
      validated_by_product: { ...this.window.validated_by_product },
      observed_at_iso: new Date().toISOString(),
    };
  }
}
