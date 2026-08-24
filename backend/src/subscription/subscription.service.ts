import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { RedisService } from '../redis/redis.service';
import { AppleJwsVerifierService } from './apple-jws-verifier.service';
import { IapStatsService } from './iap-stats.service';
import {
  POINTS_PACKS,
  proTierForProduct,
  type ProTier,
} from '../stepovr/stepovr.constants';

@Injectable()
export class SubscriptionService {
  private readonly logger = new Logger(SubscriptionService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly redisService: RedisService,
    private readonly appleJws: AppleJwsVerifierService,
    private readonly iapStatsService: IapStatsService,
  ) {}

  // ─── Apple Server Notifications v2 ──────────────────────────────────

  /**
   * Handle Apple App Store Server Notifications v2.
   * Apple sends a JWS-signed payload with notificationType and subtype.
   * See: https://developer.apple.com/documentation/appstoreservernotifications
   */
  async handleAppleNotification(payload: any): Promise<void> {
    const signedPayload = payload?.signedPayload;
    if (!signedPayload) {
      this.iapStatsService.incrementNotification('apple_rejected');
      this.logger.warn('Apple notification missing signedPayload');
      return;
    }

    // B3 fix: verify the outer ASN v2 JWS via the Apple cert chain
    // (AppleJwsVerifierService) instead of the wrong appleid.apple.com OIDC
    // JWKS. The previous code rejected EVERY real Apple notification at the
    // verify step — refunds never revoked Pro, expirations never cleared
    // status, renewals never extended subscriptions. The user-visible
    // symptom: refunded users kept Pro forever (App Store reject blocker).
    let notificationData: any;
    try {
      notificationData = await this.appleJws.verifyNotification(signedPayload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.iapStatsService.incrementNotification('apple_rejected');
      this.logger.warn(`Apple notification JWS verification failed: ${msg}`);
      return;
    }
    const notificationType = notificationData.notificationType as string;
    const subtype = notificationData.subtype as string | undefined;

    // Decode the signed transaction info from the notification. The inner
    // JWS uses the same Apple cert chain — verify, don't blindly decode.
    // Without this verify call, a tampered notification could spoof an
    // originalTransactionId and revoke a different user's Pro.
    const signedTransactionInfo = notificationData.data?.signedTransactionInfo;
    if (!signedTransactionInfo) {
      this.iapStatsService.incrementNotification('apple_rejected');
      this.logger.warn(
        `Apple notification ${notificationType} missing signedTransactionInfo`,
      );
      return;
    }

    let transactionInfo: any;
    try {
      transactionInfo = await this.appleJws.verifyTransaction(
        signedTransactionInfo,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.iapStatsService.incrementNotification('apple_rejected');
      this.logger.warn(
        `Apple notification inner transaction verify failed: ${msg}`,
      );
      return;
    }
    const originalTransactionId =
      transactionInfo.originalTransactionId as string;

    // Idempotency: skip if already processed
    const notificationUUID =
      notificationData.notificationUUID ??
      `${notificationType}:${originalTransactionId}`;
    const eventKey = `apple:notification:${notificationUUID}`;
    const acquired =
      (await this.redisService.acquireLockToken(eventKey, 86400)) !== null;
    if (!acquired) {
      this.iapStatsService.incrementNotification('apple_rejected');
      this.logger.debug(`Apple notification already processed: ${eventKey}`);
      return;
    }

    // ─── Consumable Points-pack refunds (Monetization v2 Phase 7) ───────
    // Packs never bind to profiles, so the profile lookup below would bail.
    // A REFUND for a pack product resolves its owner from iap_consumptions
    // and claws the Points back via a negative ledger row (refund_iap_
    // consumption — idempotent; balance may legitimately go below zero).
    const refundedProductId = transactionInfo.productId as string | undefined;
    if (
      notificationType === 'REFUND' &&
      refundedProductId &&
      refundedProductId in POINTS_PACKS
    ) {
      const txnId =
        (transactionInfo.transactionId as string | undefined) ??
        originalTransactionId;
      const refund = await this.supabaseService.refundIapConsumption(txnId);
      if (refund.success) {
        this.iapStatsService.incrementNotification('apple_received');
        this.logger.warn(
          `Apple REFUND consumable: txn=${txnId} product=${refundedProductId} user=${refund.user_id ?? 'unknown'} idempotent=${refund.idempotent === true}`,
        );
      } else {
        this.iapStatsService.incrementNotification('apple_rejected');
        this.logger.warn(
          `Apple REFUND consumable failed: txn=${txnId} error=${refund.error ?? 'unknown'}`,
        );
      }
      return;
    }

    // Look up user by original transaction ID
    const userId = await this.findUserByTransactionId(originalTransactionId);
    if (!userId) {
      this.iapStatsService.incrementNotification('apple_rejected');
      this.logger.warn(
        `Apple notification: no user found for originalTransactionId=${originalTransactionId}`,
      );
      return;
    }

    this.logger.debug(
      `Apple notification: type=${notificationType}, subtype=${subtype ?? 'none'}, user=${userId}`,
    );

    switch (notificationType) {
      case 'REFUND': {
        // Refund: revoke pro status
        // Check if user has lifetime — if refunding lifetime, clear lifetime flag
        const status = await this.supabaseService.getProStatus(userId);
        const isLifetimeRefund = status?.purchase_type === 'lifetime';

        await this.supabaseService.setProStatus(userId, {
          isPro: false,
          proLifetimeOwned: isLifetimeRefund ? false : undefined,
          proExpiresAt: null,
        });
        this.logger.debug(`User ${userId} pro revoked via Apple REFUND`);
        // Claw back the welcome grant for the refunded plan's tier (exactly
        // the original delta; no-op when none was ever granted).
        await this.revokeProWelcome(
          userId,
          proTierForProduct(refundedProductId) ??
            (isLifetimeRefund ? 'lifetime' : null),
          'Apple REFUND',
        );
        break;
      }

      case 'DID_RENEW': {
        // Subscription renewed — extend expiry.
        // expiresDate is required for DID_RENEW: granting Pro with a null
        // proExpiresAt would give the user indefinite access until another
        // notification fires. Reject malformed renewals that omit it.
        const expiresDate = transactionInfo.expiresDate as number | undefined;
        if (!expiresDate) {
          this.iapStatsService.incrementNotification('apple_rejected');
          this.logger.warn(
            `Apple DID_RENEW missing expiresDate for user=${userId} — rejecting to avoid indefinite Pro grant`,
          );
          return;
        }
        const expiresAt = new Date(expiresDate).toISOString();

        await this.supabaseService.setProStatus(userId, {
          isPro: true,
          proSource: 'subscription',
          proExpiresAt: expiresAt,
        });
        this.logger.debug(
          `User ${userId} subscription renewed via Apple DID_RENEW, expires=${expiresAt}`,
        );
        break;
      }

      case 'EXPIRED': {
        // Subscription expired — check if user has lifetime before revoking
        const status = await this.supabaseService.getProStatus(userId);
        if (status?.pro_lifetime_owned) {
          // Lifetime owns forever — subscription expiry doesn't affect pro status
          this.logger.debug(
            `User ${userId} subscription expired but lifetime owned — staying pro`,
          );
          await this.supabaseService.setProStatus(userId, {
            isPro: true,
            proSource: 'lifetime',
            proExpiresAt: null,
          });
        } else {
          await this.supabaseService.setProStatus(userId, {
            isPro: false,
            proExpiresAt: null,
          });
          this.logger.debug(`User ${userId} pro revoked via Apple EXPIRED`);
        }
        break;
      }

      case 'GRACE_PERIOD_EXPIRED': {
        // Grace period ended — same as EXPIRED
        const status = await this.supabaseService.getProStatus(userId);
        if (status?.pro_lifetime_owned) {
          this.logger.debug(
            `User ${userId} grace period expired but lifetime owned — staying pro`,
          );
        } else {
          await this.supabaseService.setProStatus(userId, {
            isPro: false,
            proExpiresAt: null,
          });
          this.logger.debug(
            `User ${userId} pro revoked via Apple GRACE_PERIOD_EXPIRED`,
          );
        }
        break;
      }

      case 'DID_CHANGE_RENEWAL_STATUS': {
        // User toggled auto-renew — informational only, no action needed
        this.logger.debug(
          `User ${userId} changed renewal status: subtype=${subtype}`,
        );
        break;
      }

      default:
        this.logger.debug(`Apple notification unhandled: ${notificationType}`);
        break;
    }
  }

  // ─── Google Real-time Developer Notifications ───────────────────────

  /**
   * Handle Google Play Real-time Developer Notifications (RTDN).
   * Google sends a Pub/Sub message with subscription or one-time product notification.
   * See: https://developer.android.com/google/play/billing/rtdn-reference
   */
  async handleGoogleNotification(payload: any): Promise<void> {
    // Google RTDN comes via Pub/Sub — message is base64-encoded in payload.message.data
    const messageData = payload?.message?.data;
    if (!messageData) {
      this.iapStatsService.incrementNotification('google_rejected');
      this.logger.warn('Google notification missing message.data');
      return;
    }

    let notification: any;
    try {
      const decoded = Buffer.from(messageData, 'base64').toString('utf-8');
      notification = JSON.parse(decoded);
    } catch (err: any) {
      this.iapStatsService.incrementNotification('google_rejected');
      this.logger.error(`Failed to decode Google notification: ${err.message}`);
      return;
    }

    const subscriptionNotification = notification.subscriptionNotification;
    const oneTimeProductNotification = notification.oneTimeProductNotification;

    if (subscriptionNotification) {
      await this.handleGoogleSubscriptionNotification(
        subscriptionNotification,
        notification.packageName,
      );
    } else if (oneTimeProductNotification) {
      await this.handleGoogleOneTimeProductNotification(
        oneTimeProductNotification,
        notification.packageName,
      );
    } else {
      this.logger.debug(
        'Google notification: no subscription or one-time product data',
      );
    }
  }

  private async handleGoogleSubscriptionNotification(
    notification: any,
    _packageName: string,
  ): Promise<void> {
    const { notificationType, purchaseToken, subscriptionId } = notification;

    // Idempotency
    const eventKey = `google:sub:${notificationType}:${purchaseToken}`;
    const acquired =
      (await this.redisService.acquireLockToken(eventKey, 86400)) !== null;
    if (!acquired) {
      this.iapStatsService.incrementNotification('google_rejected');
      this.logger.debug(
        `Google subscription notification already processed: ${eventKey}`,
      );
      return;
    }

    // Look up user by purchase token / transaction ID
    const userId = await this.findUserByTransactionId(purchaseToken);
    if (!userId) {
      this.iapStatsService.incrementNotification('google_rejected');
      this.logger.warn(
        `Google subscription notification: no user found for purchaseToken`,
      );
      return;
    }

    this.logger.debug(
      `Google subscription notification: type=${notificationType}, user=${userId}, product=${subscriptionId}`,
    );

    // Google subscription notification types:
    // 1 = RECOVERED, 2 = RENEWED, 3 = CANCELED, 4 = PURCHASED,
    // 5 = ON_HOLD, 6 = IN_GRACE_PERIOD, 7 = RESTARTED,
    // 12 = REVOKED, 13 = EXPIRED
    switch (notificationType) {
      case 1: // RECOVERED — billing retry succeeded
      case 2: // RENEWED
      case 4: // PURCHASED
      case 7: // RESTARTED
        await this.supabaseService.setProStatus(userId, {
          isPro: true,
          proSource: 'subscription',
        });
        this.logger.debug(
          `User ${userId} subscription active via Google type=${notificationType}`,
        );
        break;

      case 12: // REVOKED (refund/chargeback)
      case 13: {
        // EXPIRED
        const status = await this.supabaseService.getProStatus(userId);
        if (status?.pro_lifetime_owned) {
          this.logger.debug(
            `User ${userId} subscription revoked/expired but lifetime owned — staying pro`,
          );
        } else {
          await this.supabaseService.setProStatus(userId, {
            isPro: false,
            proExpiresAt: null,
          });
          this.logger.debug(
            `User ${userId} pro revoked via Google type=${notificationType}`,
          );
        }
        // Only a REVOKED (refund/chargeback) claws the welcome grant back —
        // a plain EXPIRED subscription was paid for and keeps its bonus.
        if (notificationType === 12) {
          await this.revokeProWelcome(
            userId,
            proTierForProduct(subscriptionId),
            'Google REVOKED',
          );
        }
        break;
      }

      case 5: // ON_HOLD
      case 6: // IN_GRACE_PERIOD
        // Keep pro active during grace period
        this.logger.debug(
          `User ${userId} subscription in grace/hold period — keeping pro`,
        );
        break;

      case 3: // CANCELED — user won't auto-renew but still active until expiry
        this.logger.debug(
          `User ${userId} canceled subscription — still active until expiry`,
        );
        break;

      default:
        this.logger.debug(
          `Google subscription notification unhandled: type=${notificationType}`,
        );
        break;
    }
  }

  /** Google one-time SKUs that legitimately grant lifetime Pro. Everything
   *  else one-time is either a consumable Points pack (never touches Pro) or
   *  unknown (never mutates entitlement). */
  private static readonly GOOGLE_LIFETIME_SKUS = [
    'stepovr_pro_lifetime_v2',
    'stepovr_pro_lifetime',
  ];

  private async handleGoogleOneTimeProductNotification(
    notification: any,
    _packageName: string,
  ): Promise<void> {
    const { notificationType, purchaseToken, sku } = notification;

    const eventKey = `google:otp:${notificationType}:${purchaseToken}`;
    const acquired =
      (await this.redisService.acquireLockToken(eventKey, 86400)) !== null;
    if (!acquired) {
      this.iapStatsService.incrementNotification('google_rejected');
      return;
    }

    // ─── Consumable Points packs — never touch Pro entitlement ─────────
    // Credit happens exclusively via validate-receipt; the only server-side
    // action here is the refund clawback. Consumptions are keyed by
    // purchaseToken (the id this notification carries) for this lookup.
    // This handles the RTDN path; VoidedPurchasesService polls the Voided
    // Purchases API as the safety net for voids that never arrive here.
    if (sku && POINTS_PACKS[sku] !== undefined) {
      if (notificationType === 2) {
        // CANCELED (voided/refunded) → claw the Points back.
        const refund =
          await this.supabaseService.refundIapConsumption(purchaseToken);
        if (refund.success) {
          this.logger.log(
            `Google points-pack refund clawed back: sku=${sku} user=${refund.user_id ?? 'unknown'} idempotent=${refund.idempotent === true}`,
          );
        } else {
          this.iapStatsService.incrementNotification('google_rejected');
          this.logger.warn(
            `Google points-pack refund NOT applied (${refund.error ?? 'unknown'}): sku=${sku} — no consumption row for this purchaseToken`,
          );
        }
      } else {
        this.logger.debug(
          `Google points-pack notification type=${notificationType} sku=${sku} — no-op (credit flows through validate-receipt only)`,
        );
      }
      return;
    }

    // ─── Lifetime Pro — explicit SKU allowlist, never a default ────────
    if (!SubscriptionService.GOOGLE_LIFETIME_SKUS.includes(sku)) {
      this.iapStatsService.incrementNotification('google_rejected');
      this.logger.warn(
        `Google one-time product notification for unknown sku=${sku} type=${notificationType} — entitlement untouched`,
      );
      return;
    }

    const userId = await this.findUserByTransactionId(purchaseToken);
    if (!userId) {
      this.iapStatsService.incrementNotification('google_rejected');
      this.logger.warn(
        `Google one-time product notification: no user found for purchaseToken`,
      );
      return;
    }

    this.logger.debug(
      `Google one-time product notification: type=${notificationType}, user=${userId}, sku=${sku}`,
    );

    // One-time product notification types:
    // 1 = PURCHASED, 2 = CANCELED (voided/refunded)
    switch (notificationType) {
      case 1: // PURCHASED
        await this.supabaseService.setProStatus(userId, {
          isPro: true,
          proSource: 'lifetime',
          proLifetimeOwned: true,
          iapPlatform: 'android',
        });
        this.logger.debug(`User ${userId} lifetime purchased via Google`);
        break;

      case 2: // CANCELED (voided/refunded)
        await this.supabaseService.setProStatus(userId, {
          isPro: false,
          proLifetimeOwned: false,
          proExpiresAt: null,
        });
        this.logger.debug(`User ${userId} lifetime revoked via Google refund`);
        await this.revokeProWelcome(userId, 'lifetime', 'Google CANCELED');
        break;

      default:
        this.logger.debug(
          `Google one-time product notification unhandled: type=${notificationType}`,
        );
        break;
    }
  }

  // ─── Helpers ────────────────────────────────────────────────────────

  /**
   * Claw back a Pro welcome grant after a store refund (revoke_pro_welcome:
   * exactly the original delta, negative ledger row, idempotent per
   * user+tier). 'not_found' is the normal outcome for a grandfathered Pro who
   * never received one. Never throws — the entitlement revoke that precedes
   * this call is the thing that must not be masked by a Points hiccup. Public
   * so the voided-purchases poller can mirror the RTDN lifetime path.
   */
  async revokeProWelcome(
    userId: string,
    tier: ProTier | null,
    source: string,
  ): Promise<void> {
    if (!tier) {
      this.logger.warn(
        `${source}: could not resolve a Pro tier for user=${userId} — welcome grant NOT clawed back`,
      );
      return;
    }
    try {
      const res = await this.supabaseService.revokeProWelcome(userId, tier);
      if (res.success) {
        this.logger.warn(
          `${source}: Pro welcome clawed back user=${userId} tier=${tier} revoked=${res.revoked ?? 0} idempotent=${res.idempotent === true}`,
        );
      } else if (res.error === 'not_found') {
        this.logger.debug(
          `${source}: no Pro welcome grant to claw back user=${userId} tier=${tier}`,
        );
      } else {
        this.logger.error(
          `${source}: Pro welcome clawback FAILED user=${userId} tier=${tier} error=${res.error ?? 'unknown'}`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `${source}: Pro welcome clawback threw user=${userId} tier=${tier}: ${msg}`,
      );
    }
  }

  /**
   * Find user by IAP original transaction ID.
   * Searches profiles table for matching iap_original_transaction_id.
   * Public so the validate-receipt endpoint can enforce cross-user
   * claim checks (J4) using the same lookup the webhook handlers use.
   */
  async findUserByTransactionId(transactionId: string): Promise<string | null> {
    const { data } = await this.supabaseService.client
      .from('profiles')
      .select('id')
      .eq('iap_original_transaction_id', transactionId)
      .maybeSingle();
    return data?.id ?? null;
  }
}
