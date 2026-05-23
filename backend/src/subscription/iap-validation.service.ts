import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as jose from 'jose';
import { google } from 'googleapis';
import { AppleJwsVerifierService } from './apple-jws-verifier.service';
import {
  AppStoreServerAPIClient,
  Environment as AppleEnvironment,
  type JWSTransactionDecodedPayload,
} from '@apple/app-store-server-library';

/**
 * Reason for a validation rejection — used by IapStatsService to classify
 * outcomes on the /api/admin/iap-stats endpoint. Optional and additive;
 * existing call sites that only check `valid` remain unchanged.
 */
export type IapValidationReason =
  | 'invalid_signature'
  | 'unknown_product'
  | 'state'
  | 'other';

export interface IapValidationResult {
  valid: boolean;
  productId: string;
  purchaseType: 'subscription' | 'lifetime';
  transactionId: string;
  originalTransactionId?: string;
  expiresAt?: string;
  /** Set when valid=false. Drives the rejected_* counters. */
  reason?: IapValidationReason;
}

// TODO(subscription-refinement): Remove 'stepovr_pro_yearly' once all existing yearly subscriptions have fully lapsed.
// Apple product IDs. Lifetime SKU moved to `_v2` after the original was
// deleted in ASC during the launch-pricing reset — Apple product IDs are
// permanent at the team level, so the v1 ID can never be reused.
const APPLE_SUBSCRIPTION_PRODUCTS = [
  'stepovr_pro_monthly',
  'stepovr_pro_yearly',
];
const APPLE_LIFETIME_PRODUCT = 'stepovr_pro_lifetime_v2';

// TODO(subscription-refinement): Remove 'stepovr_pro_yearly' once all existing yearly subscriptions have fully lapsed.
// Google product IDs (kept aligned with Apple for cross-platform consistency).
const GOOGLE_SUBSCRIPTION_PRODUCTS = [
  'stepovr_pro_monthly',
  'stepovr_pro_yearly',
];
const GOOGLE_LIFETIME_PRODUCT = 'stepovr_pro_lifetime_v2';

@Injectable()
export class IapValidationService {
  private readonly logger = new Logger(IapValidationService.name);

  private readonly appleKeyId: string;
  private readonly appleIssuerId: string;
  private readonly applePrivateKey: string;
  private readonly appleBundleId: string;
  private readonly googleServiceAccountKey: string;
  private readonly isProduction: boolean;
  private appleApiClient: AppStoreServerAPIClient | null = null;

  constructor(
    private readonly configService: ConfigService,
    private readonly appleJws: AppleJwsVerifierService,
  ) {
    this.appleKeyId = this.configService.get<string>('APPLE_IAP_KEY_ID') ?? '';
    this.appleIssuerId =
      this.configService.get<string>('APPLE_IAP_ISSUER_ID') ?? '';
    this.applePrivateKey =
      this.configService.get<string>('APPLE_IAP_PRIVATE_KEY') ?? '';
    this.appleBundleId =
      this.configService.get<string>('APPLE_BUNDLE_ID') ?? 'com.stepovr.app';
    this.googleServiceAccountKey =
      this.configService.get<string>('GOOGLE_SERVICE_ACCOUNT_KEY') ?? '';
    this.isProduction =
      this.configService.get<string>('NODE_ENV') === 'production';
  }

  /**
   * Lazy App Store Server API client. Local dev hits SANDBOX; prod hits PRODUCTION.
   * The cordova-plugin-purchase v13 plugin on iOS does not surface the StoreKit 2
   * JWS in any field we can read, so we fetch it server-side by transactionId.
   */
  private getAppleApiClient(): AppStoreServerAPIClient {
    if (this.appleApiClient) return this.appleApiClient;
    if (!this.applePrivateKey || !this.appleKeyId || !this.appleIssuerId) {
      throw new Error(
        'Apple IAP credentials missing — set APPLE_IAP_KEY_ID, APPLE_IAP_ISSUER_ID, APPLE_IAP_PRIVATE_KEY',
      );
    }
    const env = this.isProduction
      ? AppleEnvironment.PRODUCTION
      : AppleEnvironment.SANDBOX;
    this.appleApiClient = new AppStoreServerAPIClient(
      this.applePrivateKey,
      this.appleKeyId,
      this.appleIssuerId,
      this.appleBundleId,
      env,
    );
    return this.appleApiClient;
  }

  /**
   * Validate an Apple purchase by transactionId — fetches the signed JWS via
   * the App Store Server API, then runs it through the same JWS verification
   * path used for client-supplied receipts.
   *
   * In sandbox, Apple sometimes returns 404 for transactions that were just
   * made; the client should retry briefly. We surface that as an invalid
   * result rather than throwing so the existing error path applies.
   */
  async validateAppleTransactionId(
    transactionId: string,
    expectedProductId: string,
  ): Promise<IapValidationResult> {
    // Surface a config-shaped failure differently from an API-shaped failure
    // so on-call doesn't waste time chasing Apple when the env vars are wrong.
    let client: AppStoreServerAPIClient;
    try {
      client = this.getAppleApiClient();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Apple IAP misconfigured (cannot construct API client): ${msg}`,
      );
      return this.invalidResult(expectedProductId);
    }

    let signedTransaction: string;
    try {
      const response = await client.getTransactionInfo(transactionId);
      signedTransaction = response.signedTransactionInfo ?? '';
      if (!signedTransaction) {
        this.logger.warn(
          `Apple transactionInfo missing signedTransactionInfo for tx=${transactionId}`,
        );
        return this.invalidResult(expectedProductId);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Apple getTransactionInfo failed for tx=${transactionId}: ${msg}`,
      );
      return this.invalidResult(expectedProductId);
    }
    return this.validateAppleReceipt(signedTransaction, expectedProductId);
  }

  // ─── Apple App Store Server API v2 ──────────────────────────────────

  /**
   * Validate an Apple IAP receipt (JWS signed transaction).
   * Decodes the JWS, verifies bundleId/productId/environment.
   *
   * B2 fix: signature verification routes through AppleJwsVerifierService
   * which validates the cert chain against Apple's root CAs (G2/G3/classic),
   * NOT the Apple ID OIDC JWKS the previous code used. The wrong-JWKS bug
   * meant every real production receipt failed signature verification and
   * landed in the invalid branch. The library also enforces bundleId and
   * environment internally — duplicate checks here kept as defense-in-depth.
   */
  async validateAppleReceipt(
    signedTransaction: string,
    expectedProductId: string,
  ): Promise<IapValidationResult> {
    let decoded: JWSTransactionDecodedPayload;
    try {
      decoded = await this.appleJws.verifyTransaction(signedTransaction);
    } catch (verifyErr) {
      const msg =
        verifyErr instanceof Error ? verifyErr.message : String(verifyErr);
      this.logger.warn(`Apple JWS signature verification failed: ${msg}`);
      return this.invalidResult(expectedProductId, 'invalid_signature');
    }

    const bundleId = decoded.bundleId;
    const productId = decoded.productId;
    const environment = decoded.environment;
    const transactionId = decoded.transactionId;
    const originalTransactionId = decoded.originalTransactionId;
    const expiresDate = decoded.expiresDate;

    // Verify bundle ID (defense-in-depth — the library also checks this).
    if (bundleId !== this.appleBundleId) {
      this.logger.warn(
        `Apple receipt bundleId mismatch: expected ${this.appleBundleId}, got ${bundleId}`,
      );
      return this.invalidResult(expectedProductId);
    }

    // Verify product ID — caller is asking about a specific product.
    if (productId !== expectedProductId) {
      this.logger.warn(
        `Apple receipt productId mismatch: expected ${expectedProductId}, got ${productId}`,
      );
      return this.invalidResult(expectedProductId, 'unknown_product');
    }

    // Verify environment. The library binds itself to one Environment at
    // construction time, but a sandbox token shouldn't grant prod access
    // even if our env config drifts.
    const expectedEnv = this.isProduction ? 'Production' : 'Sandbox';
    if (environment !== expectedEnv) {
      this.logger.warn(
        `Apple receipt environment mismatch: expected ${expectedEnv}, got ${environment}`,
      );
      // In development, allow sandbox receipts regardless.
      if (this.isProduction) {
        return this.invalidResult(expectedProductId);
      }
    }

    const purchaseType = this.getApplePurchaseType(productId!);

    return {
      valid: true,
      productId: productId!,
      purchaseType,
      transactionId: transactionId ?? '',
      originalTransactionId,
      expiresAt: expiresDate ? new Date(expiresDate).toISOString() : undefined,
    };
  }

  /**
   * Generate an Apple App Store Server API JWT for authenticated requests.
   */
  async generateAppleApiToken(): Promise<string> {
    if (!this.appleKeyId || !this.appleIssuerId || !this.applePrivateKey) {
      throw new Error('Apple IAP credentials not configured');
    }

    const privateKey = await jose.importPKCS8(this.applePrivateKey, 'ES256');

    const jwt = await new jose.SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: this.appleKeyId, typ: 'JWT' })
      .setIssuer(this.appleIssuerId)
      .setIssuedAt()
      .setExpirationTime('1h')
      .setAudience('appstoreconnect-v1')
      .sign(privateKey);

    return jwt;
  }

  private getApplePurchaseType(productId: string): 'subscription' | 'lifetime' {
    if (APPLE_SUBSCRIPTION_PRODUCTS.includes(productId)) return 'subscription';
    if (productId === APPLE_LIFETIME_PRODUCT) return 'lifetime';
    // Default to subscription for unknown products
    this.logger.warn(
      `Unknown Apple productId: ${productId}, defaulting to subscription`,
    );
    return 'subscription';
  }

  // ─── Google Play Developer API ──────────────────────────────────────

  /**
   * Validate a Google Play purchase token.
   * Uses purchases.products.get for lifetime and purchases.subscriptions.get for monthly.
   */
  async validateGoogleReceipt(
    purchaseToken: string,
    productId: string,
  ): Promise<IapValidationResult> {
    try {
      const auth = await this.getGoogleAuthClient();
      const androidPublisher = google.androidpublisher({ version: 'v3', auth });
      const packageName =
        this.configService.get<string>('GOOGLE_PACKAGE_NAME') ??
        this.appleBundleId;

      const purchaseType = this.getGooglePurchaseType(productId);

      if (purchaseType === 'lifetime') {
        return await this.validateGoogleProduct(
          androidPublisher,
          packageName,
          productId,
          purchaseToken,
        );
      } else {
        return await this.validateGoogleSubscription(
          androidPublisher,
          packageName,
          productId,
          purchaseToken,
        );
      }
    } catch (err: any) {
      this.logger.error(`Google receipt validation failed: ${err.message}`);
      return this.invalidResult(productId);
    }
  }

  private async validateGoogleProduct(
    androidPublisher: any,
    packageName: string,
    productId: string,
    purchaseToken: string,
  ): Promise<IapValidationResult> {
    const response = await androidPublisher.purchases.products.get({
      packageName,
      productId,
      token: purchaseToken,
    });

    const purchase = response.data;

    // purchaseState: 0 = purchased, 1 = canceled, 2 = pending
    if (purchase.purchaseState !== 0) {
      this.logger.warn(
        `Google product purchase not completed: state=${purchase.purchaseState}`,
      );
      return this.invalidResult(productId, 'state');
    }

    return {
      valid: true,
      productId,
      purchaseType: 'lifetime',
      transactionId: purchase.orderId ?? '',
      originalTransactionId: purchase.orderId ?? undefined,
    };
  }

  private async validateGoogleSubscription(
    androidPublisher: any,
    packageName: string,
    productId: string,
    purchaseToken: string,
  ): Promise<IapValidationResult> {
    const response = await androidPublisher.purchases.subscriptions.get({
      packageName,
      subscriptionId: productId,
      token: purchaseToken,
    });

    const subscription = response.data;
    const expiryTimeMs = parseInt(subscription.expiryTimeMillis ?? '0', 10);
    const now = Date.now();

    // Check if subscription is active or in grace period
    // paymentState: 0 = pending, 1 = received, 2 = free trial, 3 = pending deferred upgrade/downgrade
    const isActive = expiryTimeMs > now || subscription.paymentState === 1;

    if (!isActive) {
      this.logger.warn(
        `Google subscription expired: expiryTime=${new Date(expiryTimeMs).toISOString()}`,
      );
      return this.invalidResult(productId, 'state');
    }

    return {
      valid: true,
      productId,
      purchaseType: 'subscription',
      transactionId: subscription.orderId ?? '',
      originalTransactionId: subscription.linkedPurchaseToken ?? undefined,
      expiresAt: new Date(expiryTimeMs).toISOString(),
    };
  }

  private getGooglePurchaseType(
    productId: string,
  ): 'subscription' | 'lifetime' {
    if (GOOGLE_SUBSCRIPTION_PRODUCTS.includes(productId)) return 'subscription';
    if (productId === GOOGLE_LIFETIME_PRODUCT) return 'lifetime';
    this.logger.warn(
      `Unknown Google productId: ${productId}, defaulting to subscription`,
    );
    return 'subscription';
  }

  private async getGoogleAuthClient() {
    if (!this.googleServiceAccountKey) {
      throw new Error('Google service account key not configured');
    }

    let credentials: any;
    try {
      // Try parsing as JSON string first (env var)
      credentials = JSON.parse(this.googleServiceAccountKey);
    } catch {
      // If not JSON, treat as file path
      const fs = await import('fs');
      const raw = fs.readFileSync(this.googleServiceAccountKey, 'utf-8');
      credentials = JSON.parse(raw);
    }

    const auth = new google.auth.GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/androidpublisher'],
    });

    return auth;
  }

  // ─── Helpers ────────────────────────────────────────────────────────

  private invalidResult(
    productId: string,
    reason: IapValidationReason = 'other',
  ): IapValidationResult {
    return {
      valid: false,
      productId,
      purchaseType: 'subscription',
      transactionId: '',
      reason,
    };
  }
}
