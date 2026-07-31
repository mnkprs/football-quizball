import * as crypto from 'crypto';
import { AdsSsvService } from './ads-ssv.service';
import { AdsPowerService } from './ads-power.service';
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
  let adsPower: { grantChargeFromAd: jest.Mock };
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
    adsPower = {
      grantChargeFromAd: jest
        .fn()
        .mockResolvedValue({ granted: true, power: 'fifty_fifty', charges: 1 }),
    };
    service = new AdsSsvService(
      supabase as unknown as SupabaseService,
      adsPower as unknown as AdsPowerService,
    );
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
    const res = await service.handleDuelCallback(
      url(content, 'not-a-real-sig'),
    );
    expect(res.status).toBe(400);
    expect(supabase.grantDuelBonusFromAd).not.toHaveBeenCalled();
  });

  it('acks a non-UUID user_id ping as 200, no grant (AdMob Verify-URL check)', async () => {
    // AdMob's console "Verify URL" sends a signed ping with NO user_id and a
    // dummy transaction_id. It needs HTTP 200 to accept the URL; it is not a
    // grant. Real reward callbacks carry our UUID user_id, so this can't be
    // abused to mint a duel.
    const content = `transaction_id=123456789&ad_unit=1234567890&user_id=`;
    const res = await service.handleDuelCallback(url(content, sign(content)));
    expect(res.status).toBe(200);
    expect(supabase.grantDuelBonusFromAd).not.toHaveBeenCalled();
  });

  it('acks a missing-user_id ping as 200, no grant', async () => {
    // No user_id param at all (the exact shape AdMob's Verify-URL ping sends).
    const content = `ad_network=admob&reward_amount=1&transaction_id=123456789`;
    const res = await service.handleDuelCallback(url(content, sign(content)));
    expect(res.status).toBe(200);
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

  // AdMob's "Verify URL" console check and uptime probes hit the endpoint
  // without a signed reward payload and require HTTP 200 to accept the URL.
  // These requests carry no signature/key_id, so they must ack 200 and grant
  // nothing — the grant path only runs once a real signed callback verifies.
  it('acks a bare URL with no query (Verify URL / health probe) → 200, no grant', async () => {
    const res = await service.handleDuelCallback('/api/ads/ssv/duel');
    expect(res.status).toBe(200);
    expect(supabase.grantDuelBonusFromAd).not.toHaveBeenCalled();
  });

  it('acks a no-signature request (Verify URL ping) → 200, no grant', async () => {
    const res = await service.handleDuelCallback(
      `/api/ads/ssv/duel?user_id=${USER_ID}`,
    );
    expect(res.status).toBe(200);
    expect(supabase.grantDuelBonusFromAd).not.toHaveBeenCalled();
  });

  it('acks reward params present but signature missing → 200, no grant', async () => {
    const res = await service.handleDuelCallback(
      `/api/ads/ssv/duel?ad_network=admob&reward_amount=1&reward_item=duel&transaction_id=${TX}&user_id=${USER_ID}`,
    );
    expect(res.status).toBe(200);
    expect(supabase.grantDuelBonusFromAd).not.toHaveBeenCalled();
  });

  /**
   * Points faucet callback (Monetization v2 Phase 3) — same verification
   * pipeline via handleRewardCallback; these tests pin the points-specific
   * grant mapping (granted / duplicate / cap_reached all ack 200; a rejected
   * grant surfaces as 500 so AdMob retries a transient, and never silently).
   */
  describe('handlePointsCallback (rewarded→Points faucet)', () => {
    let grantPointsFromAd: jest.Mock;

    beforeEach(() => {
      grantPointsFromAd = jest
        .fn()
        .mockResolvedValue({ granted: true, amount: 20, remaining_points: 40 });
      (supabase as unknown as Record<string, unknown>).grantPointsFromAd =
        grantPointsFromAd;
    });

    const pointsUrl = (content: string, signature: string): string =>
      `/api/ads/ssv/points?${content}&signature=${signature}&key_id=${KEY_ID}`;

    it('accepts a genuine signature and credits Points (200)', async () => {
      const content = `ad_network=admob&reward_amount=20&reward_item=points&transaction_id=${TX}&user_id=${USER_ID}`;
      const res = await service.handlePointsCallback(
        pointsUrl(content, sign(content)),
      );
      expect(res.status).toBe(200);
      expect(grantPointsFromAd).toHaveBeenCalledWith(USER_ID, TX);
    });

    it('acks a verified duplicate and a capped ad as 200 (idempotent, no retry storm)', async () => {
      const content = `ad_network=admob&reward_amount=20&reward_item=points&transaction_id=${TX}&user_id=${USER_ID}`;
      grantPointsFromAd.mockResolvedValueOnce({
        granted: false,
        duplicate: true,
      });
      expect(
        (await service.handlePointsCallback(pointsUrl(content, sign(content))))
          .status,
      ).toBe(200);
      grantPointsFromAd.mockResolvedValueOnce({
        granted: false,
        cap_reached: true,
      });
      expect(
        (await service.handlePointsCallback(pointsUrl(content, sign(content))))
          .status,
      ).toBe(200);
    });

    it('rejects tampered content (400) without granting', async () => {
      const content = `ad_network=admob&reward_amount=20&reward_item=points&transaction_id=${TX}&user_id=${USER_ID}`;
      const tampered = content.replace('reward_amount=20', 'reward_amount=999');
      const res = await service.handlePointsCallback(
        pointsUrl(tampered, sign(content)),
      );
      expect(res.status).toBe(400);
      expect(grantPointsFromAd).not.toHaveBeenCalled();
    });

    it('returns 500 when the grant is rejected (user_not_found) so it is never silent', async () => {
      const content = `ad_network=admob&reward_amount=20&reward_item=points&transaction_id=${TX}&user_id=${USER_ID}`;
      grantPointsFromAd.mockResolvedValueOnce({
        granted: false,
        error: 'user_not_found',
      });
      const res = await service.handlePointsCallback(
        pointsUrl(content, sign(content)),
      );
      expect(res.status).toBe(500);
    });
  });

  /**
   * Power-charge callback (Monetization v3 Phase 3) — same verification
   * pipeline; these tests pin the intent-token contract: custom_data is
   * untrusted, so ONLY a UUID from it is forwarded as the intent id (anything
   * else — including a power name a modded client smuggled in — degrades to
   * the server-side most-recent-intent fallback).
   */
  describe('handlePowerCallback (rewarded→power charge)', () => {
    const INTENT_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

    const powerUrl = (content: string, signature: string): string =>
      `/api/ads/ssv/power?${content}&signature=${signature}&key_id=${KEY_ID}`;

    it('accepts a genuine signature and forwards the UUID intent id (200)', async () => {
      const content = `ad_network=admob&custom_data=${INTENT_ID}&reward_amount=1&reward_item=charge&transaction_id=${TX}&user_id=${USER_ID}`;
      const res = await service.handlePowerCallback(
        powerUrl(content, sign(content)),
      );
      expect(res.status).toBe(200);
      expect(adsPower.grantChargeFromAd).toHaveBeenCalledWith(
        USER_ID,
        TX,
        INTENT_ID,
      );
    });

    it('passes a null intent id when custom_data is absent (server-side fallback)', async () => {
      const content = `ad_network=admob&reward_amount=1&reward_item=charge&transaction_id=${TX}&user_id=${USER_ID}`;
      const res = await service.handlePowerCallback(
        powerUrl(content, sign(content)),
      );
      expect(res.status).toBe(200);
      expect(adsPower.grantChargeFromAd).toHaveBeenCalledWith(USER_ID, TX, null);
    });

    it('never forwards non-UUID custom_data (a smuggled power name degrades to null)', async () => {
      const content = `ad_network=admob&custom_data=second_chance&reward_amount=1&reward_item=charge&transaction_id=${TX}&user_id=${USER_ID}`;
      const res = await service.handlePowerCallback(
        powerUrl(content, sign(content)),
      );
      expect(res.status).toBe(200);
      expect(adsPower.grantChargeFromAd).toHaveBeenCalledWith(USER_ID, TX, null);
    });

    it('acks duplicate / cap_reached / no_intent as 200 (no retry storm, no grant retry)', async () => {
      const content = `transaction_id=${TX}&user_id=${USER_ID}`;
      for (const verdict of [
        { granted: false, duplicate: true },
        { granted: false, cap_reached: true },
        { granted: false, error: 'no_intent' },
      ]) {
        adsPower.grantChargeFromAd.mockResolvedValueOnce(verdict);
        const res = await service.handlePowerCallback(
          powerUrl(content, sign(content)),
        );
        expect(res.status).toBe(200);
      }
    });

    it('rejects tampered content (400) without granting', async () => {
      const content = `custom_data=${INTENT_ID}&transaction_id=${TX}&user_id=${USER_ID}`;
      const tampered = content.replace(INTENT_ID, 'ffffffff-0000-0000-0000-000000000000');
      const res = await service.handlePowerCallback(
        powerUrl(tampered, sign(content)),
      );
      expect(res.status).toBe(400);
      expect(adsPower.grantChargeFromAd).not.toHaveBeenCalled();
    });

    it('returns 500 when the grant is rejected (power_not_ad_fundable) so it is never silent', async () => {
      const content = `transaction_id=${TX}&user_id=${USER_ID}`;
      adsPower.grantChargeFromAd.mockResolvedValueOnce({
        granted: false,
        error: 'power_not_ad_fundable',
      });
      const res = await service.handlePowerCallback(
        powerUrl(content, sign(content)),
      );
      expect(res.status).toBe(500);
    });
  });
});
