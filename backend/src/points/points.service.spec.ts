import { PointsService } from './points.service';

/**
 * PointsService is the single gateway to the points ledger: grant/spend
 * forward verbatim to the idempotent RPCs (the atomicity lives in the DB),
 * and getLedger combines balance + history for the read endpoint.
 */
describe('PointsService', () => {
  let grantPoints: jest.Mock;
  let spendPoints: jest.Mock;
  let getPointsLedger: jest.Mock;
  let getProfile: jest.Mock;
  let service: PointsService;

  beforeEach(() => {
    grantPoints = jest.fn();
    spendPoints = jest.fn();
    getPointsLedger = jest.fn();
    getProfile = jest.fn();
    service = new PointsService({
      grantPoints,
      spendPoints,
      getPointsLedger,
      getProfile,
    } as any);
  });

  it('grant forwards user, amount, reason, idempotency key and ref to the RPC layer', async () => {
    grantPoints.mockResolvedValue({
      success: true,
      granted: 20,
      remaining_points: 70,
    });
    const res = await service.grant(
      'user-1',
      20,
      'ad_reward',
      'ad:txn-1',
      'txn-1',
    );
    expect(grantPoints).toHaveBeenCalledWith(
      'user-1',
      20,
      'ad_reward',
      'ad:txn-1',
      'txn-1',
    );
    expect(res).toEqual({ success: true, granted: 20, remaining_points: 70 });
  });

  it('spend forwards to the RPC layer and surfaces insufficient_points verbatim', async () => {
    spendPoints.mockResolvedValue({
      success: false,
      error: 'insufficient_points',
      available: 10,
      required: 40,
    });
    const res = await service.spend(
      'user-1',
      40,
      'power_recharge',
      'recharge:user-1:fifty_fifty:1',
    );
    expect(spendPoints).toHaveBeenCalledWith(
      'user-1',
      40,
      'power_recharge',
      'recharge:user-1:fifty_fifty:1',
      undefined,
    );
    expect(res.success).toBe(false);
    expect(res.error).toBe('insufficient_points');
  });

  it('getLedger returns balance from the profile and entries from the ledger', async () => {
    getProfile.mockResolvedValue({ stepovr_points: 120 });
    getPointsLedger.mockResolvedValue([
      {
        id: 2,
        delta: -40,
        balance_after: 120,
        reason: 'power_recharge',
        ref_id: null,
        created_at: '2026-07-30T10:00:00Z',
      },
    ]);
    const res = await service.getLedger('user-1', 25);
    expect(getPointsLedger).toHaveBeenCalledWith('user-1', 25);
    expect(res.balance).toBe(120);
    expect(res.entries).toHaveLength(1);
  });

  it('getLedger reports balance 0 for a missing profile (dummy-safe)', async () => {
    getProfile.mockResolvedValue(null);
    getPointsLedger.mockResolvedValue([]);
    const res = await service.getLedger('ghost');
    expect(res).toEqual({ balance: 0, entries: [] });
  });
});
