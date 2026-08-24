import {
  Controller,
  Post,
  Get,
  Req,
  Body,
  UseGuards,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { UserIdMatchGuard } from '../auth/user-id-match.guard';
import {
  POINTS_PACKS,
  PRO_WELCOME_POINTS,
  proTierForProduct,
  proWelcomeKey,
} from '../stepovr/stepovr.constants';
import { SubscriptionService } from './subscription.service';
import {
  IapValidationService,
  type IapValidationReason,
} from './iap-validation.service';
import {
  IapStatsService,
  type IapValidationOutcome,
} from './iap-stats.service';
import { SupabaseService } from '../supabase/supabase.service';
import { RedisService } from '../redis/redis.service';
import { randomUUID } from 'crypto';

@Controller('api/subscription')
export class SubscriptionController {
  private readonly logger = new Logger(SubscriptionController.name);

  constructor(
    private readonly subscriptionService: SubscriptionService,
    private readonly iapValidationService: IapValidationService,
    private readonly supabaseService: SupabaseService,
    private readonly iapStatsService: IapStatsService,
    private readonly redisService: RedisService,
  ) {}

  /**
   * Map a rejection reason (or "success" → platform) into the
   * IapStatsService outcome bucket. Used purely for the rolling-window
   * counter — fail-open: never affects request outcome.
   */
  private outcomeForResult(
    valid: boolean,
    platform: 'ios' | 'android',
    reason?: IapValidationReason,
  ): IapValidationOutcome {
    if (valid) {
      return platform === 'ios' ? 'validated_ios' : 'validated_android';
    }
    switch (reason) {
      case 'invalid_signature':
        return 'rejected_invalid_signature';
      case 'unknown_product':
        return 'rejected_unknown_product';
      case 'state':
        return 'rejected_state';
      case 'other':
      default:
        return 'rejected_other';
    }
  }

  // ─── IAP Endpoints ──────────────────────────────────────────────────

  @Get('status')
  @UseGuards(AuthGuard)
  async getStatus(@Req() req: any) {
    const status = await this.supabaseService.getProStatus(req.user.id);
    const dailyDuelsRemaining =
      await this.supabaseService.getDailyDuelsRemaining(req.user.id);
    const duelQueueBlockedUntil =
      await this.supabaseService.getDuelQueueBlockedUntil(req.user.id);

    return {
      is_pro: status?.is_pro ?? false,
      purchase_type: status?.purchase_type ?? null,
      daily_duels_remaining: dailyDuelsRemaining,
      duel_queue_blocked_until: duelQueueBlockedUntil,
      trial_battle_royale_remaining: Math.max(
        0,
        1 - (status?.trial_battle_royale_used ?? 0),
      ),
    };
  }

  @Post('validate-receipt')
  // UserIdMatchGuard: money path — a body user_id/userId, if ever added to the
  // DTO, must equal the authenticated caller (horizontal priv-esc guard).
  @UseGuards(AuthGuard, UserIdMatchGuard)
  async validateReceipt(
    @Req() req: any,
    @Body()
    body: {
      platform: 'ios' | 'android';
      receipt?: string;
      transactionId?: string;
      productId: string;
      correlation_id?: string;
    },
  ) {
    // Correlation ID: accept from client (Phase 5 funnel) or generate.
    // Threaded through every log line in this request so client funnel events
    // can be joined to backend logs without relying on user.id + timestamp.
    const correlationId = body?.correlation_id ?? randomUUID();

    const { platform, receipt, transactionId, productId } = body;

    // Counter: every call counts as an attempt before any structural
    // validation. Fail-open — counter increment never throws.
    this.iapStatsService.incrementAttempt(productId);

    if (!platform || !productId || (!receipt && !transactionId)) {
      throw new HttpException(
        'Missing required fields: platform, productId, and one of receipt|transactionId',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (platform !== 'ios' && platform !== 'android') {
      throw new HttpException(
        'Platform must be ios or android',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (process.env['NODE_ENV'] !== 'production') {
      this.logger.log(
        `validate-receipt diag: correlation_id=${correlationId} platform=${platform} productId=${productId} hasReceipt=${!!receipt} hasTxId=${!!transactionId}`,
      );
    }

    // ─── J4 cross-user enforcement + idempotency short-circuit ──────────
    //
    // The wire-level identifier for this purchase:
    //   - iOS:     transactionId (StoreKit 2 originalTransactionID)
    //   - Android: receipt       (Google Play purchaseToken)
    //
    // We use it to:
    //   (a) reject a request if (platform, claimId) is already bound to a
    //       DIFFERENT user_id in profiles → 409 TRANSACTION_ALREADY_CLAIMED.
    //   (b) short-circuit if it's already bound to the SAME user_id and they
    //       are already pro → return the existing entitlement WITHOUT re-
    //       calling Apple/Google or re-writing profiles. Reuses the
    //       findUserByTransactionId pattern from the webhook handlers.
    const claimId = platform === 'ios' ? transactionId : receipt;
    // True when this store transaction is ALREADY bound to the caller's
    // profile (re-validation / restore of a purchase we have seen before).
    // The Pro welcome grant is for first activations only, so it is skipped
    // on this path — a restore of a grandfathered purchase never mints.
    let boundToThisUser = false;
    if (claimId) {
      const existingOwnerId =
        await this.subscriptionService.findUserByTransactionId(claimId);
      boundToThisUser = existingOwnerId === req.user.id;
      if (existingOwnerId && existingOwnerId !== req.user.id) {
        this.iapStatsService.incrementValidation('rejected_other');
        this.logger.warn(
          `validate-receipt cross-user reject: correlation_id=${correlationId} claim=${claimId} ownedBy=${existingOwnerId} attemptedBy=${req.user.id}`,
        );
        throw new HttpException(
          {
            error: 'TRANSACTION_ALREADY_CLAIMED',
            message:
              'This purchase is already associated with a different account.',
          },
          HttpStatus.CONFLICT,
        );
      }
      if (existingOwnerId === req.user.id) {
        const status = await this.supabaseService.getProStatus(req.user.id);
        if (status?.is_pro) {
          this.logger.debug(
            `validate-receipt idempotent hit: correlation_id=${correlationId} user=${req.user.id} claim=${claimId} purchase_type=${status.purchase_type}`,
          );
          // Counter: same outcome bucket a fresh success would have used.
          this.iapStatsService.incrementValidation(
            platform === 'ios' ? 'validated_ios' : 'validated_android',
            productId,
          );
          return {
            success: true,
            purchaseType: status.purchase_type,
            idempotent: true,
          };
        }
      }
    }

    // ─── Redis-locked idempotency (concurrent dupe-request guard) ───────
    //
    // Reuses the same SET NX EX pattern as the apple/google notification
    // handlers (subscription.service.ts). Lock key includes user id so two
    // different users racing the same purchaseToken still get the J4 check
    // above (they will not race past this lock together — one will get the
    // lock, the other will see the cross-user owner after the first wins).
    const lockKey = claimId
      ? `iap:validate:${platform}:${req.user.id}:${claimId}`
      : null;
    let lockToken: string | null = null;
    if (lockKey) {
      lockToken = await this.redisService.acquireLockToken(lockKey, 60);
      if (lockToken === null) {
        this.logger.debug(
          `validate-receipt lock held — concurrent duplicate deferred: correlation_id=${correlationId} key=${lockKey}`,
        );
        // Concurrent dupe: the other request is doing the work, and its
        // outcome is UNKNOWN here. Never report success for work we did not
        // observe — a fabricated success:true would let the client finish a
        // store transaction that may never have been credited. 409 leaves the
        // transaction unfinished client-side; the store retries it.
        throw new HttpException(
          {
            error: 'VALIDATION_IN_PROGRESS',
            message:
              'This purchase is already being validated. Retry shortly.',
          },
          HttpStatus.CONFLICT,
        );
      }
    }

    try {
      return await this.validateAndGrant(
        req,
        { platform, receipt, transactionId, productId },
        claimId,
        correlationId,
        boundToThisUser,
      );
    } catch (err) {
      // Failure: release the debounce token (fenced compare-and-delete) so a
      // legitimate retry is not locked out for the remaining TTL. On success
      // the token is deliberately kept — it IS the 60s dupe-request debounce.
      if (lockKey && lockToken) {
        try {
          await this.redisService.releaseLockToken(lockKey, lockToken);
        } catch {
          /* never mask the original failure with a Redis error */
        }
      }
      throw err;
    }
  }

  /** The post-lock validate → grant path (see validateReceipt for locking). */
  private async validateAndGrant(
    req: any,
    body: {
      platform: 'ios' | 'android';
      receipt?: string;
      transactionId?: string;
      productId: string;
    },
    claimId: string | undefined,
    correlationId: string,
    boundToThisUser = false,
  ) {
    const { platform, receipt, transactionId, productId } = body;

    let result;
    try {
      if (platform === 'ios') {
        if (transactionId) {
          result = await this.iapValidationService.validateAppleTransactionId(
            transactionId,
            productId,
          );
        } else {
          result = await this.iapValidationService.validateAppleReceipt(
            receipt!,
            productId,
          );
        }
      } else {
        if (!receipt) {
          throw new HttpException(
            'Android requires receipt (purchaseToken)',
            HttpStatus.BAD_REQUEST,
          );
        }
        result = await this.iapValidationService.validateGoogleReceipt(
          receipt,
          productId,
        );
      }
    } catch (err) {
      // Unexpected error from validation path → rejected_other counter,
      // then rethrow so the original HTTP behavior is preserved.
      this.iapStatsService.incrementValidation('rejected_other');
      throw err;
    }

    // Counter: classify the outcome (per-product mix for successes).
    this.iapStatsService.incrementValidation(
      this.outcomeForResult(result.valid, platform, result.reason),
      productId,
    );

    if (!result.valid) {
      throw new HttpException(
        'Receipt validation failed',
        HttpStatus.BAD_REQUEST,
      );
    }

    // ─── Consumable Points packs (Monetization v2 Phase 7) ──────────────
    // Packs never touch Pro/profile entitlement fields: the verified
    // transaction is recorded once in iap_consumptions and credited through
    // the Points ledger (key 'iap:{txn}'). The client finishes the store
    // transaction only after this returns success — a 5xx leaves it
    // unfinished so the store retries and no credit is ever lost.
    if (result.purchaseType === 'consumable') {
      const points = POINTS_PACKS[result.productId];
      if (!points) {
        this.iapStatsService.incrementValidation('rejected_other');
        throw new HttpException('Unknown points pack', HttpStatus.BAD_REQUEST);
      }
      // Android consumptions are keyed by purchaseToken — the only id
      // Google's RTDN/voided-purchase notifications carry, so refunds can
      // find the row. iOS keeps the StoreKit transaction id (what Apple's
      // REFUND notifications carry).
      const txnId =
        platform === 'android'
          ? receipt || claimId || ''
          : result.transactionId || claimId || '';
      const consume = await this.supabaseService.recordIapConsumption(
        req.user.id,
        platform,
        txnId,
        result.productId,
        points,
      );
      if (!consume.success) {
        if (consume.error === 'cross_user') {
          this.logger.warn(
            `validate-receipt consumable cross-user reject: correlation_id=${correlationId} txn=${txnId} attemptedBy=${req.user.id}`,
          );
          throw new HttpException(
            {
              error: 'TRANSACTION_ALREADY_CLAIMED',
              message:
                'This purchase is already associated with a different account.',
            },
            HttpStatus.CONFLICT,
          );
        }
        throw new HttpException(
          'Could not credit points pack',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      this.logger.debug(
        `validate-receipt consumable success: correlation_id=${correlationId} user=${req.user.id} product=${result.productId} points=${points} idempotent=${consume.idempotent === true}`,
      );
      return {
        success: true,
        purchaseType: 'consumable' as const,
        points_granted: consume.idempotent ? 0 : points,
        remaining_points: consume.remaining_points ?? 0,
        idempotent: consume.idempotent === true,
      };
    }

    // Set pro status in DB. The unique index on iap_original_transaction_id
    // is the real cross-account guard — the J4 pre-check above is only a
    // fast path and is racy on its own (TOCTOU).
    const isLifetime = result.purchaseType === 'lifetime';

    // ─── Pro welcome grant eligibility (decided BEFORE the write) ───────
    // First activation only: skip when the transaction is already bound to
    // this profile (restore / re-validation) or when the account already
    // holds Pro of the same purchase type (an active monthly re-validating a
    // renewal receipt, a grandfathered lifetime restoring on a new device).
    // A monthly → lifetime jump IS a new tier and does grant. The ledger key
    // 'pro_welcome:{user}:{tier}' is the durable once-per-tier guard behind
    // all of this — these checks only avoid pointless RPC round-trips.
    const welcomeTier = proTierForProduct(result.productId);
    const priorStatus = welcomeTier
      ? await this.supabaseService.getProStatus(req.user.id)
      : null;
    const welcomeEligible =
      !!welcomeTier &&
      !boundToThisUser &&
      !(
        priorStatus?.is_pro === true &&
        priorStatus.purchase_type === result.purchaseType
      );

    try {
      await this.supabaseService.setProStatus(req.user.id, {
        isPro: true,
        proSource: result.purchaseType,
        proLifetimeOwned: isLifetime ? true : undefined,
        proExpiresAt: result.expiresAt ?? null,
        iapPlatform: platform,
        iapOriginalTransactionId:
          result.originalTransactionId ?? result.transactionId,
      });
    } catch (err: any) {
      if (err?.iapClaimConflict) {
        this.iapStatsService.incrementValidation('rejected_other');
        this.logger.warn(
          `validate-receipt claim conflict (lost the race): correlation_id=${correlationId} user=${req.user.id} claim=${claimId}`,
        );
        throw new HttpException(
          {
            error: 'TRANSACTION_ALREADY_CLAIMED',
            message:
              'This purchase is already associated with a different account.',
          },
          HttpStatus.CONFLICT,
        );
      }
      throw err;
    }

    this.logger.debug(
      `validate-receipt success: correlation_id=${correlationId} user=${req.user.id} platform=${platform} purchase_type=${result.purchaseType} product=${result.productId}`,
    );

    // ─── Pro welcome grant (Monetization v2 §4 — tiered, once per tier) ──
    // Credited AFTER the entitlement write succeeded, through the ordinary
    // grant_points ledger RPC with the durable key. Never fails the purchase:
    // the entitlement is already granted and the client must finish the
    // store transaction; a lost bonus is logged loudly and reconcilable from
    // the ledger (the key is stable), a lost entitlement would not be.
    let welcomePoints = 0;
    let remainingPoints: number | undefined;
    if (welcomeEligible && welcomeTier) {
      const amount = PRO_WELCOME_POINTS[welcomeTier];
      try {
        const grant = await this.supabaseService.grantPoints(
          req.user.id,
          amount,
          'pro_welcome',
          proWelcomeKey(req.user.id, welcomeTier),
          result.originalTransactionId ?? result.transactionId,
        );
        if (grant.success) {
          welcomePoints = grant.idempotent ? 0 : (grant.granted ?? amount);
          remainingPoints = grant.remaining_points;
          this.logger.log(
            `validate-receipt pro welcome: correlation_id=${correlationId} user=${req.user.id} tier=${welcomeTier} points=${welcomePoints} idempotent=${grant.idempotent === true}`,
          );
        } else {
          this.logger.error(
            `validate-receipt pro welcome NOT credited: correlation_id=${correlationId} user=${req.user.id} tier=${welcomeTier} error=${grant.error ?? 'unknown'}`,
          );
        }
      } catch (err: any) {
        this.logger.error(
          `validate-receipt pro welcome threw: correlation_id=${correlationId} user=${req.user.id} tier=${welcomeTier} error=${err?.message ?? err}`,
        );
      }
    }

    return {
      success: true,
      purchaseType: result.purchaseType,
      /** Points credited by this activation (0 on restores / re-validations). */
      welcome_points: welcomePoints,
      ...(remainingPoints !== undefined
        ? { remaining_points: remainingPoints }
        : {}),
    };
  }

  @Post('apple-notification')
  @HttpCode(200)
  async handleAppleNotification(@Req() req: any) {
    this.iapStatsService.incrementNotification('apple_received');
    try {
      await this.subscriptionService.handleAppleNotification(req.body);
      return { received: true };
    } catch (err: any) {
      this.iapStatsService.incrementNotification('apple_rejected');
      this.logger.error(`Apple notification handling failed: ${err.message}`);
      // Return 200 anyway to prevent Apple from retrying endlessly
      return { received: true };
    }
  }

  @Post('google-notification')
  @HttpCode(200)
  async handleGoogleNotification(@Req() req: any) {
    this.iapStatsService.incrementNotification('google_received');
    try {
      await this.subscriptionService.handleGoogleNotification(req.body);
      return { received: true };
    } catch (err: any) {
      this.iapStatsService.incrementNotification('google_rejected');
      this.logger.error(`Google notification handling failed: ${err.message}`);
      return { received: true };
    }
  }
}
