import { AdsPowerService } from './ads-power.service';
import { SupabaseService } from '../supabase/supabase.service';
import { POINTS_VALUES } from '../stepovr/stepovr.constants';

/**
 * AdsPowerService — the intent-token half of watch-ad-for-a-charge
 * (Monetization v3 Phase 3, advisory §4): the ad-fundable allowlist, the
 * remaining-today math (min of the 2/day charge cap and the SHARED 5/day
 * rewarded pool), the intent insert, and the cap/pool plumbing into
 * grant_power_charge_from_ad. All value movement is mocked at the RPC
 * boundary — this service must never move value itself.
 */
describe('AdsPowerService', () => {
  const USER = '11111111-2222-3333-4444-555555555555';

  let rpc: jest.Mock;
  let insertSingle: jest.Mock;
  let service: AdsPowerService;

  function counts(chargeGrants: number, ads: number) {
    rpc.mockImplementation((fn: string) =>
      fn === 'power_ad_remaining_today'
        ? Promise.resolve({
            data: { charge_grants_today: chargeGrants, ads_today: ads },
            error: null,
          })
        : Promise.resolve({ data: null, error: null }),
    );
  }

  beforeEach(() => {
    rpc = jest.fn().mockResolvedValue({ data: {}, error: null });
    insertSingle = jest
      .fn()
      .mockResolvedValue({ data: { id: 'intent-uuid' }, error: null });
    const client = {
      rpc,
      from: jest.fn().mockReturnValue({
        insert: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({ single: insertSingle }),
        }),
        // createIntent prunes the user's dead intents before inserting.
        delete: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            or: jest.fn().mockResolvedValue({ error: null }),
          }),
        }),
      }),
    };
    service = new AdsPowerService({ client } as unknown as SupabaseService);
  });

  describe('isAdFundable (cheap powers only)', () => {
    it('allows exactly fifty_fifty, double_points, letter_reveal', () => {
      expect(service.isAdFundable('fifty_fifty')).toBe(true);
      expect(service.isAdFundable('double_points')).toBe(true);
      expect(service.isAdFundable('letter_reveal')).toBe(true);
    });

    it('rejects the per-duel-scarce and unknown powers', () => {
      expect(service.isAdFundable('skip')).toBe(false);
      expect(service.isAdFundable('second_chance')).toBe(false);
      expect(service.isAdFundable('time_plus')).toBe(false);
      expect(service.isAdFundable('')).toBe(false);
    });
  });

  describe('remainingToday (shared-pool math)', () => {
    it('is the charge cap when nothing was redeemed today', async () => {
      counts(0, 0);
      expect(await service.remainingToday(USER)).toBe(
        POINTS_VALUES.POWER_AD_DAILY_CAP,
      );
    });

    it('is limited by the charge cap even with pool room left', async () => {
      counts(2, 2); // 2 charge grants, 3 pool slots left
      expect(await service.remainingToday(USER)).toBe(0);
    });

    it('is limited by the SHARED pool: 4 points-ads leave only 1 charge slot', async () => {
      counts(0, 4);
      expect(await service.remainingToday(USER)).toBe(1);
    });

    it('is 0 when the shared pool is exhausted by points-ads alone', async () => {
      counts(0, 5);
      expect(await service.remainingToday(USER)).toBe(0);
    });

    it('throws on RPC error (the caller must not fail open)', async () => {
      rpc.mockResolvedValue({ data: null, error: { message: 'db down' } });
      await expect(service.remainingToday(USER)).rejects.toThrow(
        'power_ad_remaining_today failed',
      );
    });
  });

  describe('createIntent', () => {
    it('inserts an intent and returns id + remaining when allowance exists', async () => {
      counts(0, 1);
      const res = await service.createIntent(USER, 'fifty_fifty');
      expect(res).toEqual({ intent_id: 'intent-uuid', remaining_today: 2 });
    });

    it('returns null (→ 409 upstream) at the cap WITHOUT recording an intent', async () => {
      counts(2, 2);
      const res = await service.createIntent(USER, 'fifty_fifty');
      expect(res).toBeNull();
      expect(insertSingle).not.toHaveBeenCalled();
    });

    it('throws when the intent insert fails', async () => {
      counts(0, 0);
      insertSingle.mockResolvedValue({
        data: null,
        error: { message: 'insert failed' },
      });
      await expect(service.createIntent(USER, 'fifty_fifty')).rejects.toThrow(
        'intent_insert_failed',
      );
    });
  });

  describe('grantChargeFromAd (RPC plumbing)', () => {
    it('passes user, tx, intent id and BOTH caps to grant_power_charge_from_ad', async () => {
      rpc.mockResolvedValue({
        data: { granted: true, power: 'fifty_fifty', charges: 1, remaining_today: 1 },
        error: null,
      });
      const res = await service.grantChargeFromAd(USER, 'tx-1', 'intent-1');
      expect(rpc).toHaveBeenCalledWith('grant_power_charge_from_ad', {
        p_user_id: USER,
        p_tx_id: 'tx-1',
        p_intent_id: 'intent-1',
        p_charge_daily_cap: POINTS_VALUES.POWER_AD_DAILY_CAP,
        p_pool_daily_cap: POINTS_VALUES.AD_REWARD_DAILY_CAP,
      });
      expect(res.granted).toBe(true);
      expect(res.charges).toBe(1);
    });

    it('passes a null intent id through (server-side fallback path)', async () => {
      rpc.mockResolvedValue({ data: { granted: false, error: 'no_intent' }, error: null });
      const res = await service.grantChargeFromAd(USER, 'tx-1', null);
      expect(rpc).toHaveBeenCalledWith(
        'grant_power_charge_from_ad',
        expect.objectContaining({ p_intent_id: null }),
      );
      expect(res).toEqual({ granted: false, error: 'no_intent' });
    });

    it('throws on RPC error so the SSV handler 500s and AdMob retries', async () => {
      rpc.mockResolvedValue({ data: null, error: { message: 'db down' } });
      await expect(
        service.grantChargeFromAd(USER, 'tx-1', null),
      ).rejects.toThrow('grant_power_charge_from_ad failed');
    });
  });
});
