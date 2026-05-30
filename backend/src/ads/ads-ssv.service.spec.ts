import * as crypto from 'crypto';
import { AdsSsvService } from './ads-ssv.service';
import { SupabaseService } from '../supabase/supabase.service';

/**
 * Security-critical: these tests sign callback content with a real P-256 key
 * and assert the verifier accepts genuine AdMob signatures while rejecting
 * forged, tampered, and malformed ones — and that a duel is granted ONLY after
 * a signature verifies.
 */
describe('AdsSsvService — duel SSV verification', () => {
  let service: AdsSsvService;
  let supabase: { grantDuelBonusFromAd: jest.Mock };
  let keyPair: crypto.KeyPairKeyObjectResult;
  let publicPem: string;

  const KEY_ID = '3335741209';
  const USER_ID = '11111111-2222-3333-4444-555555555555';
  const TX = 'tx-abc-123';

  const sign = (content: string): string =>
    crypto
      .sign('sha256', Buffer.from(content, 'utf8'), {
        key: keyPair.privateKey,
        dsaEncoding: 'der',
      })
      .toString('base64url');

  const url = (content: string, signature: string, keyId = KEY_ID): string =>
    `/api/ads/ssv/duel?${content}&signature=${signature}&key_id=${keyId}`;

  beforeAll(() => {
    keyPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    publicPem = keyPair.publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString();
  });

  beforeEach(() => {
    supabase = { grantDuelBonusFromAd: jest.fn().mockResolvedValue(true) };
    service = new AdsSsvService(supabase as unknown as SupabaseService);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        keys: [{ keyId: Number(KEY_ID), pem: publicPem, base64: '' }],
      }),
    }) as unknown as typeof fetch;
  });

  it('accepts a genuine signature and grants the bonus (200)', async () => {
    const content = `ad_network=admob&reward_amount=1&reward_item=duel&timestamp=123&transaction_id=${TX}&user_id=${USER_ID}`;
    const res = await service.handleDuelCallback(url(content, sign(content)));
    expect(res.status).toBe(200);
    expect(supabase.grantDuelBonusFromAd).toHaveBeenCalledWith(USER_ID, TX);
  });

  it('rejects tampered content (400) and does not grant', async () => {
    const signed = `transaction_id=${TX}&user_id=${USER_ID}`;
    const signature = sign(signed);
    const tampered = `transaction_id=${TX}&user_id=99999999-2222-3333-4444-555555555555`;
    const res = await service.handleDuelCallback(url(tampered, signature));
    expect(res.status).toBe(400);
    expect(supabase.grantDuelBonusFromAd).not.toHaveBeenCalled();
  });

  it('rejects a forged/garbage signature (400) and does not grant', async () => {
    const content = `transaction_id=${TX}&user_id=${USER_ID}`;
    const res = await service.handleDuelCallback(url(content, 'not-a-real-sig'));
    expect(res.status).toBe(400);
    expect(supabase.grantDuelBonusFromAd).not.toHaveBeenCalled();
  });

  it('rejects a non-UUID user_id before any crypto/DB work (400)', async () => {
    const content = `transaction_id=${TX}&user_id=not-a-uuid`;
    const res = await service.handleDuelCallback(url(content, sign(content)));
    expect(res.status).toBe(400);
    expect(supabase.grantDuelBonusFromAd).not.toHaveBeenCalled();
  });

  it('treats a verified duplicate as success (200) — idempotent', async () => {
    supabase.grantDuelBonusFromAd.mockResolvedValue(false); // already processed
    const content = `transaction_id=${TX}&user_id=${USER_ID}`;
    const res = await service.handleDuelCallback(url(content, sign(content)));
    expect(res.status).toBe(200);
  });

  it('returns 500 when the grant throws so AdMob retries', async () => {
    supabase.grantDuelBonusFromAd.mockRejectedValue(new Error('db down'));
    const content = `transaction_id=${TX}&user_id=${USER_ID}`;
    const res = await service.handleDuelCallback(url(content, sign(content)));
    expect(res.status).toBe(500);
  });

  it('returns 400 for a malformed callback (no signature param)', async () => {
    const res = await service.handleDuelCallback(
      `/api/ads/ssv/duel?user_id=${USER_ID}`,
    );
    expect(res.status).toBe(400);
    expect(supabase.grantDuelBonusFromAd).not.toHaveBeenCalled();
  });
});
