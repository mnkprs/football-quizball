/**
 * IapValidationService unit tests.
 *
 * Covers:
 *   Apple path:
 *     - validateAppleTransactionId uses SANDBOX client when NODE_ENV != production
 *     - validateAppleTransactionId returns invalid when AppStoreServerAPIClient throws
 *     - validateAppleReceipt returns invalid (invalid_signature) when JWS verification fails
 *     - validateAppleReceipt returns valid result on successful sandbox verification
 *     - validateAppleReceipt returns invalid (unknown_product) when productId does not match
 *     - validateAppleReceipt returns invalid when bundleId does not match
 *     - validateAppleTransactionId returns invalid when signedTransactionInfo is absent
 *
 *   Google path:
 *     - validateGoogleReceipt calls google.androidpublisher with JSON-parsed credentials
 *     - validateGoogleReceipt returns invalid (state) when purchaseState !== 0
 *     - validateGoogleReceipt returns invalid (other) when productId is not in allowlist
 *       (defaults to subscription path, which uses subscriptions.get not products.get)
 *     - validateGoogleReceipt returns valid for lifetime product with purchaseState=0
 *     - validateGoogleReceipt returns invalid when Google API throws
 *
 * Mocking strategy:
 *   - `@apple/app-store-server-library`: mock AppStoreServerAPIClient constructor
 *   - `./apple-jws-verifier.service`: mock class with verifyTransaction/verifyNotification
 *   - `googleapis`: mock google.androidpublisher and google.auth.GoogleAuth
 *   - `jose`: mock importPKCS8 and SignJWT (only used in generateAppleApiToken, not tested here)
 *
 * All mocks are at module level (hoisted before imports) to prevent Jest from
 * trying to parse the ESM exports inside node_modules/jose.
 */

// ---------------------------------------------------------------------------
// Module-level mocks (hoisted before imports)
// ---------------------------------------------------------------------------

const mockGetTransactionInfo = jest.fn();
const mockAppleApiClientCtor = jest.fn().mockImplementation(() => ({
  getTransactionInfo: mockGetTransactionInfo,
}));

jest.mock('@apple/app-store-server-library', () => {
  const actual = jest.requireActual('@apple/app-store-server-library');
  return {
    ...actual,
    AppStoreServerAPIClient: mockAppleApiClientCtor,
  };
});

const mockVerifyTransaction = jest.fn();
const mockVerifyNotification = jest.fn();

jest.mock('./apple-jws-verifier.service', () => ({
  AppleJwsVerifierService: jest.fn().mockImplementation(() => ({
    verifyTransaction: mockVerifyTransaction,
    verifyNotification: mockVerifyNotification,
  })),
}));

// googleapis mock — products.get and subscriptions.get on the publisher
const mockProductsGet = jest.fn();
const mockSubscriptionsGet = jest.fn();
const mockAndroidPublisher = jest.fn().mockReturnValue({
  purchases: {
    products: { get: mockProductsGet },
    subscriptions: { get: mockSubscriptionsGet },
  },
});

const mockGoogleAuthCtor = jest.fn().mockImplementation(() => ({}));

jest.mock('googleapis', () => ({
  google: {
    androidpublisher: mockAndroidPublisher,
    auth: { GoogleAuth: mockGoogleAuthCtor },
  },
}));

jest.mock('jose', () => ({
  importPKCS8: jest.fn(),
  SignJWT: jest.fn().mockReturnValue({
    setProtectedHeader: jest.fn().mockReturnThis(),
    setIssuer: jest.fn().mockReturnThis(),
    setIssuedAt: jest.fn().mockReturnThis(),
    setExpirationTime: jest.fn().mockReturnThis(),
    setAudience: jest.fn().mockReturnThis(),
    sign: jest.fn().mockResolvedValue('mock.jwt.token'),
  }),
}));

// ---------------------------------------------------------------------------
// Imports (safe after mocks)
// ---------------------------------------------------------------------------

import { ConfigService } from '@nestjs/config';
import { generateKeyPairSync } from 'crypto';
import { Environment } from '@apple/app-store-server-library';
import { IapValidationService } from './iap-validation.service';
import { AppleJwsVerifierService } from './apple-jws-verifier.service';

// A real EC P-256 key so the service's boot-time createPrivateKey() self-check
// passes quietly. The AppStoreServerAPIClient ctor is mocked, so the exact bytes
// are otherwise irrelevant to these tests.
const TEST_APPLE_PRIVATE_KEY = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
}).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Stub ConfigService backed by a plain env record.
 * Keys set to undefined are intentionally excluded (missing config scenario).
 */
function buildConfigService(
  env: Record<string, string | undefined>,
): ConfigService {
  return {
    get: jest.fn(<T>(key: string): T | undefined => env[key] as T | undefined),
  } as unknown as ConfigService;
}

/** Minimal decoded Apple JWS transaction payload. */
function buildAppleDecodedTransaction(
  overrides: Partial<{
    bundleId: string;
    productId: string;
    environment: string;
    transactionId: string;
    originalTransactionId: string;
    expiresDate: number | undefined;
    revocationDate: number;
    revocationReason: number;
  }> = {},
) {
  return {
    bundleId: 'com.stepovr.app',
    productId: 'stepovr_pro_lifetime_v2',
    environment: 'Sandbox',
    transactionId: 'tx-apple-001',
    originalTransactionId: 'orig-tx-apple-001',
    expiresDate: undefined,
    ...overrides,
  };
}

function buildService(
  envOverrides: Record<string, string | undefined> = {},
): IapValidationService {
  const env: Record<string, string | undefined> = {
    NODE_ENV: 'development',
    APPLE_IAP_KEY_ID: 'key-abc',
    APPLE_IAP_ISSUER_ID: 'issuer-xyz',
    APPLE_IAP_PRIVATE_KEY: TEST_APPLE_PRIVATE_KEY,
    APPLE_BUNDLE_ID: 'com.stepovr.app',
    GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({
      type: 'service_account',
      project_id: 'stepovr',
    }),
    GOOGLE_PACKAGE_NAME: 'com.stepovr.app',
    ...envOverrides,
  };
  const config = buildConfigService(env);
  const appleJws =
    new (AppleJwsVerifierService as any)() as AppleJwsVerifierService;
  return new IapValidationService(config, appleJws);
}

// ---------------------------------------------------------------------------
// Apple — validateAppleTransactionId
// ---------------------------------------------------------------------------

describe('IapValidationService — Apple: validateAppleTransactionId', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('calls getTransactionInfo with the transactionId and proceeds to JWS verification', async () => {
    // Arrange
    const decoded = buildAppleDecodedTransaction();
    mockGetTransactionInfo.mockResolvedValueOnce({
      signedTransactionInfo: 'signed.jws.token',
    });
    mockVerifyTransaction.mockResolvedValueOnce(decoded);
    const service = buildService();

    // Act
    const result = await service.validateAppleTransactionId(
      'tx-apple-001',
      'stepovr_pro_lifetime_v2',
    );

    // Assert
    expect(mockGetTransactionInfo).toHaveBeenCalledWith('tx-apple-001');
    expect(mockVerifyTransaction).toHaveBeenCalledWith(
      'signed.jws.token',
      Environment.SANDBOX,
    );
    expect(result.valid).toBe(true);
    expect(result.productId).toBe('stepovr_pro_lifetime_v2');
    expect(result.purchaseType).toBe('lifetime');
    expect(result.transactionId).toBe('tx-apple-001');
  });

  it('uses SANDBOX environment when NODE_ENV is not production', async () => {
    // Arrange
    const decoded = buildAppleDecodedTransaction();
    mockGetTransactionInfo.mockResolvedValueOnce({
      signedTransactionInfo: 'signed.jws.token',
    });
    mockVerifyTransaction.mockResolvedValueOnce(decoded);
    const service = buildService({ NODE_ENV: 'development' });

    // Act
    await service.validateAppleTransactionId(
      'tx-001',
      'stepovr_pro_lifetime_v2',
    );

    // Assert — AppStoreServerAPIClient was constructed with SANDBOX environment
    // (index 4 in constructor args: privateKey, keyId, issuerId, bundleId, env)
    expect(mockAppleApiClientCtor).toHaveBeenCalledTimes(1);
    const ctorCall = mockAppleApiClientCtor.mock.calls[0];
    // Environment.SANDBOX = 'Sandbox' in the apple library
    expect(ctorCall[4]).toMatch(/sandbox/i);
  });

  it('returns invalid result when AppStoreServerAPIClient.getTransactionInfo throws', async () => {
    // Arrange
    mockGetTransactionInfo.mockRejectedValueOnce(new Error('Apple API 404'));
    const service = buildService();

    // Act
    const result = await service.validateAppleTransactionId(
      'tx-not-found',
      'stepovr_pro_lifetime_v2',
    );

    // Assert
    expect(result.valid).toBe(false);
    expect(result.productId).toBe('stepovr_pro_lifetime_v2');
    // JWS verification must NOT have been attempted
    expect(mockVerifyTransaction).not.toHaveBeenCalled();
  });

  it('returns invalid result when signedTransactionInfo is absent from the response', async () => {
    // Arrange — Apple returns a response but without signedTransactionInfo
    mockGetTransactionInfo.mockResolvedValueOnce({
      signedTransactionInfo: undefined,
    });
    const service = buildService();

    // Act
    const result = await service.validateAppleTransactionId(
      'tx-empty',
      'stepovr_pro_lifetime_v2',
    );

    // Assert
    expect(result.valid).toBe(false);
    expect(mockVerifyTransaction).not.toHaveBeenCalled();
  });

  it('returns invalid (other) when Apple IAP credentials are not configured', async () => {
    // Arrange — missing private key causes getAppleApiClient() to throw
    const service = buildService({
      APPLE_IAP_KEY_ID: undefined,
      APPLE_IAP_ISSUER_ID: undefined,
      APPLE_IAP_PRIVATE_KEY: undefined,
    });

    // Act
    const result = await service.validateAppleTransactionId(
      'tx-001',
      'stepovr_pro_lifetime_v2',
    );

    // Assert
    expect(result.valid).toBe(false);
    // The client constructor must NOT have been invoked
    expect(mockAppleApiClientCtor).not.toHaveBeenCalled();
  });

  it('falls back to SANDBOX when the PRODUCTION lookup misses (TestFlight in prod)', async () => {
    // Arrange — production deployment, sandbox (TestFlight) transaction.
    // First lookup (production env) misses; second (sandbox env) hits.
    const decoded = buildAppleDecodedTransaction({ environment: 'Sandbox' });
    mockGetTransactionInfo
      .mockRejectedValueOnce(new Error('Apple 404 TransactionId not found'))
      .mockResolvedValueOnce({ signedTransactionInfo: 'signed.sandbox.jws' });
    mockVerifyTransaction.mockResolvedValueOnce(decoded);
    const service = buildService({
      NODE_ENV: 'production',
      APPLE_APP_ID: '123456789',
    });

    // Act
    const result = await service.validateAppleTransactionId(
      'tx-sandbox',
      'stepovr_pro_lifetime_v2',
    );

    // Assert — valid, and we tried production THEN sandbox
    expect(result.valid).toBe(true);
    expect(mockAppleApiClientCtor).toHaveBeenCalledTimes(2);
    expect(mockAppleApiClientCtor.mock.calls[0]![4]).toMatch(/production/i);
    expect(mockAppleApiClientCtor.mock.calls[1]![4]).toMatch(/sandbox/i);
    // The sandbox JWS was verified against the sandbox environment.
    expect(mockVerifyTransaction).toHaveBeenCalledWith(
      'signed.sandbox.jws',
      Environment.SANDBOX,
    );
  });

  it('does not hit SANDBOX when the PRODUCTION lookup succeeds', async () => {
    // Arrange — production deployment, real production transaction.
    const decoded = buildAppleDecodedTransaction({ environment: 'Production' });
    mockGetTransactionInfo.mockResolvedValueOnce({
      signedTransactionInfo: 'signed.prod.jws',
    });
    mockVerifyTransaction.mockResolvedValueOnce(decoded);
    const service = buildService({
      NODE_ENV: 'production',
      APPLE_APP_ID: '123456789',
    });

    // Act
    const result = await service.validateAppleTransactionId(
      'tx-prod',
      'stepovr_pro_lifetime_v2',
    );

    // Assert — valid on first try, sandbox client never built
    expect(result.valid).toBe(true);
    expect(mockAppleApiClientCtor).toHaveBeenCalledTimes(1);
    expect(mockAppleApiClientCtor.mock.calls[0]![4]).toMatch(/production/i);
    expect(mockVerifyTransaction).toHaveBeenCalledWith(
      'signed.prod.jws',
      Environment.PRODUCTION,
    );
  });
});

// ---------------------------------------------------------------------------
// Apple — validateAppleReceipt (JWS path)
// ---------------------------------------------------------------------------

describe('IapValidationService — Apple: validateAppleReceipt', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns invalid with reason=invalid_signature when JWS verification throws', async () => {
    // Arrange
    mockVerifyTransaction.mockRejectedValueOnce(
      new Error('chain validation failed'),
    );
    const service = buildService();

    // Act
    const result = await service.validateAppleReceipt(
      'bad.signed.jws',
      'stepovr_pro_lifetime_v2',
    );

    // Assert
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('invalid_signature');
  });

  it('returns valid lifetime result for a correct sandbox JWS', async () => {
    // Arrange
    const decoded = buildAppleDecodedTransaction();
    mockVerifyTransaction.mockResolvedValueOnce(decoded);
    const service = buildService({ NODE_ENV: 'development' });

    // Act
    const result = await service.validateAppleReceipt(
      'good.sandbox.jws',
      'stepovr_pro_lifetime_v2',
    );

    // Assert
    expect(result.valid).toBe(true);
    expect(result.purchaseType).toBe('lifetime');
    expect(result.transactionId).toBe('tx-apple-001');
    expect(result.originalTransactionId).toBe('orig-tx-apple-001');
  });

  it('returns invalid with reason=unknown_product when productId does not match expected', async () => {
    // Arrange — receipt is for a different product
    const decoded = buildAppleDecodedTransaction({
      productId: 'stepovr_pro_monthly',
    });
    mockVerifyTransaction.mockResolvedValueOnce(decoded);
    const service = buildService();

    // Act
    const result = await service.validateAppleReceipt(
      'jws.token',
      'stepovr_pro_lifetime_v2',
    );

    // Assert
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('unknown_product');
  });

  it('returns invalid when decoded bundleId does not match configured bundleId', async () => {
    // Arrange — receipt is for a different app
    const decoded = buildAppleDecodedTransaction({ bundleId: 'com.other.app' });
    mockVerifyTransaction.mockResolvedValueOnce(decoded);
    const service = buildService();

    // Act
    const result = await service.validateAppleReceipt(
      'jws.token',
      'stepovr_pro_lifetime_v2',
    );

    // Assert
    expect(result.valid).toBe(false);
  });

  it('returns valid for the live monthly SKU (stepovr_pro_monthly_v2)', async () => {
    // The v1 monthly ID is burned in ASC; _v2 is what the client sells.
    const decoded = buildAppleDecodedTransaction({
      productId: 'stepovr_pro_monthly_v2',
      environment: 'Sandbox',
    });
    mockVerifyTransaction.mockResolvedValueOnce(decoded);
    const v2Service = buildService({ NODE_ENV: 'development' });
    const v2Result = await v2Service.validateAppleReceipt(
      'jws.monthly-v2',
      'stepovr_pro_monthly_v2',
    );
    expect(v2Result.valid).toBe(true);
    expect(v2Result.purchaseType).toBe('subscription');
  });

  it('returns valid for subscription productId (monthly)', async () => {
    // Arrange
    const decoded = buildAppleDecodedTransaction({
      productId: 'stepovr_pro_monthly',
      environment: 'Sandbox',
    });
    mockVerifyTransaction.mockResolvedValueOnce(decoded);
    const service = buildService({ NODE_ENV: 'development' });

    // Act
    const result = await service.validateAppleReceipt(
      'jws.monthly',
      'stepovr_pro_monthly',
    );

    // Assert
    expect(result.valid).toBe(true);
    expect(result.purchaseType).toBe('subscription');
  });

  it('returns invalid in production when environment is Sandbox (env mismatch)', async () => {
    // Arrange — production env but sandbox receipt
    const decoded = buildAppleDecodedTransaction({ environment: 'Sandbox' });
    mockVerifyTransaction.mockResolvedValueOnce(decoded);
    const service = buildService({ NODE_ENV: 'production' });

    // Act
    const result = await service.validateAppleReceipt(
      'sandbox.jws',
      'stepovr_pro_lifetime_v2',
    );

    // Assert — production rejects sandbox receipts
    expect(result.valid).toBe(false);
  });

  it('returns invalid with reason=state when Apple marked the transaction revoked (refund)', async () => {
    const decoded = buildAppleDecodedTransaction({
      revocationDate: 1_700_000_000_000,
      revocationReason: 0,
    });
    mockVerifyTransaction.mockResolvedValueOnce(decoded);
    const service = buildService({ NODE_ENV: 'development' });

    const result = await service.validateAppleReceipt(
      'revoked.jws',
      'stepovr_pro_lifetime_v2',
    );

    expect(result.valid).toBe(false);
    expect(result.reason).toBe('state');
  });
});

// ---------------------------------------------------------------------------
// Google — validateGoogleReceipt (lifetime product via purchases.products.get)
// ---------------------------------------------------------------------------

describe('IapValidationService — Google: validateGoogleReceipt (lifetime)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('calls google.androidpublisher with credentials parsed from JSON env var', async () => {
    // Arrange
    mockProductsGet.mockResolvedValueOnce({
      data: { purchaseState: 0, orderId: 'GPA.123' },
    });
    const serviceAccountJson = JSON.stringify({
      type: 'service_account',
      project_id: 'stepovr',
    });
    const service = buildService({
      GOOGLE_SERVICE_ACCOUNT_KEY: serviceAccountJson,
    });

    // Act
    await service.validateGoogleReceipt(
      'purchase-token-abc',
      'stepovr_pro_lifetime_v2',
    );

    // Assert — GoogleAuth was constructed with parsed JSON credentials
    expect(mockGoogleAuthCtor).toHaveBeenCalledTimes(1);
    const authCtorCall = mockGoogleAuthCtor.mock.calls[0][0];
    expect(authCtorCall.credentials).toEqual({
      type: 'service_account',
      project_id: 'stepovr',
    });
    expect(authCtorCall.scopes).toContain(
      'https://www.googleapis.com/auth/androidpublisher',
    );
  });

  it('returns valid lifetime result when purchaseState is 0 (PURCHASED)', async () => {
    // Arrange
    mockProductsGet.mockResolvedValueOnce({
      data: { purchaseState: 0, orderId: 'GPA.456' },
    });
    const service = buildService();

    // Act
    const result = await service.validateGoogleReceipt(
      'token-xyz',
      'stepovr_pro_lifetime_v2',
    );

    // Assert
    expect(result.valid).toBe(true);
    expect(result.purchaseType).toBe('lifetime');
    expect(result.transactionId).toBe('GPA.456');
    expect(result.productId).toBe('stepovr_pro_lifetime_v2');
  });

  it('returns invalid with reason=state when purchaseState is not 0', async () => {
    // Arrange — purchaseState 1 = canceled, 2 = pending
    mockProductsGet.mockResolvedValueOnce({
      data: { purchaseState: 1, orderId: 'GPA.canceled' },
    });
    const service = buildService();

    // Act
    const result = await service.validateGoogleReceipt(
      'token-canceled',
      'stepovr_pro_lifetime_v2',
    );

    // Assert
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('state');
  });

  it('returns invalid with reason=state for pending purchase (purchaseState=2)', async () => {
    // Arrange
    mockProductsGet.mockResolvedValueOnce({
      data: { purchaseState: 2, orderId: 'GPA.pending' },
    });
    const service = buildService();

    // Act
    const result = await service.validateGoogleReceipt(
      'token-pending',
      'stepovr_pro_lifetime_v2',
    );

    // Assert
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('state');
  });

  it('returns invalid (other) when the Google API throws', async () => {
    // Arrange
    mockProductsGet.mockRejectedValueOnce(new Error('Google 503'));
    const service = buildService();

    // Act
    const result = await service.validateGoogleReceipt(
      'token-error',
      'stepovr_pro_lifetime_v2',
    );

    // Assert
    expect(result.valid).toBe(false);
    // Outer catch wraps to reason 'other' (invalidResult default)
  });

  it('returns invalid (other) when Google credentials are not configured', async () => {
    // Arrange
    const service = buildService({ GOOGLE_SERVICE_ACCOUNT_KEY: undefined });

    // Act
    const result = await service.validateGoogleReceipt(
      'token-1',
      'stepovr_pro_lifetime_v2',
    );

    // Assert
    expect(result.valid).toBe(false);
    expect(mockGoogleAuthCtor).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Google — validateGoogleReceipt (subscription via purchases.subscriptions.get)
// ---------------------------------------------------------------------------

describe('IapValidationService — Google: validateGoogleReceipt (subscription)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns valid subscription result when subscription is active (expiryTime in future)', async () => {
    // Arrange
    const expiryMs = Date.now() + 30 * 24 * 60 * 60 * 1000; // 30 days in future
    mockSubscriptionsGet.mockResolvedValueOnce({
      data: {
        expiryTimeMillis: String(expiryMs),
        paymentState: 1,
        orderId: 'GPA.sub-001',
      },
    });
    const service = buildService();

    // Act
    const result = await service.validateGoogleReceipt(
      'sub-token',
      'stepovr_pro_monthly',
    );

    // Assert
    expect(result.valid).toBe(true);
    expect(result.purchaseType).toBe('subscription');
    expect(result.expiresAt).toBeDefined();
  });

  it('returns invalid with reason=state when subscription has expired', async () => {
    // Arrange — expiryTime is in the past
    const expiredMs = Date.now() - 60 * 1000; // 1 minute ago
    mockSubscriptionsGet.mockResolvedValueOnce({
      data: {
        expiryTimeMillis: String(expiredMs),
        paymentState: 0, // pending
        orderId: 'GPA.sub-expired',
      },
    });
    const service = buildService();

    // Act
    const result = await service.validateGoogleReceipt(
      'expired-token',
      'stepovr_pro_monthly',
    );

    // Assert
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('state');
  });
});
